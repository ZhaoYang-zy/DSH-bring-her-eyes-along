# Stop voice services without WMI (Get-NetTCPConnection / Get-CimInstance can time out).
# 1) netstat listeners on the configured ports; 2) PIDs written by start-voice.ps1;
# 3) python processes from the two voice venvs; 4) kill trees and wait for ports to close.
# Keep comments/messages ASCII: Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI.

param(
    [Parameter(Mandatory = $true)][string]$Root,
    [int[]]$Ports = @(8811, 8812)
)

$ErrorActionPreference = 'SilentlyContinue'

$pids = @()

# 1) Processes listening on the configured ports. netstat does not use WMI.
$pattern = ':(?:' + (($Ports | ForEach-Object { [string]$_ }) -join '|') + ')\s+.*LISTENING\s+(\d+)'
foreach ($line in (netstat -ano -p TCP)) {
    if ($line -match $pattern) {
        $pids += [int]$matches[1]
    }
}

# 2) PIDs written by start-voice.ps1 (covers a service that is still loading).
$pidFile = Join-Path $Root '.voice-pids.json'
if (Test-Path $pidFile) {
    try {
        $data = Get-Content $pidFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($data.cosy) { $pids += [int]$data.cosy }
        if ($data.main) { $pids += [int]$data.main }
    } catch { }
}

# 3) python from the two voice venvs (wrappers / orphan children). Only exact paths.
$venvPython = @(
    (Join-Path $Root '.venv\Scripts\python.exe'),
    (Join-Path $Root '.venv-tts\Scripts\python.exe')
)
Get-Process -Name python -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and ($venvPython -contains $_.Path) } |
    ForEach-Object { $pids += $_.Id }

# 4) Stop each process. Do NOT use taskkill /T here: it can wait on a GPU process
#    that is tearing down and make the whole stop script hang. Stop-Process returns.
$pids = $pids | Sort-Object -Unique
foreach ($procId in $pids) {
    if (Get-Process -Id $procId -ErrorAction SilentlyContinue) {
        Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
    }
}

if (Test-Path $pidFile) { Remove-Item $pidFile -Force -ErrorAction SilentlyContinue }

# 5) Wait up to 5 seconds for the ports to close.
$deadline = (Get-Date).AddSeconds(5)
do {
    $left = 0
    foreach ($line in (netstat -ano -p TCP)) {
        if ($line -match $pattern) { $left += 1 }
    }
    if ($left -eq 0) { break }
    Start-Sleep -Milliseconds 300
} while ((Get-Date) -lt $deadline)

Write-Output ("LEFT|" + $left)
exit 0
