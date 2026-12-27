@echo off
title RJ Musmul
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0app.ps1" %*
exit /b %ERRORLEVEL%
