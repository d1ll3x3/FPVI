@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
if exist "%~dp0fpvi.exe" (
  start "" "%~dp0fpvi.exe"
  exit /b 0
)
if not exist "build" mkdir "build"
if not defined FPVI_RUNTIME_DIR set "FPVI_RUNTIME_DIR=%LOCALAPPDATA%\FPVI\runtime"
if not exist "%FPVI_RUNTIME_DIR%" mkdir "%FPVI_RUNTIME_DIR%"

set "BRIDGE_EXE=bridge\build-win\fpvi_bridge.exe"
if not exist "%BRIDGE_EXE%" if exist "bridge\fpvi_bridge.exe" set "BRIDGE_EXE=bridge\fpvi_bridge.exe"
if not exist "%BRIDGE_EXE%" if exist "fpvi_bridge.exe" set "BRIDGE_EXE=fpvi_bridge.exe"
if not exist "%BRIDGE_EXE%" (
  echo Missing %BRIDGE_EXE%. Build with build_win_msvc.cmd or bridge\build_win.sh first.
  pause
  exit /b 1
)

set "URL=http://127.0.0.1:8765"
curl.exe --noproxy "*" -fsS --max-time 1 "%URL%/status" >nul 2>&1
if errorlevel 1 (
  start "" /B "%BRIDGE_EXE%" >>"build\hangar-service.log" 2>&1
  for /L %%I in (1,1,40) do (
    curl.exe --noproxy "*" -fsS --max-time 1 -H "X-FPVI-Client: hangar" "%URL%/launcher" >nul 2>&1
    if not errorlevel 1 goto :ready
    timeout /t 1 /nobreak >nul 2>&1
  )
)

:ready
where msedge >nul 2>&1
if not errorlevel 1 (
  start "" msedge --app="%URL%/"
  exit /b 0
)
where chrome >nul 2>&1
if not errorlevel 1 (
  start "" chrome --app="%URL%/"
  exit /b 0
)
start "" "%URL%/"
