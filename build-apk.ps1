# 一键编译 APK
# 需要：JDK 17+、Android SDK、Gradle 8.7+
# 可用环境变量：JAVA_HOME、ANDROID_HOME / ANDROID_SDK_ROOT、GRADLE_CMD、ADB
# 用法：右键「用 PowerShell 运行」，或在终端执行 .\build-apk.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$proj = Join-Path $root 'app-android'

if (-not $env:JAVA_HOME -and -not (Get-Command java -ErrorAction SilentlyContinue)) {
    Write-Host '请安装 JDK 17+，并设置 JAVA_HOME' -ForegroundColor Red
    exit 1
}

function Resolve-AndroidSdk {
    if ($env:ANDROID_HOME) { return $env:ANDROID_HOME }
    if ($env:ANDROID_SDK_ROOT) { return $env:ANDROID_SDK_ROOT }
    $local = Join-Path $proj 'local.properties'
    if (Test-Path $local) {
        $line = Get-Content $local | Where-Object { $_ -match '^\s*sdk\.dir\s*=' } | Select-Object -First 1
        if ($line) {
            $value = ($line -replace '^\s*sdk\.dir\s*=\s*', '').Trim()
            return $value.Replace('\\', '\')
        }
    }
    return $null
}

$sdk = Resolve-AndroidSdk
if (-not $sdk) {
    Write-Host '请设置 ANDROID_HOME，或在 app-android\local.properties 写入 sdk.dir' -ForegroundColor Red
    exit 1
}
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = $sdk }
if (-not $env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT = $sdk }

$gradle = $env:GRADLE_CMD
if (-not $gradle) {
    $cmd = Get-Command gradle.bat -ErrorAction SilentlyContinue
    if (-not $cmd) { $cmd = Get-Command gradle -ErrorAction SilentlyContinue }
    if ($cmd) { $gradle = $cmd.Source }
}
if (-not $gradle) {
    Write-Host '找不到 gradle，请安装 Gradle 8.7+ 或设置 GRADLE_CMD' -ForegroundColor Red
    exit 1
}

Write-Host '编译中…' -ForegroundColor Cyan
& $gradle --project-dir $proj assembleDebug --no-daemon --console=plain
if ($LASTEXITCODE -ne 0) {
    Write-Host '编译失败，请查看上面的报错。' -ForegroundColor Red
    exit 1
}

$apkName = 'dsh-bring-her-eyes-along-android-debug.apk'
$apk = Join-Path $proj "app\build\outputs\apk\debug\$apkName"
$f = Get-Item $apk
Write-Host "APK: $($f.FullName)" -ForegroundColor Green
Write-Host ("大小 {0:N0} KB · {1}" -f ($f.Length / 1KB), $f.LastWriteTime) -ForegroundColor DarkGray

$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
$distApk = Join-Path $dist $apkName
Copy-Item -LiteralPath $apk -Destination $distApk -Force
Write-Host "已复制到：$distApk" -ForegroundColor DarkGray

$adb = $env:ADB
if (-not $adb) {
    $candidate = Join-Path $sdk 'platform-tools\adb.exe'
    if (Test-Path $candidate) { $adb = $candidate }
}
if (-not $adb) {
    $cmd = Get-Command adb -ErrorAction SilentlyContinue
    if ($cmd) { $adb = $cmd.Source }
}
if ($adb) {
    $devices = & $adb devices | Select-Object -Skip 1 | Where-Object { $_ -match '\tdevice$' }
    if ($devices) {
        Write-Host '检测到设备，安装中…' -ForegroundColor Cyan
        & $adb install -r $apk
    } else {
        Write-Host "没有连接手机；插上后运行：adb install -r `"$apk`"" -ForegroundColor Yellow
    }
}
