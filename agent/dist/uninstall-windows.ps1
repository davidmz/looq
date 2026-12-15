#Requires -RunAsAdministrator
<#
.SYNOPSIS
Removes the "looq-agent" service installed by install-windows.ps1.

.DESCRIPTION
Stops and deletes the service, its event log source and %ProgramFiles%\Looq.
%ProgramData%\Looq (token and plugins) is kept unless -RemoveData is given.
#>
param([switch] $RemoveData)
$ErrorActionPreference = 'Stop'

$name = 'looq-agent'
if (Get-Service $name -ErrorAction SilentlyContinue) {
    Stop-Service $name -ErrorAction SilentlyContinue
    sc.exe delete $name | Out-Null
}
if ([Diagnostics.EventLog]::SourceExists($name)) {
    [Diagnostics.EventLog]::DeleteEventSource($name)
}
Remove-Item (Join-Path $env:ProgramFiles 'Looq') -Recurse -Force -ErrorAction SilentlyContinue
if ($RemoveData) {
    Remove-Item (Join-Path $env:ProgramData 'Looq') -Recurse -Force
}
