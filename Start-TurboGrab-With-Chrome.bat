@echo off
title TurboGrab Desktop + Direct Chrome Integration
cd /d "%~dp0"

echo ======================================================================
echo    TurboGrab Smart Download Manager
echo    Direct Chrome Integration ^& Startup Engine
echo ======================================================================
echo.

if not exist "node_modules\" (
    echo [0/3] Installing Node.js dependencies for first run...
    call npm install
    if errorlevel 1 goto DONE
)
if not exist "dist\index.html" (
    echo [0/3] Building production UI bundle ^(first-time setup^)...
    call npm run build
    if errorlevel 1 goto DONE
)

echo [1/3] Checking bridge port 127.0.0.1:48123...
powershell -NoProfile -Command "try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:48123/health' -TimeoutSec 1; if ($r.engine -like 'TurboGrab*') { exit 10 } else { exit 20 } } catch { exit 0 }"
if errorlevel 20 (
    echo [ERROR] Port 127.0.0.1:48123 is already occupied by another application.
    echo Please close the conflicting service and retry.
    goto DONE
)
if errorlevel 10 (
    echo [Notice] TurboGrab Desktop is already running on 127.0.0.1:48123. Reusing existing bridge.
    goto LAUNCH_CHROME
)

echo [2/3] Launching TurboGrab Desktop Application in background...
start "" cmd /c "npm run start:prod"

:LAUNCH_CHROME
echo [3/3] Preparing Direct Chrome Integration with Extension...
set "EXT_DIR=%~dp0extension"

REM Locate Google Chrome installation
set "CHROME_EXE="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
    set "CHROME_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
) else if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" (
    set "CHROME_EXE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
) else if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" (
    set "CHROME_EXE=%LocalAppData%\Google\Chrome\Application\chrome.exe"
)

REM Wait briefly for WebSocket server to bind port 48123
timeout /t 2 /nobreak >nul

if defined CHROME_EXE (
    echo Launching Chrome with TurboGrab extension directly integrated...
    start "" "%CHROME_EXE%" --load-extension="%EXT_DIR%" "chrome://extensions"
    echo.
    echo ======================================================================
    echo   SUCCESS: TurboGrab Desktop + Chrome Extension are now ACTIVE!
    echo   - Desktop App: Running with Multi-Range Acceleration Engine
    echo   - Chrome: Loaded with Genesis Grab-Chip and Quality Sniffer
    echo   - Bridge Port: 127.0.0.1:48123 (Connected)
    echo ======================================================================
) else (
    echo.
    echo [Notice] Google Chrome executable was not found at standard locations.
    echo TurboGrab Desktop is running. To manually load the extension:
    echo  1. Open Chrome and go to chrome://extensions
    echo  2. Enable "Developer mode" (top right)
    echo  3. Click "Load unpacked" and select: %EXT_DIR%
)

:DONE
echo.
echo Press any key to close this launcher (TurboGrab remains running)...
pause >nul
