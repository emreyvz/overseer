@echo off
setlocal
chcp 65001 >nul
title Overseer
cd /d "%~dp0"
REM set by some editors' terminals; it would make the desktop app start as plain Node
set "ELECTRON_RUN_AS_NODE="

echo.
echo   ================================================
echo      OVERSEER   -   setup and launch
echo   ================================================
echo.

REM ---- 1. make sure uv (the Python toolchain) is installed ----
where uv >nul 2>nul
if errorlevel 1 (
  echo   [setup] Installing uv ^(one time^)...
  powershell -NoProfile -ExecutionPolicy Bypass -c "irm https://astral.sh/uv/install.ps1 | iex"
)
where uv >nul 2>nul
if errorlevel 1 set "PATH=%USERPROFILE%\.local\bin;%PATH%"
where uv >nul 2>nul
if errorlevel 1 (
  echo   ERROR: could not install uv automatically.
  echo   Install it from https://github.com/astral-sh/uv and run this again.
  pause
  exit /b 1
)

REM ---- a server still running from last time keeps package files locked, so stop it first ----
powershell -NoProfile -c "$ProgressPreference='SilentlyContinue'; $c=New-Object Net.Sockets.TcpClient; try { $c.Connect('127.0.0.1',8787) } catch { exit }; $c.Close(); Write-Host '  [setup] Closing the Overseer that is already running...'; try { Invoke-RestMethod -Method Post -TimeoutSec 15 http://127.0.0.1:8787/api/shutdown | Out-Null; Start-Sleep 2 } catch {}"

echo   [1/3] Installing Python dependencies ^(first run downloads a lot, please wait^)...
REM ai-extras is plate reading; if it cannot be installed, go on without it
call uv sync --extra ai-extras
if errorlevel 1 call uv sync
if errorlevel 1 (
  call uv run --no-sync python -c "import uvicorn, cv2, torch" >nul 2>nul
  if errorlevel 1 (
    echo   ERROR: dependency install failed. The reason is in the lines above.
    pause
    exit /b 1
  )
  echo   WARNING: could not update the dependencies, starting with the installed ones.
)

REM ---- fetch AI models (best effort; never blocks launch, optional parts skip) ----
echo   [setup] Checking AI models ^(downloaded once; the app still runs if this is skipped^)...
call uv run --no-sync python -m match.tools.export_models

REM ---- 2. Node present: full desktop app; otherwise: browser ----
where npm >nul 2>nul
if errorlevel 1 (
  echo   Node.js was not found, starting Overseer in your web browser instead.
  echo   ^(Install Node.js from https://nodejs.org if you want the desktop window.^)
  goto browser
)

echo   [2/3] Building the interface...
cd web
if not exist node_modules call npm install
if not exist node_modules\electron\dist call node node_modules\electron\install.js
call npm run build
if errorlevel 1 (
  echo   [setup] The build failed, updating its packages and trying once more...
  call npm install
  call npm run build
)
if not exist dist\index.html (
  echo   ERROR: the interface could not be built. The reason is in the lines above.
  pause
  exit /b 1
)
echo   [3/3] Launching the Overseer desktop app...
call npm run electron
if not errorlevel 1 exit /b 0
cd ..
echo.
echo   The desktop window could not start. The reason is in the lines above.
echo   Press a key to use Overseer in your web browser instead, or close this window.
pause >nul

:browser
echo   [2/3] Opening the browser shortly...
start "" /b powershell -NoProfile -c "Start-Sleep 5; Start-Process 'http://127.0.0.1:8787'"
echo   [3/3] Starting Overseer. Close this window to stop it.
call uv run --no-sync python -m server
if errorlevel 1 pause
