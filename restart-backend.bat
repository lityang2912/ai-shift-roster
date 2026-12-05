@echo off
rem Restart the ShiftCover backend on port 4000.
rem Kills any old (zombie) server still holding the port, then starts the
rem backend from THIS repo with the demo business seeded. Data in
rem backend\data\store.json is kept.
cd /d "%~dp0backend"
echo Stopping anything on port 4000...
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":4000 " ^| findstr LISTENING') do taskkill /F /T /PID %%p
timeout /t 1 /nobreak >nul
echo Starting backend...
set SEED_DEMO_BUSINESS=1
call npx tsx server.ts
echo.
echo Backend stopped. Press any key to close.
pause >nul
