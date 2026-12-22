param([switch]$Force, [string]$Backfill = '')
$T0 = Get-Date
# Self-update from GitHub each run (Haim 16.12: "תאפשר לרובוט להתעדכן לבד מ-GitHub") – bambi.mjs + this script
# 22.12: the repo becomes private -> the files come through the site (it reads GitHub with its own key); GitHub raw stays as a fallback while public
try {
  $Raw = 'https://raw.githubusercontent.com/hyj5gmpkzw-dotcom/scoreboard/main/robot'
  $cU = Get-Content 'C:\BambiRobot\config.json' -Raw | ConvertFrom-Json
  foreach ($f in 'bambi.mjs','run.ps1') {
    try { Invoke-WebRequest ($cU.site.TrimEnd('/') + "/api/robot-file/$f") -Headers @{ 'x-robot' = $cU.token } -OutFile "C:\BambiRobot\$f.new" -UseBasicParsing -TimeoutSec 20 }
    catch { Invoke-WebRequest "$Raw/$f" -OutFile "C:\BambiRobot\$f.new" -UseBasicParsing -TimeoutSec 20 }
    if ((Get-Item "C:\BambiRobot\$f.new").Length -gt 1000) { Move-Item "C:\BambiRobot\$f.new" "C:\BambiRobot\$f" -Force } else { Remove-Item "C:\BambiRobot\$f.new" -Force }
  }
} catch {}
$Dir = 'C:\BambiRobot'
# A job file left by Claude (e.g. a leads backfill) runs on the next tick, at any hour, then is removed.
$job = "$Dir\job-backfill.txt"
if (-not $Backfill -and (Test-Path $job)) { $Backfill = (Get-Content $job -Raw).Trim(); Remove-Item $job -Force; $Force = $true }
$jobEx = "$Dir\job-explore.txt"
if (Test-Path $jobEx) { Remove-Item $jobEx -Force; $env:EXPLORE = '1'; $Force = $true }
$jobCal = "$Dir\job-cal.txt"
if (Test-Path $jobCal) { Remove-Item $jobCal -Force; $env:CAL_ONLY = '1'; $Force = $true }
$jobB = "$Dir\job-bambi.json"
if (Test-Path $jobB) { $env:BAMBI_JOB = $jobB; $Force = $true }
$jobLearn = "$Dir\job-learn.txt"
if (Test-Path $jobLearn) { Remove-Item $jobLearn -Force; $env:LEARN = '1'; $Force = $true }
# Meeting jobs from Johnny run at any hour.
try {
  $c0 = Get-Content "$Dir\config.json" -Raw | ConvertFrom-Json
  $pk = Invoke-RestMethod -Uri ($c0.site.TrimEnd('/') + '/api/bambi-jobs?peek=1') -Headers @{ 'x-robot' = $c0.token } -TimeoutSec 20
  if ($pk.n -gt 0) { $env:BAMBI_QUEUE = '1'; $Force = $true }
} catch {}
$il = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId((Get-Date), 'Israel Standard Time')
$mins = $il.Hour * 60 + $il.Minute
# Weekend: one calendar refresh before the Friday 11:00 and Saturday 19:00 reminders.
# New leads (open blue crown) for the 08:30 managers' message: every day, once, from 08:10.
$ds = $null; try { $ds = Get-Content "$Dir\day-state.json" -Raw | ConvertFrom-Json } catch {}
$today = $il.ToString('yyyy-MM-dd'); $doneSlots = @(); if ($ds -and $ds.nlDate -eq $today) { $doneSlots = @($ds.nlSlots) }
$slots = if ($il.DayOfWeek -eq 'Saturday') { @() } elseif ($il.DayOfWeek -eq 'Friday') { @(510) } else { @(510, 630, 750, 870, 990, 1110) }   # 08:30, 10:30 ... 18:30
foreach ($sl in $slots) { if ($mins -ge ($sl - 5) -and $mins -le ($sl + 40) -and -not ($doneSlots -contains "$sl")) { $env:NEWLEADS = '1'; $env:NL_SLOT = "$sl"; if ($il.DayOfWeek -notin 'Friday','Saturday') { $env:NL_FIX = '1' }; $Force = $true; break } }
$calOnly = ($il.DayOfWeek -eq 'Friday' -and $mins -ge 640 -and $mins -le 655) -or ($il.DayOfWeek -eq 'Saturday' -and $mins -ge 1120 -and $mins -le 1135)
$outside = ($il.DayOfWeek -in 'Friday','Saturday' -or $mins -lt 450 -or $mins -gt 1215)
if ($env:BAMBI_QUEUE -and $outside -and -not $calOnly) { $env:QUEUE_ONLY = '1' }
if ($calOnly) { $env:CAL_ONLY = '1' }
$skipMain = (-not $calOnly) -and (-not $Force) -and ($il.DayOfWeek -in 'Friday','Saturday' -or $mins -lt 450 -or $mins -gt 1215)
$cfg = Get-Content "$Dir\config.json" -Raw | ConvertFrom-Json
$sec = $cfg.pass | ConvertTo-SecureString
$env:BAMBI_PASS = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
$env:BAMBI_USER = $cfg.user
$env:SITE_URL = $cfg.site
$env:ROBOT_TOKEN = $cfg.token
$env:BROWSER_CHANNEL = 'msedge'
$env:STATE_FILE = "$Dir\state.json"
$env:TOCHAT_PROFILE = "$Dir\tochat-profile"
if ($Backfill) { $env:LEADS_BACKFILL = $Backfill }
if ($Force) { $env:FORCE = '1' }
Set-Location $Dir
if (-not $skipMain) {
  node bambi.mjs *> "$Dir\last-run.txt"
  # Bambi sometimes refuses a hidden-browser login (reCAPTCHA). Retry once with a visible window.
  if ((Get-Content "$Dir\last-run.txt" -Raw) -match 'login did not go through') {
    $env:HEADED = '1'
    node bambi.mjs *> "$Dir\last-run.txt"
  }
}
# Until the next tick: check Johnny's queue every 20 seconds and run a job right away.
foreach ($n in 'BAMBI_JOB','EXPLORE','CAL_ONLY','LEARN','LEADS_BACKFILL','HEADED','NEWLEADS','NL_FIX','NL_SLOT') { Remove-Item "env:$n" -ErrorAction SilentlyContinue }
$env:BAMBI_QUEUE = '1'; $env:QUEUE_ONLY = '1'; $env:FORCE = '1'
while (((Get-Date) - $T0).TotalSeconds -lt 265) {
  Start-Sleep -Seconds 20
  try { $pk = Invoke-RestMethod -Uri ($cfg.site.TrimEnd('/') + '/api/bambi-jobs?peek=1') -Headers @{ 'x-robot' = $cfg.token } -TimeoutSec 15 } catch { continue }
  if ($pk.n -gt 0) { node bambi.mjs *> "$Dir\last-queue.txt" }
}
