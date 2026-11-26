# Installs browser-based remote control for this Windows machine:
#   TightVNC server (loopback only, as a service)  +  noVNC web client  +  a small
#   Node WebSocket bridge (server.js) started at boot by a scheduled task.
# Result: http://<this-machine>:<Port>/ lets anyone with the VNC password control the
# desktop from a browser, with nothing to install on the viewing side.
#
# Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
[CmdletBinding()]
param(
    [int]$Port = 6080,
    [int]$VncPort = 5900,
    [string]$Password = '',                       # empty = generate a random 8-char one
    [string]$InstallDir = 'C:\Program Files\noVNC-web',
    [string]$TaskName = 'noVNC-web',
    [string]$TightVncVersion = '2.8.85',
    [string]$NoVncVersion = '1.7.0',
    [switch]$SkipVncServer                        # only (re)deploy the web part
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Step($m) { Write-Host "==> $m" }

# --- preconditions ---------------------------------------------------------
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Run this from an elevated (Administrator) PowerShell.' }

$node = Get-Command node.exe -ErrorAction SilentlyContinue
$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $node -or -not $npm) { throw 'Node.js (node + npm) is required. Install Node LTS first.' }

$busy = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
$existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($busy -and -not $existingTask) { throw "Port $Port is already in use by another program. Pick another with -Port." }

$tmp = Join-Path $env:TEMP ('webvnc-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmp | Out-Null
$passwordNote = $null

try {
    # --- 1. TightVNC server ------------------------------------------------
    if (-not $SkipVncServer) {
        $svc = Get-Service tvnserver -ErrorAction SilentlyContinue
        if ($svc) {
            Step 'TightVNC is already installed - keeping it and its current password.'
            $passwordNote = '(unchanged - TightVNC was already installed)'
        } else {
            Step "Downloading TightVNC $TightVncVersion"
            $msi = Join-Path $tmp 'tightvnc.msi'
            Invoke-WebRequest -UseBasicParsing -TimeoutSec 300 -OutFile $msi `
                -Uri "https://www.tightvnc.com/download/$TightVncVersion/tightvnc-$TightVncVersion-gpl-setup-64bit.msi"
            $sig = Get-AuthenticodeSignature $msi
            if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'GlavSoft') {
                throw "TightVNC installer signature check failed: $($sig.Status) / $($sig.SignerCertificate.Subject)"
            }

            if (-not $Password) {
                $chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'.ToCharArray()
                $bytes = New-Object byte[] 8
                [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
                $Password = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
            }
            if ($Password.Length -gt 8) { throw 'VNC passwords are limited to 8 characters.' }

            Step 'Installing TightVNC server (service, loopback only)'
            # No /l*v log on purpose: a verbose MSI log would store the password in plain text.
            $msiArgs = @('/i', "`"$msi`"", '/quiet', '/norestart',
                'ADDLOCAL=Server', 'SERVER_REGISTER_AS_SERVICE=1', 'SERVER_ADD_FIREWALL_EXCEPTION=0', 'SERVER_ALLOW_SAS=1',
                'SET_USEVNCAUTHENTICATION=1', 'VALUE_OF_USEVNCAUTHENTICATION=1',
                'SET_PASSWORD=1', "VALUE_OF_PASSWORD=$Password",
                'SET_ALLOWLOOPBACK=1', 'VALUE_OF_ALLOWLOOPBACK=1',
                'SET_LOOPBACKONLY=1', 'VALUE_OF_LOOPBACKONLY=1',
                'SET_ACCEPTHTTPCONNECTIONS=1', 'VALUE_OF_ACCEPTHTTPCONNECTIONS=0',
                'SET_ALWAYSSHARED=1', 'VALUE_OF_ALWAYSSHARED=1')
            if ($VncPort -ne 5900) { $msiArgs += @('SET_RFBPORT=1', "VALUE_OF_RFBPORT=$VncPort") }
            $p = Start-Process msiexec.exe -ArgumentList $msiArgs -Wait -PassThru
            if ($p.ExitCode -ne 0) { throw "TightVNC installer failed with exit code $($p.ExitCode)" }
            $passwordNote = $Password
        }

        # Settings the MSI does not take. Always show the machine's own console:
        # following the RDP session gives a black screen whenever the RDP window
        # is minimised or closed. GDI capture works on cloud VMs without a GPU.
        $key = 'HKLM:\SOFTWARE\TightVNC\Server'
        Set-ItemProperty $key -Name ConnectToRdp -Value 0 -Type DWord
        Set-ItemProperty $key -Name UseD3D -Value 0 -Type DWord
        Set-ItemProperty $key -Name UseMirrorDriver -Value 0 -Type DWord
        Restart-Service tvnserver
    }

    # --- 2. noVNC web client + bridge --------------------------------------
    Step "Downloading noVNC $NoVncVersion"
    $zip = Join-Path $tmp 'novnc.zip'
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 300 -OutFile $zip `
        -Uri "https://github.com/novnc/noVNC/archive/refs/tags/v$NoVncVersion.zip"
    $extract = Join-Path $tmp 'novnc'
    Expand-Archive -Path $zip -DestinationPath $extract
    $src = Join-Path $extract "noVNC-$NoVncVersion"
    if (-not (Test-Path "$src\vnc.html")) { throw 'Unexpected noVNC archive layout (vnc.html not found).' }

    if ($existingTask) {
        Step 'Stopping the existing web task'
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }

    Step "Deploying to $InstallDir"
    $web = Join-Path $InstallDir 'novnc'
    if (Test-Path $web) { Remove-Item -Recurse -Force $web }
    New-Item -ItemType Directory -Force -Path $web | Out-Null
    foreach ($d in 'app', 'core', 'vendor') { Copy-Item (Join-Path $src $d) (Join-Path $web $d) -Recurse }
    foreach ($f in 'vnc.html', 'mandatory.json', 'LICENSE.txt') { Copy-Item (Join-Path $src $f) (Join-Path $web $f) }
    '{"autoconnect": true, "resize": "scale", "reconnect": true, "shared": true}' |
        Out-File (Join-Path $web 'defaults.json') -Encoding ascii
    Copy-Item (Join-Path $PSScriptRoot 'server.js') (Join-Path $InstallDir 'server.js') -Force
    '{"name":"novnc-web","version":"1.0.0","private":true,"main":"server.js"}' |
        Out-File (Join-Path $InstallDir 'package.json') -Encoding ascii

    Step 'Installing the ws package'
    Push-Location $InstallDir
    try {
        & $npm.Source install ws --omit=dev --no-audit --no-fund | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "npm install ws failed with exit code $LASTEXITCODE" }
    } finally { Pop-Location }

    # --- 3. start at boot, as a low-privilege account -----------------------
    Step "Registering scheduled task '$TaskName'"
    $action = New-ScheduledTaskAction -Execute $node.Source `
        -Argument "`"$(Join-Path $InstallDir 'server.js')`" $Port $VncPort" -WorkingDirectory $InstallDir
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $principal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\LOCAL SERVICE' -LogonType ServiceAccount
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 `
        -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal `
        -Settings $settings -Force -Description "noVNC browser entry (port $Port) bridging to local VNC $VncPort" | Out-Null
    Start-ScheduledTask -TaskName $TaskName

    $up = $false
    foreach ($i in 1..20) {
        if (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) { $up = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $up) { throw "The web task started but nothing is listening on port $Port." }
}
finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}

# --- summary -----------------------------------------------------------------
$ips = Get-NetIPAddress -AddressFamily IPv4 | Where-Object {
    $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -notlike '198.18.*'
} | Select-Object -ExpandProperty IPAddress

Write-Host ''
Write-Host 'DONE'
foreach ($ip in $ips) { Write-Host "  URL      : http://${ip}:$Port/" }
if ($passwordNote) { Write-Host "  Password : $passwordNote" }
Write-Host "  Web dir  : $InstallDir   (task: $TaskName)"
Write-Host 'Next: run verify.js, then open the port in the cloud security group / firewall if needed.'
