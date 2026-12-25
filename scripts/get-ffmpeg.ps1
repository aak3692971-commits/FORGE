# Fetches an LGPL-only FFmpeg 9.1 Windows build once into the shared FORGE cache and reuses it afterwards.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Vendor = Join-Path $Root 'vendor'
$Binary = Join-Path $Vendor 'ffmpeg.exe'
$CacheRoot = if ($env:FORGE_CACHE) { $env:FORGE_CACHE } else { 'C:\FORGE-Cache' }
$CacheDir = Join-Path $CacheRoot 'ffmpeg'
$CachedBinary = Join-Path $CacheDir 'ffmpeg-9.1-lgpl.exe'
$ZipPath = Join-Path $CacheDir 'ffmpeg-n9.1-latest-win64-lgpl-9.1.zip'
$Url = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n9.1-latest-win64-lgpl-9.1.zip'

New-Item -ItemType Directory -Force -Path $Vendor, $CacheDir | Out-Null

if (-not (Test-Path -LiteralPath $CachedBinary)) {
  if (-not (Test-Path -LiteralPath $ZipPath)) {
    Write-Host "Downloading LGPL FFmpeg 9.1 (about 170 MB, one time only) ..."
    $Partial = "$ZipPath.part"
    Invoke-WebRequest -Uri $Url -OutFile $Partial -UseBasicParsing
    Move-Item -LiteralPath $Partial -Destination $ZipPath -Force
  } else { Write-Host "Using cached FFmpeg download: $ZipPath" }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $Zip = [IO.Compression.ZipFile]::OpenRead($ZipPath)
  try {
    $Entry = $Zip.Entries | Where-Object { $_.FullName -match '(^|/)bin/ffmpeg\.exe$' } | Select-Object -First 1
    if (-not $Entry) { throw 'bin/ffmpeg.exe was not found inside the FFmpeg archive.' }
    [IO.Compression.ZipFileExtensions]::ExtractToFile($Entry, $CachedBinary, $true)
  } finally { $Zip.Dispose() }
}
Copy-Item -LiteralPath $CachedBinary -Destination $Binary -Force
& (Join-Path $PSScriptRoot 'verify-ffmpeg-binary.ps1') -BinaryPath $Binary
if ($LASTEXITCODE -ne 0 -and $null -ne $LASTEXITCODE) { exit $LASTEXITCODE }
exit 0
