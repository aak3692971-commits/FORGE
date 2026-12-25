@echo off
rem Guarantees a working pnpm 10.17.1 on PATH for the calling script.
rem Order: system pnpm -> Corepack -> project-local install (.tools). No admin rights needed.
rem Usage: call scripts\ensure-pnpm.bat   (sets PNPM_RUNNER=pnpm on success, exit code 1 on failure)
set "WANT=10.17.1"
set "PNPM_RUNNER="
set "PNPM_VERSION="

if exist "%~dp0..\.tools\node_modules\.bin\pnpm.cmd" set "PATH=%~dp0..\.tools\node_modules\.bin;%PATH%"

call :probe
if "%PNPM_VERSION%"=="%WANT%" goto :ok

where corepack >nul 2>&1
if not errorlevel 1 (
  echo [INFO] Trying Corepack for pnpm %WANT% ...
  call corepack enable >nul 2>&1
  call corepack prepare pnpm@%WANT% --activate >nul 2>&1
  call :probe
)
if "%PNPM_VERSION%"=="%WANT%" goto :ok

echo [INFO] Installing pnpm %WANT% into the project folder (.tools). Internet needed once.
if not exist "%~dp0..\.tools" mkdir "%~dp0..\.tools"
call npm install --no-audit --no-fund --prefix "%~dp0..\.tools" pnpm@%WANT%
if errorlevel 1 (
  echo [ERROR] npm could not download pnpm %WANT%. Check internet, proxy or antivirus.
  exit /b 1
)
set "PATH=%~dp0..\.tools\node_modules\.bin;%PATH%"
call :probe
if "%PNPM_VERSION%"=="%WANT%" goto :ok

echo [ERROR] Could not activate pnpm %WANT%. Last version seen: "%PNPM_VERSION%".
exit /b 1

:ok
set "PNPM_RUNNER=pnpm"
echo [OK] Using pnpm %PNPM_VERSION%
exit /b 0

:probe
set "PNPM_VERSION="
for /f "delims=" %%V in ('pnpm --version 2^>nul') do set "PNPM_VERSION=%%V"
exit /b 0
