# Moves the logged-in Remote Desktop (RDP) session onto the machine's own console,
# so the web VNC page shows that desktop instead of a black or lock screen.
#
# Why: a Windows desktop that lives in an RDP session is only drawn while an RDP
# client window is open and visible. TightVNC captures the console, so the session
# has to sit there. Running programs keep running; the RDP client is disconnected.
#
# Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
[CmdletBinding()]
param([int]$SessionId = -1)   # default: the first RDP session that has a user

$ErrorActionPreference = 'Stop'
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Run this from an elevated (Administrator) PowerShell.' }

$lines = & qwinsta.exe
if ($SessionId -lt 0) {
    foreach ($line in $lines) {
        # e.g. " rdp-tcp#23        Administrator             2  Active"
        if ($line -match '^[\s>]*rdp-tcp#\d+\s+(\S+)\s+(\d+)\s') {
            $SessionId = [int]$Matches[2]
            Write-Host "Found RDP session $SessionId (user $($Matches[1]))"
            break
        }
    }
}
if ($SessionId -lt 0) {
    Write-Host 'No RDP session with a logged-in user. Current sessions:'
    $lines | ForEach-Object { Write-Host "  $_" }
    Write-Host 'If "console" already has a user, nothing needs moving. If nobody is logged in,'
    Write-Host 'open the web VNC page and log in to Windows there.'
    exit 0
}

& tscon.exe $SessionId /dest:console
if ($LASTEXITCODE -ne 0) { throw "tscon failed with exit code $LASTEXITCODE" }
Start-Sleep -Seconds 3
Write-Host 'Session is now on the console:'
& qwinsta.exe | ForEach-Object { Write-Host "  $_" }
