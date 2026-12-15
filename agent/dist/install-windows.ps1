#Requires -RunAsAdministrator
<#
.SYNOPSIS
Installs the Looq agent as the Windows service "looq-agent".

.DESCRIPTION
The service runs as the virtual account NT SERVICE\looq-agent: no password,
no rights beyond a normal user, plus membership in Performance Monitor Users
for plugins that use Get-Counter or typeperf (ARCHITECTURE section 5.2).

Files:
  %ProgramFiles%\Looq\looq-agent.exe   the agent
  %ProgramData%\Looq\token              the host token (asked for if missing)
  %ProgramData%\Looq\plugins\           plugins (.ps1, .cmd, .bat, .exe)
Administrators and SYSTEM may change %ProgramData%\Looq; the service only reads it.
Logs go to the Application event log, source "looq-agent".

.EXAMPLE
.\install-windows.ps1 -Hub https://looq.example.com
#>
param(
    [Parameter(Mandatory)] [string] $Hub,
    [string] $Binary = (Join-Path $PSScriptRoot 'build\looq-agent-windows-amd64.exe')
)
$ErrorActionPreference = 'Stop'

$name = 'looq-agent'
$account = "NT SERVICE\$name"
$programDir = Join-Path $env:ProgramFiles 'Looq'
$dataDir = Join-Path $env:ProgramData 'Looq'
$exe = Join-Path $programDir 'looq-agent.exe'
$token = Join-Path $dataDir 'token'

New-Item -ItemType Directory -Force $programDir, (Join-Path $dataDir 'plugins') | Out-Null
Copy-Item $Binary $exe -Force

# ProgramData lets every user create files; Looq\ is for administrators only.
icacls $dataDir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' | Out-Null

if (-not (Test-Path $token)) {
    $secure = Read-Host -AsSecureString 'Host token from the Hub'
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
        Set-Content -Path $token -Value ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)) -NoNewline -Encoding ascii
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
}

if (-not [Diagnostics.EventLog]::SourceExists($name)) {
    [Diagnostics.EventLog]::CreateEventSource($name, 'Application')
}

New-Service -Name $name -DisplayName 'Looq agent' -StartupType Automatic `
    -Description 'Pushes system metrics and plugin output to the Looq Hub.' `
    -BinaryPathName "`"$exe`" --hub $Hub --token-file `"$token`"" | Out-Null
sc.exe config $name obj= $account | Out-Null
sc.exe failure $name reset= 86400 actions= restart/10000/restart/10000/restart/60000 | Out-Null

# The virtual account exists once the service does.
icacls $dataDir /grant "${account}:(OI)(CI)RX" | Out-Null
$perfUsers = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-558').Translate([Security.Principal.NTAccount]).Value.Split('\')[1]
net localgroup "$perfUsers" $account /add | Out-Null

Start-Service $name
Get-Service $name
