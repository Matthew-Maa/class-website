@echo off
setlocal
cd /d "%~dp0"

rem ==========================================================================
rem  Class website backup - weekly snapshot of class.db + public/uploads
rem  Output: ..\班级网站备份\自动\backup-{full|db}-YYYYMMDD-HHMM.zip
rem  Usage:
rem     backup.bat                 full check, pauses at the end (double-click OK)
rem     backup.bat --full          force a full backup (db + uploads)
rem     backup.bat --no-uploads    database only
rem     backup.bat --dry-run       report only, write nothing
rem     backup.bat --no-pause      for Windows Task Scheduler
rem     backup.bat --keep 12       keep the newest 12 archives (default 8)
rem ==========================================================================

set "NODE=node"
where node >nul 2>nul
if errorlevel 1 (
  if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
)
"%NODE%" -v >nul 2>nul
if errorlevel 1 (
  echo.
  echo [x] Node.js not found. Please install Node.js 18+ first: https://nodejs.org
  echo.
  if not "%~1"=="--no-pause" pause
  exit /b 1
)

rem 切到 UTF-8，让 backup.js 的中文输出正常显示（本文件为 GBK，故须在调用前切换）
chcp 65001 >nul
"%NODE%" "%~dp0server\backup.js" %*
set "RC=%ERRORLEVEL%"
chcp 936 >nul

echo.
if "%RC%"=="0" (
  echo [OK] Backup finished.
) else (
  echo [x] Backup FAILED ^(exit code %RC%^). See the output above and _backup_log.txt
)

rem Pause only for interactive double-click use
echo %* | find /i "--no-pause" >nul
if errorlevel 1 (
  echo.
  echo Press any key to close...
  pause >nul
)

endlocal & exit /b %RC%
