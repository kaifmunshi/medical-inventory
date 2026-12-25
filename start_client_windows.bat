@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  python -m venv .venv
  if errorlevel 1 goto :failed
)
".venv\Scripts\python.exe" -u -m scripts.client_start
if errorlevel 1 goto :failed
exit /b 0

:failed
echo Medical Inventory could not start. Check the message above.
pause
exit /b 1
