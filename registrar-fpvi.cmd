@echo off
setlocal
cd /d "%~dp0"

set "FPVI_ROOT=%~dp0"
if "%FPVI_ROOT:~-1%"=="\" set "FPVI_ROOT=%FPVI_ROOT:~0,-1%"
set "FPVI_EXE=%FPVI_ROOT%\fpvi.exe"

if not exist "%FPVI_EXE%" (
  echo [FPVI] fpvi.exe no encontrado en "%FPVI_ROOT%". Compila primero con build_win_msvc.cmd.
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$root = '%FPVI_ROOT%';" ^
  "$exe  = '%FPVI_EXE%';" ^
  "$appPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\fpvi.exe';" ^
  "New-Item -Path $appPath -Force | Out-Null;" ^
  "Set-ItemProperty -Path $appPath -Name '(Default)' -Value $exe;" ^
  "Set-ItemProperty -Path $appPath -Name 'Path' -Value $root;" ^
  "$binDir = Join-Path $env:USERPROFILE '.local\bin';" ^
  "New-Item -ItemType Directory -Force -Path $binDir | Out-Null;" ^
  "$cmdFile = Join-Path $binDir 'fpvi.cmd';" ^
  "Set-Content -Path $cmdFile -Encoding ASCII -Value ('@start \"\" \"' + $exe + '\" %*');" ^
  "$userPath = [Environment]::GetEnvironmentVariable('Path', 'User');" ^
  "if (-not $userPath) { $userPath = '' };" ^
  "$parts = $userPath -split ';' | Where-Object { $_ -ne '' };" ^
  "if (-not ($parts | Where-Object { $_.TrimEnd('\') -ieq $binDir.TrimEnd('\') })) {" ^
  "  $newPath = (($parts + $binDir) -join ';');" ^
  "  [Environment]::SetEnvironmentVariable('Path', $newPath, 'User');" ^
  "}" ^
  "$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\FPVI.lnk';" ^
  "$wsh = New-Object -ComObject WScript.Shell;" ^
  "$lnk = $wsh.CreateShortcut($startMenu);" ^
  "$lnk.TargetPath = $exe;" ^
  "$lnk.WorkingDirectory = $root;" ^
  "$lnk.IconLocation = ($exe + ',0');" ^
  "$lnk.Description = 'FPVI - Hangar Studio';" ^
  "$lnk.Save();" ^
  "Write-Host '[OK] Registrado: fpvi / start fpvi / Win+R -> fpvi / Menu Inicio (FPVI)'"
