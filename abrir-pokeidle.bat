@echo off
cd /d "%~dp0"
if exist "%~dp0node_modules\electron\dist\electron.exe" (
  start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0pokeidle-hub\main.js"
  exit /b 0
)
start "" /min cmd /c "npm run pokeidle"
