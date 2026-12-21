# 一键启动语音服务：CosyVoice2（TTS，独立 venv）+ 主服务（ASR + 代理 TTS）
# 路径与后端全部来自 voice-service\voice.config.json（DSH 面板里也能改）
# 不写死安装目录：脚本可以在包根目录，也可以在 voice-service 目录里，两种情况都能跑

$ErrorActionPreference = 'Stop'

# ---- 定位目录布局 ----
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$voiceDir = Join-Path $scriptDir 'voice-service'
if (-not (Test-Path (Join-Path $voiceDir 'server.py'))) {
    # 脚本本身就在 voice-service 里
    if (Test-Path (Join-Path $scriptDir 'server.py')) { $voiceDir = $scriptDir }
}
$root = Split-Path -Parent $voiceDir   # 安装根目录（venv、models、.tmp 都在这里）
$pidFile = Join-Path $root '.voice-pids.json'

# 从 DSH 面板拉起时看不到控制台，把过程记进日志，排查有据可查
try {
    Start-Transcript -Path (Join-Path $root 'voice-start.log') -Append -Force | Out-Null
} catch { }

$pyMain = Join-Path $root '.venv\Scripts\python.exe'
$pyTts = Join-Path $root '.venv-tts\Scripts\python.exe'
if (-not (Test-Path $pyMain)) { $pyMain = Join-Path $scriptDir '.venv\Scripts\python.exe' }
if (-not (Test-Path $pyTts)) { $pyTts = Join-Path $scriptDir '.venv-tts\Scripts\python.exe' }

if (-not (Test-Path $pyMain)) { Write-Host "找不到主 venv：$pyMain" -ForegroundColor Red; exit 1 }
if (-not (Test-Path $pyTts)) { Write-Host "找不到 TTS venv：$pyTts" -ForegroundColor Red; exit 1 }

# ---- 读配置 ----
$cfgPath = Join-Path $voiceDir 'voice.config.json'
if (-not (Test-Path $cfgPath)) { $cfgPath = Join-Path $scriptDir 'voice.config.json' }
$cfg = $null
if (Test-Path $cfgPath) {
    try {
        $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        Write-Host "配置：$cfgPath" -ForegroundColor DarkGray
    } catch {
        Write-Host "配置解析失败，用默认值：$($_.Exception.Message)" -ForegroundColor Yellow
    }
} else {
    Write-Host "没有配置文件，用默认路径" -ForegroundColor Yellow
}

$cache = if ($cfg.modelscopeCache) { $cfg.modelscopeCache } else { 'models' }

# 配置里的路径可以是相对的（相对于安装根目录），这样整个目录搬到别的盘也不用改
function Resolve-CfgPath($value) {
    if (-not $value) { return $null }
    if ([System.IO.Path]::IsPathRooted($value)) { return $value }
    return (Join-Path $root $value)
}

$cache = Resolve-CfgPath $cache
$env:MODELSCOPE_CACHE = $cache
$env:MODELSCOPE_LOG_LEVEL = '40'
$env:TEMP = Join-Path $root '.tmp'
$env:TMP = $env:TEMP
$env:MPLCONFIGDIR = Join-Path $env:TEMP 'mpl'
New-Item -ItemType Directory -Force $env:TEMP | Out-Null

if ($cfg) {
    if ($cfg.asrModel)    { $env:EYES_ASR_MODEL = $cfg.asrModel }
    if ($cfg.asrDevice)   { $env:EYES_ASR_DEVICE = $cfg.asrDevice }
    if ($cfg.ttsBackend)  { $env:EYES_TTS_BACKEND = $cfg.ttsBackend }
    if ($cfg.cosyModel)   { $env:EYES_COSY_MODEL = Resolve-CfgPath $cfg.cosyModel }
    if ($cfg.cosyDir)     { $env:EYES_COSY_DIR = Resolve-CfgPath $cfg.cosyDir }
    if ($cfg.matchaDir)   { $env:EYES_MATCHA_DIR = Resolve-CfgPath $cfg.matchaDir }
    if ($cfg.cosyRef)     { $env:EYES_COSY_REF = Resolve-CfgPath $cfg.cosyRef }
    if ($cfg.voicePort)   { $env:EYES_VOICE_PORT = "$($cfg.voicePort)" }
    if ($cfg.cosyPort)    { $env:EYES_COSY_PORT = "$($cfg.cosyPort)" }
}

Write-Host "模型缓存：$env:MODELSCOPE_CACHE" -ForegroundColor DarkGray
if ($env:EYES_COSY_MODEL) { Write-Host "CosyVoice 权重：$env:EYES_COSY_MODEL" -ForegroundColor DarkGray }
if ($env:EYES_COSY_REF) { Write-Host "参考音：$env:EYES_COSY_REF" -ForegroundColor DarkGray }

# 已经在启动/运行就直接退出，避免两个主服务同时绑 8811（Windows 的 SO_REUSEADDR 会允许）
if (Test-Path $pidFile) {
    try {
        $data = Get-Content $pidFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $live = @()
        if ($data.cosy) { $live += [int]$data.cosy }
        if ($data.main) { $live += [int]$data.main }
        $live = $live | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }
        if ($live.Count -gt 0) {
            Write-Host "语音服务正在启动/运行（PID $($live -join ',')），先停止再启动" -ForegroundColor Yellow
            try { Stop-Transcript | Out-Null } catch { }
            exit 0
        }
    } catch { }
}

$voicePort = if ($env:EYES_VOICE_PORT) { [int]$env:EYES_VOICE_PORT } else { 8811 }
$cosyPort = if ($env:EYES_COSY_PORT) { [int]$env:EYES_COSY_PORT } else { 8812 }
$busyPattern = ':(?:' + $voicePort + '|' + $cosyPort + ')\s+.*LISTENING'
$busy = $false
foreach ($line in (netstat -ano -p TCP)) {
    if ($line -match $busyPattern) { $busy = $true; break }
}
if ($busy) {
    Write-Host "语音服务已在运行（$voicePort/$cosyPort），先停止再启动" -ForegroundColor Yellow
    try { Stop-Transcript | Out-Null } catch { }
    exit 0
}

# 1) 先起 CosyVoice2（约 3-4 GB 显存 + 3 GB 内存），等它就绪再起主服务，
#    否则两个模型同时加载会把 16 GB 内存顶爆（实测过：DefaultCPUAllocator 分配失败）。
Write-Host "启动 CosyVoice2（$($env:EYES_COSY_PORT)）…" -ForegroundColor Cyan
$cosy = Start-Process -FilePath $pyTts `
    -ArgumentList "`"$(Join-Path $voiceDir 'cosy_server.py')`"" `
    -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $env:TEMP 'cosy-run-out.txt') `
    -RedirectStandardError (Join-Path $env:TEMP 'cosy-run-err.txt')
@{ cosy = $cosy.Id; main = $null; at = (Get-Date).ToString('o') } |
    ConvertTo-Json | Set-Content -Path $pidFile -Encoding UTF8

function Wait-Json($url, $predicate, $seconds) {
    for ($i = 0; $i -lt $seconds; $i++) {
        try {
            $data = (Invoke-WebRequest -Uri $url -TimeoutSec 3 -UseBasicParsing -ErrorAction Stop).Content | ConvertFrom-Json
            if (& $predicate $data) { return $data }
        } catch { }
        Start-Sleep -Seconds 1
    }
    return $null
}

$cosyHealth = Wait-Json "http://127.0.0.1:$($env:EYES_COSY_PORT)/health" { param($d) $d.ready } 150
if ($cosyHealth) {
    Write-Host "CosyVoice2 就绪：$($cosyHealth.device) · 采样率 $($cosyHealth.sampleRate) · 加载 $($cosyHealth.loadMs) ms" -ForegroundColor Green
} else {
    Write-Host "CosyVoice2 未就绪，看 $env:TEMP\cosy-run-err.txt" -ForegroundColor Yellow
}

# 2) 再起主服务（ASR + TTS 代理）
Write-Host "启动主语音服务（$($env:EYES_VOICE_PORT)）…" -ForegroundColor Cyan
$main = Start-Process -FilePath $pyMain `
    -ArgumentList "`"$(Join-Path $voiceDir 'server.py')`"" `
    -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $env:TEMP 'voice-run-out.txt') `
    -RedirectStandardError (Join-Path $env:TEMP 'voice-run-err.txt')
@{ cosy = $cosy.Id; main = $main.Id; at = (Get-Date).ToString('o') } |
    ConvertTo-Json | Set-Content -Path $pidFile -Encoding UTF8

$mainHealth = Wait-Json "http://127.0.0.1:$($env:EYES_VOICE_PORT)/health" { param($d) $d.asr.ready -and $d.tts.ready } 90
if ($mainHealth) {
    Write-Host "主服务就绪：ASR=$($mainHealth.asr.model)  TTS=$($mainHealth.tts.backend)  CUDA=$($mainHealth.cuda)" -ForegroundColor Green
    Write-Host "PID: cosy=$($cosy.Id) main=$($main.Id)" -ForegroundColor DarkGray
    Write-Host "关闭：Stop-Process -Id $($cosy.Id),$($main.Id)" -ForegroundColor DarkGray
} else {
    Write-Host "主服务未就绪，看 $env:TEMP\voice-run-err.txt" -ForegroundColor Yellow
}

try { Stop-Transcript | Out-Null } catch { }
