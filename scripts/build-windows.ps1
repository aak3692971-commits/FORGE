$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:BuildExitCode = 0

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $Root

$Required = @(
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
    'apps/host/package.json', 'apps/host/tsconfig.json',
    'apps/host/scripts/copy-static.mjs',
    'packages/shared/package.json', 'packages/shared/tsconfig.json',
    'scripts/ensure-pnpm.bat', 'scripts/release/vendor-shared.mjs',
    'scripts/release/prepare-forge-package.mjs', 'scripts/release/stage-ffmpeg.mjs',
    'scripts/get-ffmpeg.ps1', 'scripts/verify-ffmpeg-binary.ps1'
)
foreach ($RelativePath in $Required) {
    if (-not (Test-Path -LiteralPath (Join-Path $Root $RelativePath) -PathType Leaf)) {
        throw "Required FORGE file is missing: $RelativePath. Extract the complete FORGE source project first."
    }
}

$LogDirectory = Join-Path $Root 'build-logs'
New-Item -ItemType Directory -Force -Path $LogDirectory | Out-Null
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$LogPath = Join-Path $LogDirectory "FORGE-build-$Stamp.log"
$TranscriptStarted = $false
$PreviousRelease = $null
$ReleasePath = Join-Path $Root 'release/windows'

function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)][string]$Executable,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$Description
    )

    Write-Host "`n>>> $Description" -ForegroundColor Cyan
    Write-Host ('    ' + $Executable + ' ' + ($Arguments -join ' '))
    $SavedPreference = $ErrorActionPreference
    try {
        # In Windows PowerShell 5.1 native stderr can otherwise become a terminating error.
        $ErrorActionPreference = 'Continue'
        & $Executable @Arguments
    }
    finally {
        $ErrorActionPreference = $SavedPreference
    }
    $Code = $LASTEXITCODE
    if ($null -eq $Code) { $Code = 0 }
    if ($Code -ne 0) {
        throw "$Description failed with exit code $Code. Read the compiler output immediately above and see the build log."
    }
}

try {
    try {
        Start-Transcript -Path $LogPath -Force | Out-Null
        $TranscriptStarted = $true
    }
    catch {
        Write-Host "[WARNING] Could not start transcript logging: $($_.Exception.Message)"
    }

    Write-Host ''
    Write-Host '============================================================' -ForegroundColor DarkCyan
    Write-Host '                  FORGE WINDOWS BUILD' -ForegroundColor Cyan
    Write-Host '============================================================' -ForegroundColor DarkCyan
    Write-Host 'No Gemini, no API key, no AI repair. Local build only.'
    Write-Host "Project: $Root"
    Write-Host "Log:     $LogPath"

    $NodeCommand = Get-Command 'node.exe' -ErrorAction SilentlyContinue
    if (-not $NodeCommand) { throw 'Node.js 22 or newer is required. Install Node.js LTS, reopen this window, and run BUILD.bat again.' }
    $NodeExe = $NodeCommand.Source
    $NodeVersion = (& $NodeExe --version | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $NodeVersion -notmatch '^v\d+\.') { throw 'Could not detect the installed Node.js version.' }
    $NodeMajor = [int](($NodeVersion.Substring(1).Split('.')[0]))
    if ($NodeMajor -lt 22) { throw "Node.js 22 or newer is required. Detected $NodeVersion." }
    Write-Host "[OK] Node.js $NodeVersion"

    $CacheRoot = if ($env:FORGE_CACHE) { $env:FORGE_CACHE } else { 'C:\FORGE-Cache' }
    try { New-Item -ItemType Directory -Force -Path $CacheRoot | Out-Null }
    catch {
        $CacheRoot = Join-Path $Root '.forge-cache'
        New-Item -ItemType Directory -Force -Path $CacheRoot | Out-Null
    }
    $env:FORGE_CACHE = $CacheRoot
    $env:ELECTRON_CACHE = Join-Path $CacheRoot 'electron'
    $env:ELECTRON_BUILDER_CACHE = Join-Path $CacheRoot 'electron-builder'
    $env:npm_config_store_dir = Join-Path $CacheRoot 'pnpm-store'
    $env:GRADLE_USER_HOME = Join-Path $CacheRoot 'gradle'
    New-Item -ItemType Directory -Force -Path $env:ELECTRON_CACHE, $env:ELECTRON_BUILDER_CACHE, $env:npm_config_store_dir | Out-Null
    Write-Host "[CACHE] $CacheRoot"

    Write-Host "`n[1/6] Checking FORGE's pinned pnpm version..." -ForegroundColor Cyan
    $PnpmHelper = Join-Path $Root 'scripts/ensure-pnpm.bat'
    & $env:ComSpec /d /c ('call "' + $PnpmHelper + '"')
    $HelperCode = $LASTEXITCODE
    if ($HelperCode -ne 0) { throw "FORGE's pnpm setup failed with exit code $HelperCode. Check internet access and npm/Corepack." }

    $PnpmCandidates = @(
        (Join-Path $Root '.tools/node_modules/.bin/pnpm.cmd'),
        (Join-Path $Root 'node_modules/.bin/pnpm.cmd')
    )
    $PnpmExe = $PnpmCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (-not $PnpmExe) {
        $PnpmLocation = & where.exe pnpm.cmd 2>$null | Select-Object -First 1
        if ($PnpmLocation) { $PnpmExe = ([string]$PnpmLocation).Trim() }
    }
    if (-not $PnpmExe -or -not (Test-Path -LiteralPath $PnpmExe -PathType Leaf)) { throw 'pnpm.cmd could not be located after FORGE setup.' }
    $PnpmVersion = (& $PnpmExe --version | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $PnpmVersion -ne '10.17.1') { throw "FORGE requires pnpm 10.17.1. Detected '$PnpmVersion'." }
    Write-Host "[OK] pnpm $PnpmVersion"

    Write-Host "`n[2/6] Installing locked workspace dependencies..." -ForegroundColor Cyan
    Invoke-Native -Executable $PnpmExe -Arguments @('install', '--frozen-lockfile') -Description 'pnpm install --frozen-lockfile'

    $TscJs = Join-Path $Root 'node_modules/typescript/lib/tsc.js'
    if (-not (Test-Path -LiteralPath $TscJs -PathType Leaf)) {
        throw 'The local TypeScript compiler was not installed at node_modules/typescript/lib/tsc.js. Dependency installation did not complete correctly.'
    }

    Write-Host "`n[3/6] Preparing TypeScript project-reference build..." -ForegroundColor Cyan
    Write-Host '[INFO] The host references @forge/shared. TypeScript build mode will compile the shared package first, then the host.'

    Write-Host "`n[4/6] Clearing only generated compiler output..." -ForegroundColor Cyan
    foreach ($GeneratedPath in @('packages/shared/dist', 'apps/host/dist')) {
        $FullGeneratedPath = Join-Path $Root $GeneratedPath
        if (Test-Path -LiteralPath $FullGeneratedPath) { Remove-Item -LiteralPath $FullGeneratedPath -Recurse -Force }
    }
    Write-Host '[OK] Source files and previous release files were not deleted.'

    Write-Host "`n[5/6] Building the shared package and desktop host in dependency order..." -ForegroundColor Cyan
    # Build mode is essential here: apps/host is a composite project that references
    # packages/shared. --force ignores stale incremental state and rebuilds every project.
    # --listEmittedFiles makes the actual JS/declaration outputs visible in the console/log.
    Invoke-Native -Executable $NodeExe -Arguments @(
        $TscJs, '--build', 'apps/host/tsconfig.json', '--force', '--verbose',
        '--pretty', 'false', '--listEmittedFiles'
    ) -Description 'Build TypeScript project references: @forge/shared -> @forge/host'

    foreach ($GeneratedOutput in @(
        'packages/shared/dist/index.js',
        'packages/shared/dist/index.d.ts',
        'apps/host/dist/main.js'
    )) {
        if (-not (Test-Path -LiteralPath (Join-Path $Root $GeneratedOutput) -PathType Leaf)) {
            throw "TypeScript build mode completed without creating $GeneratedOutput. See the project build output and full log."
        }
        Write-Host "[OK] Generated: $GeneratedOutput" -ForegroundColor Green
    }

    Write-Host "`n[6/6] Copying static assets, preparing runtime, verifying FFmpeg, and packaging Windows EXEs..." -ForegroundColor Cyan
    Invoke-Native -Executable $NodeExe -Arguments @('apps/host/scripts/copy-static.mjs') -Description 'Copy UI, ORBIT, and release static assets'
    Invoke-Native -Executable $NodeExe -Arguments @('scripts/release/vendor-shared.mjs', 'apps/host', 'packages/shared/dist') -Description 'Bundle @forge/shared into the host runtime'

    $FfmpegPath = Join-Path $Root 'vendor/ffmpeg.exe'
    if (-not (Test-Path -LiteralPath $FfmpegPath -PathType Leaf)) {
        Write-Host '[INFO] FFmpeg is missing. The project will download and verify its LGPL FFmpeg 9.1 build.'
        Invoke-Native -Executable (Join-Path $PSHOME 'powershell.exe') -Arguments @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/get-ffmpeg.ps1') -Description 'Download and verify FFmpeg 9.1'
    } else {
        Invoke-Native -Executable (Join-Path $PSHOME 'powershell.exe') -Arguments @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/verify-ffmpeg-binary.ps1') -Description 'Verify existing FFmpeg binary'
    }

    Invoke-Native -Executable $NodeExe -Arguments @('scripts/release/prepare-forge-package.mjs') -Description 'Prepare isolated Windows runtime package'
    Invoke-Native -Executable $NodeExe -Arguments @('scripts/release/stage-ffmpeg.mjs') -Description 'Stage verified FFmpeg runtime'

    $ElectronBuilder = Join-Path $Root 'node_modules/.bin/electron-builder.cmd'
    if (-not (Test-Path -LiteralPath $ElectronBuilder -PathType Leaf)) { throw 'electron-builder.cmd is missing after dependency installation.' }

    if (Test-Path -LiteralPath $ReleasePath) {
        $PreviousRelease = Join-Path $Root ("release/windows.previous-$Stamp")
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $PreviousRelease) | Out-Null
        Move-Item -LiteralPath $ReleasePath -Destination $PreviousRelease
        Write-Host "[INFO] Previous release preserved at $PreviousRelease"
    }

    try {
        Invoke-Native -Executable $ElectronBuilder -Arguments @('--projectDir', 'release-work/windows-app', '--win', 'nsis', 'portable', '--x64', '--publish', 'never') -Description 'Build Windows Setup installer and portable EXE'
        # electron-builder v26 defines --win as an array option: all targets must
        # follow --win before the next flag (here --x64).
        if (-not (Test-Path -LiteralPath $ReleasePath -PathType Container)) { throw 'electron-builder did not create release/windows.' }
        $ExeFiles = @(Get-ChildItem -LiteralPath $ReleasePath -Filter '*.exe' -File)
        $SetupExe = @($ExeFiles | Where-Object { $_.Name -match 'Setup' })
        $PortableExe = @($ExeFiles | Where-Object { $_.Name -notmatch 'Setup' })
        if ($SetupExe.Count -lt 1 -or $PortableExe.Count -lt 1) {
            throw 'Both the Setup installer EXE and portable EXE were not found in release/windows.'
        }
        # The app cannot stream or send input without these native modules and FFmpeg.
        foreach ($Packaged in @(
            'win-unpacked/resources/app.asar',
            'win-unpacked/resources/app.asar.unpacked/node_modules/node-datachannel',
            'win-unpacked/resources/app.asar.unpacked/node_modules/@node-datachannel/win32-x64-msvc',
            'win-unpacked/resources/app.asar.unpacked/node_modules/@koromix/koffi-win32-x64',
            'win-unpacked/resources/vendor/ffmpeg.exe'
        )) {
            if (-not (Test-Path -LiteralPath (Join-Path $ReleasePath $Packaged))) {
                throw "The packaged app is incomplete: $Packaged is missing."
            }
        }
    }
    catch {
        if (Test-Path -LiteralPath $ReleasePath) {
            $FailedRelease = Join-Path $Root ("release/windows.failed-$Stamp")
            Move-Item -LiteralPath $ReleasePath -Destination $FailedRelease
            Write-Host "[INFO] Failed packaging output preserved at $FailedRelease"
        }
        if ($PreviousRelease -and (Test-Path -LiteralPath $PreviousRelease)) {
            Move-Item -LiteralPath $PreviousRelease -Destination $ReleasePath
            Write-Host '[INFO] Previous successful release restored.'
        }
        throw
    }

    Write-Host ''
    Write-Host '============================================================' -ForegroundColor Green
    Write-Host '               FORGE WINDOWS BUILD SUCCESS' -ForegroundColor Green
    Write-Host '============================================================' -ForegroundColor Green
    Write-Host 'Verified installer:'
    foreach ($File in $SetupExe) { Write-Host ('  ' + $File.FullName) }
    Write-Host 'Verified portable executable:'
    foreach ($File in $PortableExe) { Write-Host ('  ' + $File.FullName) }
    Write-Host "Build log: $LogPath"
    if ($PreviousRelease) { Write-Host "Previous release backup: $PreviousRelease" }
    if (-not $env:CI) { Start-Process -FilePath 'explorer.exe' -ArgumentList @($ReleasePath) | Out-Null }
}
catch {
    Write-Host ''
    Write-Host '============================================================' -ForegroundColor Red
    Write-Host '                 FORGE BUILD FAILED' -ForegroundColor Red
    Write-Host '============================================================' -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red
    Write-Host "`nFull log: $LogPath" -ForegroundColor Yellow
    Write-Host 'If the log says "Cannot create symbolic link", turn on Windows Developer Mode and run BUILD.bat again.' -ForegroundColor Yellow
    $script:BuildExitCode = 1
}
finally {
    if ($TranscriptStarted) { try { Stop-Transcript | Out-Null } catch { } }
}

if ($script:BuildExitCode -eq 1) { exit 1 }
exit 0
