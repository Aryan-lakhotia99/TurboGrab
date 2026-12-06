@echo off
title TurboGrab Desktop Accelerator
cd /d "%~dp0\.."

echo ======================================================================
echo    TurboGrab Smart Download Manager
echo    Pure Node.js / Electron Desktop App
echo ======================================================================
echo.
if not exist "node_modules\" (
    echo Installing Node.js dependencies for first run...
    call npm install
    if errorlevel 1 goto END
)
if not exist "dist\index.html" (
    echo Building production UI bundle ^(first-time setup^)...
    call npm run build
    if errorlevel 1 goto END
)

echo Choose an option:
echo   [1] Start TurboGrab Desktop + Launch Chrome with Extension
echo   [2] Start TurboGrab Desktop Only
echo.
choice /c 12 /t 5 /d 1 /m "Select option (defaulting to 1 in 5s):"

if errorlevel 2 goto ONLY_DESKTOP
if errorlevel 1 goto WITH_CHROME

:WITH_CHROME
call "%~dp0Start-TurboGrab-With-Chrome.bat"
goto END

:ONLY_DESKTOP
echo Launching native desktop window...
call npm run start:prod

:END
pause
