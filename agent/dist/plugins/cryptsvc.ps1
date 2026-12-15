# Looq plugin for Windows: handles open in the process of the CryptSvc service (Cryptographic
# Services), to catch a handle leak. Copy into %ProgramData%\Looq\plugins. Needs no admin rights:
# the handle count comes from the system process list, the process is not opened.
# On machines where services share svchost (under 3.5 GB of RAM) the count is the whole svchost's.
# A stopped service gives U.
$svcPid = (Get-CimInstance Win32_Service -Filter "Name='CryptSvc'").ProcessId
$handles = if ($svcPid) { (Get-Process -Id $svcPid -ErrorAction SilentlyContinue).HandleCount }
if ($null -eq $handles) { $handles = 'U' }

'graph cryptsvc'
'title CryptSvc handles'
'vlabel handles'
'category processes'
'handles.label handles'
"handles.value $handles"
