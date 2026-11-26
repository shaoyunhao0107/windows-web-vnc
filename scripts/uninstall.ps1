# Removes what install.ps1 set up: the scheduled task, the web folder and
# (unless -KeepVncServer) the TightVNC server.
#
# Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
[CmdletBinding()]
param(
    [string]$InstallDir = 'C:\Program Files\noVNC-web',
    [string]$TaskName = 'noVNC-web',
    [switch]$KeepVncServer
)

$ErrorActionPreference = 'Stop'
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Run this from an elevated (Administrator) PowerShell.' }

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed scheduled task $TaskName"
}

# Only delete a folder that really is one of ours.
if (Test-Path $InstallDir) {
    if ((Test-Path (Join-Path $InstallDir 'server.js')) -and (Test-Path (Join-Path $InstallDir 'novnc\vnc.html'))) {
        Start-Sleep -Seconds 2
        Remove-Item -Recurse -Force $InstallDir
        Write-Host "Removed $InstallDir"
    } else {
        Write-Host "Left $InstallDir alone: it does not look like a web VNC install."
    }
}

if (-not $KeepVncServer) {
    $app = Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -eq 'TightVNC' } | Select-Object -First 1
    if ($app) {
        $p = Start-Process msiexec.exe -ArgumentList @('/x', $app.PSChildName, '/quiet', '/norestart') -Wait -PassThru
        if ($p.ExitCode -ne 0) { throw "TightVNC uninstall failed with exit code $($p.ExitCode)" }
        Write-Host 'Removed TightVNC'
    } else {
        Write-Host 'TightVNC is not installed.'
    }
}
Write-Host 'Done. Remember to close the port in the cloud security group / firewall.'
