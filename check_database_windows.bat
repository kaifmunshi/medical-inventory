@echo off
setlocal
cd /d "%~dp0"
".venv\Scripts\python.exe" -m backend.db_health
set "result=%errorlevel%"
pause
exit /b %result%
