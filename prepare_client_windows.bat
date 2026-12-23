@echo off
setlocal
cd /d "%~dp0"

echo ==========================================
echo Medical Inventory - Client Update
echo ==========================================

set "update_stage=setup"
if not exist ".venv\Scripts\python.exe" (
  echo Python environment is missing. Running initial setup...
  call setup_friend_windows.bat
  if errorlevel 1 goto :failed
)

set "update_stage=health"
echo Running local read-only database preflight...
".venv\Scripts\python.exe" -m backend.db_health
if errorlevel 2 goto :failed

set "update_stage=python"
echo [1/4] Updating Python dependencies...
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto :failed

set "update_stage=install"
echo [2/4] Installing locked frontend dependencies...
pushd frontend
call npm ci
if errorlevel 1 (
  popd
  goto :failed
)

set "update_stage=build"
echo [3/4] Building optimized production frontend...
call npm run build
if errorlevel 1 (
  popd
  goto :failed
)
popd

set "update_stage=database"
echo [4/4] Backing up and optimizing the client database...
".venv\Scripts\python.exe" scripts\optimize_client_db.py
if errorlevel 1 goto :failed

echo.
echo Client update completed successfully.
set "update_stage=complete"
call :report
echo Use start_client_windows.bat to run the optimized application.
pause
exit /b 0

:failed
echo.
echo Update failed at step %update_stage%. Check the messages above.
call :report
pause
exit /b 1

:report
if not exist ".venv\Scripts\python.exe" (
  echo Cannot generate the diagnostic report without Python.
  exit /b 0
)
".venv\Scripts\python.exe" -m scripts.update_report %update_stage%
if errorlevel 1 echo Diagnostic report failed. Update status is unchanged.
exit /b 0
