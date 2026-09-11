@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0convert-xlsx.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0convert-xlsx2.ps1"
echo.
pause
upload.bat
pause
