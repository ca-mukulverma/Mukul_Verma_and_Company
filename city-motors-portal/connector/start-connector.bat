@echo off
title City Motors Tally connector
REM Double-click to start. Keep this window open while Tally is in use.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Install the LTS version from https://nodejs.org and run this again. & pause & exit /b)
node connector.js
pause
