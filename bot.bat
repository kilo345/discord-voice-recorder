@echo off
rem Windows start/stop/status for the Discord voice recorder bot.
rem Usage: bot.bat {start|stop|restart|status}   (default: start)
setlocal
cd /d "%~dp0"

set "ARG=%~1"
if "%ARG%"=="" set "ARG=start"

if /i "%ARG%"=="start"   goto start
if /i "%ARG%"=="stop"    goto stop
if /i "%ARG%"=="restart" goto restart
if /i "%ARG%"=="status"  goto status
echo Usage: bot.bat {start^|stop^|restart^|status}
exit /b 1

:start
powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process -Filter \"name='node.exe'\" | Where-Object { $_.CommandLine -match 'index.js' }; if ($p) { Write-Host 'Bot already running.'; exit 0 } else { exit 1 }"
if not errorlevel 1 exit /b 0
start "VoiceRecorderBot" /b cmd /c "node index.js >> \"%CD%\bot.log\" 2>&1"
timeout /t 2 /nobreak >nul
echo Bot started. Log: %CD%\bot.log
exit /b 0

:stop
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"name='node.exe'\" | Where-Object { $_.CommandLine -match 'index.js' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; Write-Host 'Bot stopped.'"
exit /b 0

:restart
call :stop
timeout /t 1 /nobreak >nul
call :start
exit /b 0

:status
powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process -Filter \"name='node.exe'\" | Where-Object { $_.CommandLine -match 'index.js' }; if ($p) { Write-Host ('Running (PID ' + $p.ProcessId + '). Log: ' + '%CD%\bot.log') } else { Write-Host 'Not running.' }"
exit /b 0