<#
.SYNOPSIS
  Meldet die Hardware dieses Windows-Rechners an das IT-Inventar.
.DESCRIPTION
  Liest Seriennummer, Hersteller, Modell, Hostname, IP/MAC, Betriebssystem,
  CPU, RAM, Speicher, BIOS-Version und BitLocker-Status per CIM aus und sendet
  sie an /api/agent/report. Bekannte Geräte (gleiche Seriennummer) werden
  aktualisiert, neue im Status "Im Lager" angelegt.
  Verteilung z. B. per GPO-Anmeldeskript, Intune-Plattformskript oder Aufgabenplanung.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File inventar-agent.ps1 -Server https://inventar.firma.local -Token inv_xxx
#>
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [Parameter(Mandatory = $true)][string]$Token,
  [switch]$WhatIf
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$bios = Get-CimInstance Win32_BIOS
$cs   = Get-CimInstance Win32_ComputerSystem
$os   = Get-CimInstance Win32_OperatingSystem
$cpu  = Get-CimInstance Win32_Processor | Select-Object -First 1
$enc  = Get-CimInstance Win32_SystemEnclosure | Select-Object -First 1
$disks = Get-CimInstance Win32_DiskDrive | Where-Object { $_.MediaType -notmatch 'Removable' }

$net = Get-CimInstance Win32_NetworkAdapterConfiguration -Filter "IPEnabled = True" |
  Where-Object { $_.DefaultIPGateway } | Select-Object -First 1
$ip = $null
if ($net) { $ip = $net.IPAddress | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } | Select-Object -First 1 }

# Notebook erkennen (ChassisTypes 8-14, 30-32)
$laptopTypes = @(8, 9, 10, 11, 12, 14, 30, 31, 32)
$chassis = if ($enc.ChassisTypes | Where-Object { $laptopTypes -contains $_ }) { 'laptop' } else { 'desktop' }

$encrypted = $false
try {
  $vol = Get-CimInstance -Namespace 'root\CIMV2\Security\MicrosoftVolumeEncryption' -ClassName Win32_EncryptableVolume -Filter "DriveLetter = '$($env:SystemDrive)'"
  if ($vol -and $vol.ProtectionStatus -eq 1) { $encrypted = $true }
} catch { }

$serial = $bios.SerialNumber
if (-not $serial -or $serial.Trim() -eq '') { $serial = $enc.SerialNumber }

$body = [ordered]@{
  serial      = "$serial".Trim()
  manufacturer = "$($cs.Manufacturer)".Trim()
  model       = "$($cs.Model)".Trim()
  chassis     = $chassis
  hostname    = $env:COMPUTERNAME.ToLower()
  ip_address  = $ip
  mac_address = if ($net) { $net.MACAddress } else { $null }
  os          = "$($os.Caption) $($os.Version)".Trim()
  cpu         = "$($cpu.Name)".Trim()
  ram_gb      = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
  storage_gb  = [math]::Round((($disks | Measure-Object -Property Size -Sum).Sum) / 1GB, 0)
  firmware    = "$($bios.SMBIOSBIOSVersion)".Trim()
  encrypted   = $encrypted
}

$json = $body | ConvertTo-Json -Compress
if ($WhatIf) { $json; exit 0 }

$headers = @{ Authorization = "Bearer $Token" }
$result = Invoke-RestMethod -Method Post -Uri ("{0}/api/agent/report" -f $Server.TrimEnd('/')) -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json))
if ($result.created) { Write-Output "Neu erfasst (ID $($result.id))" } else { Write-Output "Aktualisiert (ID $($result.id))" }
