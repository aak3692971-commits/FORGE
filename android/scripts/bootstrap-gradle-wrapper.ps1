$ErrorActionPreference = 'Stop'
$wrapperDir = Join-Path $PSScriptRoot '..\gradle\wrapper'
$wrapperDir = [System.IO.Path]::GetFullPath($wrapperDir)
$wrapperJar = Join-Path $wrapperDir 'gradle-wrapper.jar'
$wrapperUrl = 'https://raw.githubusercontent.com/gradle/gradle/v8.9.0/gradle/wrapper/gradle-wrapper.jar'
$expected = '498495120a03b9a6ab5d155f5de3c8f0d986a449153702fb80fc80e134484f17'

New-Item -ItemType Directory -Force -Path $wrapperDir | Out-Null
if (Test-Path $wrapperJar) {
    $actual = (Get-FileHash -Path $wrapperJar -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "Gradle wrapper JAR checksum mismatch. Expected $expected; got $actual" }
    exit 0
}

$temp = "$wrapperJar.download"
try {
    Invoke-WebRequest -Uri $wrapperUrl -OutFile $temp
    $actual = (Get-FileHash -Path $temp -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "Downloaded Gradle wrapper JAR checksum mismatch. Expected $expected; got $actual" }
    Move-Item -Force -Path $temp -Destination $wrapperJar
    Write-Host 'Gradle 8.9 wrapper JAR verified and installed.'
}
finally {
    if (Test-Path $temp) { Remove-Item -Force $temp }
}
