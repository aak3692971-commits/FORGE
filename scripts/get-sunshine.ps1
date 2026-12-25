# Fetches the Sunshine streaming engine (portable build) into apps/host/vendor/sunshine so the installer can ship it inside FORGE.
# Private use only: Sunshine is GPL-3.0. Do not hand FORGE installers to other people without reading THIRD_PARTY_NOTICES.md.
# UNTESTED: confirm the file name on https://github.com/LizardByte/Sunshine/releases before the first run.
param([string]$Url = 'https://github.com/LizardByte/Sunshine/releases/latest/download/Sunshine-Windows-AMD64-portable.zip')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Target = Join-Path $Root 'apps/host/vendor/sunshine'
$CacheRoot = if ($env:FORGE_CACHE) { $env:FORGE_CACHE } else { 'C:\FORGE-Cache' }
$CacheDir = Join-Path $CacheRoot 'sunshine'
$ZipPath = Join-Path $CacheDir 'sunshine-portable.zip'
New-Item -ItemType Directory -Force -Path $CacheDir | Out-Null

if (-not (Test-Path -LiteralPath $ZipPath)) {
  Write-Host 'Downloading Sunshine (one time only) ...'
  $Partial = "$ZipPath.part"
  Invoke-WebRequest -Uri $Url -OutFile $Partial -UseBasicParsing
  Move-Item -LiteralPath $Partial -Destination $ZipPath -Force
} else { Write-Host "Using cached download: $ZipPath" }

if (Test-Path -LiteralPath $Target) { Remove-Item -LiteralPath $Target -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Target | Out-Null
Expand-Archive -LiteralPath $ZipPath -DestinationPath $Target -Force

# The zip may hold everything inside one folder; lift it up so sunshine.exe sits directly in $Target.
$Exe = Get-ChildItem -LiteralPath $Target -Recurse -Filter 'sunshine.exe' | Select-Object -First 1
if (-not $Exe) { throw 'sunshine.exe was not found inside the download.' }
if ($Exe.DirectoryName -ne $Target) {
  Get-ChildItem -LiteralPath $Exe.DirectoryName | Move-Item -Destination $Target -Force
}
$Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $Target 'sunshine.exe')).Hash
Write-Host "Sunshine ready: $Target"
Write-Host "sunshine.exe SHA-256: $Hash  (write this down so you notice if it ever changes)"
exit 0
