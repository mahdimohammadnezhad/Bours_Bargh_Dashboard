# Register (or update) a Windows scheduled task that runs publish_static.bat
# every hour, so the static dashboard on the cPanel host stays current while
# this PC is on. Run once:   powershell -ExecutionPolicy Bypass -File scripts\schedule_publish_static.ps1
# Remove it:                 Unregister-ScheduledTask -TaskName "Free Power dashboard publish" -Confirm:$false
param(
    [int]$EveryMinutes = 60,
    [string]$TaskName = "Free Power dashboard publish"
)

$bat = Join-Path $PSScriptRoot "publish_static.bat"
if (-not (Test-Path (Join-Path $PSScriptRoot "publish_static.ini"))) {
    Write-Warning "publish_static.ini is missing - copy publish_static.example.ini and fill in the FTP account first."
}

$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$bat`"" -WorkingDirectory (Split-Path $PSScriptRoot)
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

# Runs as the current user, only while logged on (no password stored).
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Host "Scheduled '$TaskName' every $EveryMinutes minutes. Log: $(Join-Path $PSScriptRoot 'publish_static.log')"
