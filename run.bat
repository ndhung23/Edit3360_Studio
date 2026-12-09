@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

title StitchCraft Studio - Dev Server

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed or not in PATH.
    echo Please install Node.js LTS from https://nodejs.org/
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [INFO] Installing dependencies...
    call npm install
    if errorlevel 1 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
)

echo [INFO] Starting StitchCraft Studio at http://localhost:3000 ...
start "" cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:3000"

:server_loop
call npm run dev
echo.
echo [INFO] Dev server stopped/restarting in 2s... (Ctrl+C to quit)
timeout /t 2 /nobreak >nul
goto server_loop
