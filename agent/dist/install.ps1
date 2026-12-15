# Installs or updates the Looq agent on Windows from the Hub that serves this file.
# In an elevated PowerShell (Windows PowerShell 5.1 and newer):
#
#   $env:LOOQ_HUB='https://HUB'; $env:LOOQ_CODE='...'; irm 'https://HUB/agent/install.ps1' | iex
#
# LOOQ_HUB      the Hub address; on an update it is read back from the installed service
# LOOQ_CODE     the one-time code from the web client; swapped for the host token (first install,
#               or to give the host a new token); not needed to update an installed agent
# LOOQ_VERSION  install this version instead of the latest (also a downgrade)
#
# Run again to update: nothing happens when the installed version is already the latest.
# The service and its files are those of install-windows.ps1 (the manual, offline way).
# LOOQ_PROGRAM_DIR, LOOQ_DATA_DIR and LOOQ_SKIP_ADMIN_CHECK exist for the tests.

function Install-LooqAgent {
    $ErrorActionPreference = 'Stop'
    # the progress bar makes Invoke-WebRequest many times slower in Windows PowerShell 5.1
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $name = 'looq-agent'
    $exeName = 'looq-agent-windows-amd64.exe'
    $programDir = if ($env:LOOQ_PROGRAM_DIR) { $env:LOOQ_PROGRAM_DIR } else { Join-Path $env:ProgramFiles 'Looq' }
    $dataDir = if ($env:LOOQ_DATA_DIR) { $env:LOOQ_DATA_DIR } else { Join-Path $env:ProgramData 'Looq' }
    $exe = Join-Path $programDir 'looq-agent.exe'
    $tokenFile = Join-Path $dataDir 'token'
    # which version is installed: written here, the binary has no version resource
    $versionFile = Join-Path $programDir 'version'
    $account = "NT SERVICE\$name"

    if (-not $env:LOOQ_SKIP_ADMIN_CHECK) {
        $identity = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
        if (-not $identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
            throw 'Run PowerShell as Administrator.'
        }
    }

    $svc = Get-CimInstance Win32_Service -Filter "Name='$name'"
    $svcHub = $null
    if ($svc -and $svc.PathName -match '--hub\s+(\S+)') { $svcHub = $Matches[1] }
    $hub = $env:LOOQ_HUB
    if (-not $hub) { $hub = $svcHub }
    if (-not $hub) { throw 'LOOQ_HUB is not set.' }
    $hub = $hub.TrimEnd('/')

    $code = $env:LOOQ_CODE
    if ($code -and $code -notmatch '^[A-Za-z0-9_-]+$') { throw 'LOOQ_CODE has unexpected characters.' }
    # Fail before installing anything: a fresh install cannot work without a token.
    $hasToken = (Test-Path $tokenFile) -and ((Get-Item $tokenFile).Length -gt 0)
    if (-not $code -and -not $hasToken) { throw 'No token yet: set LOOQ_CODE (the command from the web client).' }

    $latest = $env:LOOQ_VERSION
    if (-not $latest) {
        $latest = (Invoke-WebRequest -UseBasicParsing "$hub/agent/latest").Content
        if ($latest -is [byte[]]) { $latest = [Text.Encoding]::ASCII.GetString($latest) }
    }
    $latest = "$latest".Trim()
    # the version goes into a URL
    if ($latest -notmatch '^[0-9][0-9A-Za-z.+~-]*$') { throw "Bad version: $latest" }

    $changed = $false
    $have = ''
    if ((Test-Path $exe) -and (Test-Path $versionFile)) { $have = (Get-Content $versionFile -Raw).Trim() }
    if ($have -eq $latest) {
        Write-Host "looq-agent $have is up to date"
    } else {
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ('looq-' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $tmp | Out-Null
        try {
            $download = Join-Path $tmp $exeName
            Invoke-WebRequest -UseBasicParsing "$hub/agent/$latest/$exeName" -OutFile $download
            Invoke-WebRequest -UseBasicParsing "$hub/agent/$latest/SHA256SUMS" -OutFile (Join-Path $tmp 'SHA256SUMS')
            $line = Get-Content (Join-Path $tmp 'SHA256SUMS') |
                Where-Object { $_ -match ('\s\*?' + [regex]::Escape($exeName) + '$') } |
                Select-Object -First 1
            if (-not $line) { throw "No checksum of $exeName on the Hub." }
            if ((Get-FileHash -Algorithm SHA256 $download).Hash -ne ($line -split '\s+')[0]) {
                throw "Checksum of $exeName does not match."
            }
            New-Item -ItemType Directory -Force $programDir | Out-Null
            # a running exe cannot be replaced
            if ($svc) { Stop-Service $name }
            Copy-Item $download $exe -Force
            Set-Content -Path $versionFile -Value $latest -Encoding ascii
        } finally {
            Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
        }
        $changed = $true
    }

    if ($code) {
        try {
            $reply = Invoke-RestMethod -Method Post -Uri "$hub/api/v1/enroll" -ContentType 'application/json' `
                -Body (@{ code = $code } | ConvertTo-Json -Compress)
        } catch {
            throw 'The Hub refused the code (used or expired?): make a new command in the web client.'
        }
        if (-not $reply.token) { throw 'Unexpected answer from the Hub.' }
        if (-not (Test-Path $dataDir)) {
            New-Item -ItemType Directory -Force (Join-Path $dataDir 'plugins') | Out-Null
            # ProgramData lets every user create files; Looq\ is for administrators only.
            icacls $dataDir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' | Out-Null
        }
        Set-Content -Path $tokenFile -Value $reply.token -NoNewline -Encoding ascii
        $changed = $true
    }

    $binPath = "`"$exe`" --hub $hub --token-file `"$tokenFile`""
    if (-not $svc) {
        try { New-EventLog -LogName Application -Source $name } catch { }
        New-Service -Name $name -DisplayName 'Looq agent' -StartupType Automatic `
            -Description 'Pushes system metrics and plugin output to the Looq Hub.' `
            -BinaryPathName $binPath | Out-Null
        sc.exe config $name obj= $account | Out-Null
        sc.exe failure $name reset= 86400 actions= restart/10000/restart/10000/restart/60000 | Out-Null
        # the virtual account exists once the service does
        icacls $dataDir /grant "${account}:(OI)(CI)RX" | Out-Null
        $perfUsers = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-558').Translate([Security.Principal.NTAccount]).Value.Split('\')[1]
        net localgroup "$perfUsers" $account /add | Out-Null
        $changed = $true
    } elseif ($svcHub -ne $hub) {
        Set-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$name" -Name ImagePath -Value $binPath
        $changed = $true
    }

    if ($changed) {
        # starts a stopped service too
        Restart-Service $name
        Write-Host 'looq-agent is installed and running'
    }
}

Install-LooqAgent
