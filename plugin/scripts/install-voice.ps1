# 语音环境一键安装（由 DSH 面板调用，也可以手动跑）
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File install-voice.ps1 -Root "D:\her-eyes"
#
# 做四件事：
#   1. 把包内的 voice-service 源码复制到安装目录
#   2. 建两个 venv（主服务 / CosyVoice），按锁定的版本装依赖
#   3. 下载 CosyVoice 源码 + SenseVoice/CosyVoice2 权重
#   4. 生成 voice.config.json（相对路径，整个目录可以搬走）
#
# 输出协议（面板靠这个显示进度）：
#   STEP|<名称>|<说明>
#   OK|<名称>|<补充>
#   FAIL|<名称>|<原因>

param(
    [Parameter(Mandatory = $true)][string]$Root,
    [string]$Mirror = 'https://pypi.tuna.tsinghua.edu.cn/simple',
    [switch]$SkipTts,
    [switch]$SkipModels,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Say($line) {
    Write-Output $line
    Add-Content -Path $script:LogPath -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $line) -Encoding UTF8
}

function Fail($name, $message) {
    Say "FAIL|$name|$message"
    exit 1
}

try {
    $Root = [System.IO.Path]::GetFullPath($Root)
    New-Item -ItemType Directory -Force $Root | Out-Null
    $script:LogPath = Join-Path $Root 'install.log'
    Set-Content -Path $script:LogPath -Value "安装开始 $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" -Encoding UTF8

    $pkgRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)  # 包根目录
    $srcVoice = Join-Path $pkgRoot 'voice-service'
    if (-not (Test-Path (Join-Path $srcVoice 'server.py'))) {
        # 开发态：voice-service 在工作区根目录（包的上一级）
        $srcVoice = Join-Path (Split-Path -Parent $pkgRoot) 'voice-service'
    }
    if (-not (Test-Path (Join-Path $srcVoice 'server.py'))) { Fail 'locate' "找不到 voice-service 源码：$srcVoice" }

    # ---------- 1. 复制源码 ----------
    Say 'STEP|copy|复制语音服务源码'
    $voiceDir = Join-Path $Root 'voice-service'
    New-Item -ItemType Directory -Force $voiceDir | Out-Null
    Copy-Item -Path (Join-Path $srcVoice '*') -Destination $voiceDir -Recurse -Force
    Say "OK|copy|$voiceDir"

    # ---------- 2. 找 Python ----------
    Say 'STEP|python|查找 Python 3.10-3.12'
    $python = $null
    if ($DryRun) {
        Say 'OK|python|dry-run 跳过'
        $python = @('echo')
    } else {
    foreach ($candidate in @('py -3.12', 'py -3.11', 'py -3.10', 'python')) {
        $parts = $candidate.Split(' ')
        $exe = $parts[0]
        $argsExtra = @()
        if ($parts.Count -gt 1) { $argsExtra = $parts[1..($parts.Count - 1)] }
        try {
            $out = & $exe @argsExtra -c "import sys; print('%d.%d' % sys.version_info[:2])" 2>$null
            if ($out -match '^3\.(1[0-2])$') {
                $python = @($exe, $argsExtra)
                Say "OK|python|$candidate → $out"
                break
            }
        } catch { }
    }
    if (-not $python) { Fail 'python' '没找到 Python 3.10 / 3.11 / 3.12，请先安装并勾选 Add to PATH' }
    }

    if ($DryRun) {
        foreach ($name in @('venv-main', 'deps-main', 'cosy-src', 'matcha', 'venv-tts', 'deps-tts', 'models', 'config')) {
            Say "OK|$name|dry-run 跳过（不创建环境、不下载）"
        }
        Say 'DONE|dry-run 完成：只验证了目录和脚本，没有实际安装'
        exit 0
    }

    function Py($venv, $pyArgs) {        & $venv @pyArgs
        if ($LASTEXITCODE -ne 0) { Fail 'pip' "pip 执行失败（退出码 $LASTEXITCODE）" }
    }

    # ---------- 3. 主环境（ASR） ----------
    Say 'STEP|venv-main|创建主环境 .venv'
    $venvMain = Join-Path $Root '.venv'
    if (-not (Test-Path $venvMain)) {
        & $python[0] @($python[1]) -m venv $venvMain
        if ($LASTEXITCODE -ne 0) { Fail 'venv-main' 'venv 创建失败' }
    }
    $pyMain = Join-Path $venvMain 'Scripts\python.exe'
    Say "OK|venv-main|$pyMain"

    Say 'STEP|deps-main|安装主环境依赖（torch 约 2.5 GB，慢）'
    & $pyMain -m pip install --upgrade pip --index-url $Mirror -q
    & $pyMain -m pip install -r (Join-Path $voiceDir 'requirements.txt') --index-url $Mirror -q
    if ($LASTEXITCODE -ne 0) { Fail 'deps-main' '依赖安装失败（看 install.log 上方的 pip 输出）' }
    Say 'OK|deps-main|完成'

    # ---------- 4. CosyVoice 源码 ----------
    $tmp = Join-Path $Root '.tmp'
    New-Item -ItemType Directory -Force $tmp | Out-Null
    $cosyDir = Join-Path $tmp 'CosyVoice-main'

    if (-not $SkipTts) {
        if (-not (Test-Path (Join-Path $cosyDir 'cosyvoice'))) {
            Say 'STEP|cosy-src|下载 CosyVoice 源码'
            $zip = Join-Path $tmp 'cosyvoice.zip'
            $urls = @(
                'https://codeload.github.com/FunAudioLLM/CosyVoice/zip/refs/heads/main',
                'https://ghfast.top/https://github.com/FunAudioLLM/CosyVoice/archive/refs/heads/main.zip'
            )
            $ok = $false
            foreach ($url in $urls) {
                try {
                    Invoke-WebRequest -Uri $url -OutFile $zip -TimeoutSec 120
                    if ((Get-Item $zip).Length -gt 100000) { $ok = $true; break }
                } catch { }
            }
            if (-not $ok) { Fail 'cosy-src' '下载失败（GitHub 不可达），可手动放置到 .tmp\CosyVoice-main 后重试' }
            Expand-Archive -Path $zip -DestinationPath $tmp -Force
            if (-not (Test-Path $cosyDir)) {
                $first = Get-ChildItem $tmp -Directory | Where-Object { $_.Name -like 'CosyVoice-*' } | Select-Object -First 1
                if ($first) { Move-Item $first.FullName $cosyDir }
            }
            Remove-Item $zip -Force -ErrorAction SilentlyContinue
        }
        Say "OK|cosy-src|$cosyDir"

        # Matcha-TTS：新版 CosyVoice 自带在 third_party 里
        $matchaDir = Join-Path $tmp 'Matcha-TTS-main'
        if (Test-Path (Join-Path $cosyDir 'third_party\Matcha-TTS')) {
            $matchaDir = Join-Path $cosyDir 'third_party\Matcha-TTS'
        }
        Say "OK|matcha|$matchaDir"

        # ---------- 5. TTS 环境 ----------
        Say 'STEP|venv-tts|创建 TTS 环境 .venv-tts'
        $venvTts = Join-Path $Root '.venv-tts'
        if (-not (Test-Path $venvTts)) {
            & $python[0] @($python[1]) -m venv $venvTts
            if ($LASTEXITCODE -ne 0) { Fail 'venv-tts' 'venv 创建失败' }
        }
        $pyTts = Join-Path $venvTts 'Scripts\python.exe'
        Say "OK|venv-tts|$pyTts"

        Say 'STEP|deps-tts|安装 TTS 依赖（torch + CosyVoice 依赖，最慢的一步）'
        & $pyTts -m pip install --upgrade pip --index-url $Mirror -q
        & $pyTts -m pip install -r (Join-Path $voiceDir 'requirements-tts.txt') --index-url $Mirror -q
        if ($LASTEXITCODE -ne 0) { Fail 'deps-tts' 'torch/diffusers 安装失败' }

        $cosyReq = Join-Path $cosyDir 'requirements.txt'
        if (Test-Path $cosyReq) {
            & $pyTts -m pip install -r $cosyReq --index-url $Mirror -q
            # 源码依赖会拉最新版，把锁定的版本再压回去
            & $pyTts -m pip install -r (Join-Path $voiceDir 'requirements-tts.txt') --index-url $Mirror -q
        }
        Say 'OK|deps-tts|完成'
    }

    # ---------- 6. 模型 ----------
    $cache = Join-Path $Root 'models'
    if (-not $SkipModels) {
        Say 'STEP|models|下载模型（SenseVoice 约 0.9 GB / CosyVoice2 约 5.4 GB）'
        $env:MODELSCOPE_CACHE = $cache
        $fetch = Join-Path $voiceDir 'tools\fetch_models.py'
        $only = if ($SkipTts) { 'asr' } else { $null }
        $argsList = @($fetch, '--cache', $cache)
        if ($only) { $argsList += @('--only', $only) }
        & $pyMain @argsList
        if ($LASTEXITCODE -ne 0) { Fail 'models' '模型下载失败（网络或 ModelScope 不可用）' }
        Say "OK|models|$cache"
    }

    # ---------- 7. 写配置 ----------
    Say 'STEP|config|生成 voice.config.json'
    $config = [ordered]@{
        modelscopeCache = 'models'
        asrModel        = 'iic/SenseVoiceSmall'
        asrDevice       = 'cpu'
        ttsBackend      = $(if ($SkipTts) { 'edge' } else { 'cosyvoice' })
        cosyModel       = 'models/models/iic--CosyVoice2-0.5B/snapshots/master'
        cosyDir         = '.tmp/CosyVoice-main'
        matchaDir       = '.tmp/Matcha-TTS-main'
        cosyRef         = 'voice-service/voices/ref.wav'
        voicePort       = 8811
        cosyPort        = 8812
    }
    if (Test-Path (Join-Path $cosyDir 'third_party\Matcha-TTS')) {
        $config.matchaDir = '.tmp/CosyVoice-main/third_party/Matcha-TTS'
    }
    $config | ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $voiceDir 'voice.config.json') -Encoding UTF8
    Copy-Item -Path (Join-Path $pkgRoot 'start-voice.ps1') -Destination $Root -Force -ErrorAction SilentlyContinue
    Say 'OK|config|完成'

    Say 'DONE|全部完成'
    exit 0
} catch {
    Fail 'unexpected' $_.Exception.Message
}
