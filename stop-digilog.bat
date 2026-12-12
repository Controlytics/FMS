@echo off
title DigiLog - Stopping All Services
color 0C
echo.
echo  ============================================
echo   DigiLog - Stopping All Services
echo  ============================================
echo.

:: The windows are found by the "title DigiLog ..." marker start-digilog.bat puts
:: in their command line, NOT by window title: Windows 11 hosts consoles in
:: Windows Terminal, where a cmd window has no window of its own, so
:: `taskkill /FI "WINDOWTITLE eq DigiLog*"` matched nothing and the servers kept
:: running. /T kills the whole tree - the API port belongs to tsx's child
:: process, and killing only that leaves `tsx watch` alive to restart it.
echo [1/2] Stopping Frontend (Vite)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cmd.exe' -and $_.CommandLine -match 'title DigiLog Web' } | ForEach-Object { taskkill /T /F /PID $_.ProcessId }" >NUL 2>&1
echo       Done

echo [2/2] Stopping Backend API...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cmd.exe' -and $_.CommandLine -match 'title DigiLog API' } | ForEach-Object { taskkill /T /F /PID $_.ProcessId }" >NUL 2>&1
echo       Done

:: Redis/Memurai and the MQTT broker (EMQX / Mosquitto) are no longer part of
:: DigiLog, so they are NOT stopped here. This used to run
:: `taskkill /IM redis-server.exe /F` and `C:\Users\hello\emqx\bin\emqx.cmd stop`,
:: which stopped those for every other project on the PC as well.

echo.
echo  All services stopped.
echo.
pause
