# Bambi robot – one-line install on a new Windows computer (16.12, home PC down)
# Run in PowerShell:  irm https://raw.githubusercontent.com/hyj5gmpkzw-dotcom/scoreboard/main/robot/install.ps1 | iex
$ErrorActionPreference = 'Stop'
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force
$Dir = 'C:\BambiRobot'
$Raw = 'https://raw.githubusercontent.com/hyj5gmpkzw-dotcom/scoreboard/main/robot'
Write-Host "`n=== התקנת רובוט במבי ===`n" -ForegroundColor Cyan

# 1. Node.js
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host 'מתקין Node.js...' -ForegroundColor Yellow
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements --silent
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
node -v

# 2. Files
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
Set-Location $Dir
Invoke-WebRequest "$Raw/bambi.mjs" -OutFile "$Dir\bambi.mjs" -UseBasicParsing
Invoke-WebRequest "$Raw/run.ps1" -OutFile "$Dir\run.ps1" -UseBasicParsing
if (-not (Test-Path "$Dir\package.json")) { '{ "name": "bambi-robot", "private": true, "type": "module" }' | Set-Content "$Dir\package.json" -Encoding utf8 }
Write-Host 'מתקין Playwright...' -ForegroundColor Yellow
npm.cmd i playwright-core@1 playwright@1 --no-audit --no-fund | Out-Null

# 3. Secrets – typed here, stored encrypted on this computer only (Windows DPAPI)
if (-not (Test-Path "$Dir\config.json")) {
  $user = Read-Host 'שם משתמש בבמבי'
  $pass = Read-Host 'סיסמה בבמבי' -AsSecureString | ConvertFrom-SecureString
  $key = Read-Host 'מפתח רובוט (שלח לג׳וני: מפתח רובוט)'
  @{ user = $user; pass = $pass; site = 'https://scoreboard.haimarko-live.workers.dev'; token = $key.Trim() } | ConvertTo-Json | Set-Content "$Dir\config.json" -Encoding utf8
}

# 4. Every 5 minutes, also after restart
$act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Dir\run.ps1`"" -WorkingDirectory $Dir
$trg = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$set = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName 'BambiRobot' -Action $act -Trigger $trg -Settings $set -Force | Out-Null

# 5. First run now
Write-Host 'ריצה ראשונה...' -ForegroundColor Yellow
powershell -NoProfile -ExecutionPolicy Bypass -File "$Dir\run.ps1" -Force
Get-Content "$Dir\last-run.txt" -Tail 15
Write-Host "`n✅ הרובוט מותקן ורץ כל 5 דקות. אל תכבה את המחשב ואל תכניס אותו לשינה.`n" -ForegroundColor Green
powercfg /change standby-timeout-ac 0
