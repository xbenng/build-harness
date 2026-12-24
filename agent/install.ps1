# Installs build-agent on this Windows computer (docs/dev/remote-machines.md) from an unpacked bundle (scripts/agent-bundle.sh), for
# this user only, and starts it at logon with a scheduled task (in your session, like Claude Code itself).
#
#   powershell -ExecutionPolicy Bypass -File .\agent\install.ps1 [-Relay URL -Key KEY [-Name NAME]] [-NoService]
#
# -Relay/-Key: pair right away (build: Settings, Machines, Add a machine shows them). Node 24.7 or newer is needed (post-quantum keys in
# node:crypto): a node on PATH or in Program Files that new is used; otherwise install one first (winget install OpenJS.NodeJS.LTS).
# The agent's state (%APPDATA%\build-agent: its key and certificate) is made readable by this user only.
param([string]$Relay = '', [string]$Key = '', [string]$Name = '', [switch]$NoService)
$ErrorActionPreference = 'Stop'
$Here = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $Here 'agent\build-agent.mjs'))) { throw 'Run this from an unpacked build-agent bundle.' }
if (($Relay -and -not $Key) -or ($Key -and -not $Relay)) { throw '-Relay and -Key go together.' }

function Test-Node([string]$exe) {
	if (-not $exe -or -not (Test-Path $exe)) { return $false }
	& $exe -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>24||(a===24&&b>=7)?0:1)" 2>$null
	return $LASTEXITCODE -eq 0
}
$Node = $null
foreach ($c in @((Get-Command node -ErrorAction SilentlyContinue).Source, "$env:ProgramFiles\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe")) {
	if (Test-Node $c) { $Node = $c; break }
}
if (-not $Node) { throw 'build-agent needs Node 24.7 or newer. Install it (winget install OpenJS.NodeJS.LTS), then run this again.' }
Write-Host "Node: $Node ($(& $Node --version))"

$Prefix = Join-Path $env:LOCALAPPDATA 'build-agent'
$App = Join-Path $Prefix 'app'
New-Item -ItemType Directory -Force -Path $App | Out-Null
foreach ($d in 'agent', 'app', 'runner', 'tools') {
	$dest = Join-Path $App $d
	if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
	Copy-Item -Recurse (Join-Path $Here $d) $dest
}
$Cmd = Join-Path $Prefix 'build-agent.cmd'
Set-Content -Encoding ASCII -Path $Cmd -Value "@echo off`r`n`"$Node`" `"$App\agent\build-agent.mjs`" %*"
Write-Host "Installed: $Cmd"

# the agent's own folder (key and certificate): this user only, no inherited access
$State = Join-Path $env:APPDATA 'build-agent'
New-Item -ItemType Directory -Force -Path $State | Out-Null
& icacls $State /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null

if ($Relay) {
	$a = @('pair', '--relay', $Relay, '--key', $Key); if ($Name) { $a += @('--name', $Name) }
	& $Node "$App\agent\build-agent.mjs" @a
	if ($LASTEXITCODE -ne 0) { throw 'Pairing failed (see above).' }
}

if (-not $NoService) {
	$task = 'build-agent'
	# `service`: restarts the agent when it exits with an error or updates itself (the task's own restart only covers a failed start); log: %APPDATA%\build-agent\agent.log
	$action = New-ScheduledTaskAction -Execute $Node -Argument "`"$App\agent\build-agent.mjs`" service" -WorkingDirectory $env:USERPROFILE
	$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
	$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -Hidden
	$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
	Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
	& $Node "$App\agent\build-agent.mjs" status *> $null
	# restart a running one, so an update or a new pairing takes effect now (Start-ScheduledTask alone leaves a running task as it is)
	if ($LASTEXITCODE -eq 0) { Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue; Start-ScheduledTask -TaskName $task; Write-Host 'Started (scheduled task build-agent, at every logon).' }
	else { Write-Host 'Installed the scheduled task; pair this machine (build-agent.cmd pair ...), then: Start-ScheduledTask build-agent' }
}
