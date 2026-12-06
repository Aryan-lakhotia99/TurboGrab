@echo off
setlocal
title TurboGrab Chrome/Edge/Firefox Native Registry Installer
set "REPO_ROOT=%~dp0.."
if exist "%~dp0electron\engine\browserDetector.cjs" set "REPO_ROOT=%~dp0"
cd /d "%REPO_ROOT%"

echo ======================================================================
echo    TurboGrab Native Browser Host Registry Setup
echo ======================================================================
echo.

set "EXT_ID=%~1"
where node >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [Error] Node.js is required to generate and register the native host manifest.
    echo Use the in-app Browser Integration Hub in TurboGrab to register your Extension ID.
    goto :done
)

if "%EXT_ID%"=="" (
    echo Note: No Chromium Extension ID was supplied on the command line.
    echo Usage: install-chrome-integration.bat ^<32-char-extension-id^>
    echo You can find your Extension ID in chrome://extensions ^(Developer mode^).
    echo Proceeding to register Firefox and check existing configuration...
    echo.
)

node -e "const { registerNativeHost } = require('./electron/engine/browserDetector.cjs'); const res = registerNativeHost({ extensionId: process.argv[1] || '' }); console.log(JSON.stringify(res, null, 2)); if (!res.chromiumRegistered && process.argv[1]) process.exit(1);" "%EXT_ID%"
if %ERRORLEVEL% EQU 0 (
    echo.
    echo [OK] Native Host registration completed.
) else (
    echo.
    echo [Warning] Native Host registration reported errors. Check the Extension ID and try again.
)

:done
echo.
if "%~1"=="" pause
endlocal
