param([string]$BinaryPath = (Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..')) 'vendor\ffmpeg.exe'))
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $BinaryPath -PathType Leaf)) {
    throw "FFmpeg binary not found: $BinaryPath"
}

# BtbN's official 9.1 release identifies the revision as n9.1-<revision>.
# Accept a revision/date suffix after 9.1. The old verifier only accepted a
# space or end-of-line after 9.1 and rejected the official Windows build.
$VersionLines = @(& $BinaryPath -version 2>&1)
$VersionExitCode = $LASTEXITCODE
$VersionOutput = ($VersionLines | Out-String)
$VersionLine = ($VersionOutput -split "`r?`n" | Where-Object { $_ -match '^ffmpeg version\s' } | Select-Object -First 1)
$VersionPattern = '(?im)^ffmpeg version\s+n?9\.1(?:[-+\.\s]|$)'

if ($VersionExitCode -ne 0 -or $VersionOutput -notmatch $VersionPattern) {
    $Detected = if ($VersionLine) { $VersionLine.Trim() } else { '(no FFmpeg version line returned)' }
    throw "Expected FFmpeg 9.1 (including n9.1-<revision> builds). Actual output: $Detected"
}

if ($VersionOutput -notmatch '(?im)^configuration:') {
    $Detected = if ($VersionLine) { $VersionLine.Trim() } else { 'FFmpeg 9.1' }
    throw "FFmpeg reported '$Detected' but did not expose its build configuration; licence flags cannot be checked safely."
}
if ($VersionOutput -match '--enable-gpl|--enable-nonfree') {
    throw 'GPL/nonfree build flags detected. FORGE bundle policy requires LGPL-only FFmpeg.'
}

$EncoderLines = @(& $BinaryPath -hide_banner -encoders 2>&1)
$EncoderExitCode = $LASTEXITCODE
$EncoderOutput = ($EncoderLines | Out-String)
if ($EncoderExitCode -ne 0 -or $EncoderOutput -notmatch '\b(h264_mf|h264_nvenc|h264_qsv|h264_amf)\b') {
    $Detected = if ($VersionLine) { $VersionLine.Trim() } else { 'FFmpeg 9.1' }
    throw "No supported H.264 encoder (Media Foundation, NVENC, QSV or AMF) was found in $Detected."
}

$Hash = (Get-FileHash -LiteralPath $BinaryPath -Algorithm SHA256).Hash.ToLowerInvariant()
$ReportedLine = if ($VersionLine) { $VersionLine.Trim() } else { 'ffmpeg version 9.1' }
$Manifest = "FFmpeg version: 9.1`nReported build: $ReportedLine`nBinary: $([IO.Path]::GetFileName($BinaryPath))`nSHA-256: $Hash`nLicence policy: LGPL 2.1+; GPL/nonfree flags rejected`n"
$ManifestPath = Join-Path (Split-Path -Parent $BinaryPath) 'ffmpeg.sha256'
Set-Content -LiteralPath $ManifestPath -Value $Manifest -Encoding UTF8
Write-Host $ReportedLine -ForegroundColor Green
Write-Host $Manifest
Write-Host "Wrote binary hash manifest: $ManifestPath"
