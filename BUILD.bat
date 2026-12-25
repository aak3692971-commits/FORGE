@echo off
setlocal
cd /d "%~dp0"
title FORGE - Windows Build
if not exist "%~dp0scripts\build-windows.ps1" (
  echo [ERROR] scripts\build-windows.ps1 was not found.
  echo Extract the complete patch into the FORGE project root.
  pause
  exit /b 1
)
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\build-windows.ps1"
set "BUILD_EXIT=%ERRORLEVEL%"
if not "%BUILD_EXIT%"=="0" (
  echo.
  echo [BUILD FAILED] See the error above and the build-logs folder.
  pause
  exit /b %BUILD_EXIT%
)
echo.
echo [SUCCESS] FORGE installer and portable EXE were verified.
pause
exit /b 0
