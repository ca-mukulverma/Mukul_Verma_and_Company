@echo off
REM City Motors portal: double-click to start. Keep this window open.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Install the LTS version from https://nodejs.org and run this again. & pause & exit /b)
start "" http://localhost:8080
node server.js
pause
