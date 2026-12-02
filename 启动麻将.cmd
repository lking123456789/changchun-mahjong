@echo off
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  python -m venv .venv
  if errorlevel 1 goto failed
)
".venv\Scripts\python.exe" -c "import fastapi, uvicorn, websockets" >nul 2>&1
if errorlevel 1 (
  ".venv\Scripts\python.exe" -m pip install -r backend\requirements.txt
  if errorlevel 1 goto failed
)
".venv\Scripts\python.exe" -m backend.launch --open-browser
if errorlevel 1 goto failed
goto finished
:failed
echo Mahjong could not start. Check the message above.
:finished
pause
