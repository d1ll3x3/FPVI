@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
if not defined FPVI_RUNTIME_DIR set "FPVI_RUNTIME_DIR=%LOCALAPPDATA%\FPVI\runtime"
if not exist "%FPVI_RUNTIME_DIR%" mkdir "%FPVI_RUNTIME_DIR%"

set "PROFILE=%~1"
if "%PROFILE%"=="" (
  if exist "build\launcher-active.json" (
    set "PROFILE=build\launcher-active.json"
  ) else (
    set "PROFILE=profiles\GameSir-Mode2.json"
  )
)

if not exist "%PROFILE%" (
  echo Profile not found: %PROFILE%
  exit /b 1
)

set "BRIDGE_EXE=bridge\build-win\fpvi_bridge.exe"
if not exist "%BRIDGE_EXE%" if exist "bridge\fpvi_bridge.exe" set "BRIDGE_EXE=bridge\fpvi_bridge.exe"
if not exist "%BRIDGE_EXE%" if exist "fpvi_bridge.exe" set "BRIDGE_EXE=fpvi_bridge.exe"
if not defined FPVI_PUENTE_ACTIVO (
  curl.exe --noproxy "*" -fsS --max-time 1 "http://127.0.0.1:8765/status" >nul 2>&1
  if errorlevel 1 if exist "%BRIDGE_EXE%" (
    start "" /B "%BRIDGE_EXE%" >>"build\hangar-service.log" 2>&1
    timeout /t 1 /nobreak >nul 2>&1
  )
)

set "PY="
if exist "%~dp0python\python.exe" (
  "%~dp0python\python.exe" -c "import sys" >nul 2>&1
  if not errorlevel 1 set "PY="%~dp0python\python.exe""
)
if not defined PY if defined FPVI_PYTHON (
  "%FPVI_PYTHON%" -c "import sys" >nul 2>&1
  if not errorlevel 1 set "PY="%FPVI_PYTHON%""
)
if not defined PY (
  py -3 -c "import sys" >nul 2>&1
  if not errorlevel 1 set "PY=py -3"
)
if not defined PY if exist "%LOCALAPPDATA%\Python\bin\python.exe" (
  "%LOCALAPPDATA%\Python\bin\python.exe" -c "import sys" >nul 2>&1
  if not errorlevel 1 set "PY="%LOCALAPPDATA%\Python\bin\python.exe""
)
if not defined PY (
  for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*" "%LOCALAPPDATA%\Python\pythoncore-3*" "%ProgramFiles%\Python3*") do (
    if not defined PY if exist "%%~fD\python.exe" (
      "%%~fD\python.exe" -c "import sys" >nul 2>&1
      if not errorlevel 1 set "PY="%%~fD\python.exe""
    )
  )
)
if not defined PY (
  python -c "import sys" >nul 2>&1
  if not errorlevel 1 set "PY=python"
)
if not defined PY (
  echo [FPVI] Python 3 was not found on this Windows PC ^(or only the Microsoft Store alias exists^).
  echo Install Python 3 from https://www.python.org/downloads/ or place an embeddable runtime in "%~dp0python\".
  if not defined FPVI_PUENTE_ACTIVO pause
  exit /b 1
)

set "AUDIO_EXE=audio\build-win\fpvi_sonido.exe"
if not exist "%AUDIO_EXE%" if exist "audio\fpvi_sonido.exe" set "AUDIO_EXE=audio\fpvi_sonido.exe"
if exist "%AUDIO_EXE%" (
  for /f "usebackq delims=" %%A in (`%PY% -c "import json,sys; d=json.load(open(sys.argv[1],'r',encoding='utf-8')); print('1' if d.get('audio',{}).get('enabled',True) else '0')" "%PROFILE%" 2^>nul`) do (
    if "%%A"=="1" (
      if not exist "build" mkdir "build"
      start "" /B "%AUDIO_EXE%" --shm-tune >>"build\sonido.log" 2>&1
    )
  )
)

%PY% -B pilot\fpvi_pilot.py --profile "%PROFILE%" %2 %3 %4 %5 %6 %7 %8 %9
