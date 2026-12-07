@echo off
rem Windows: double-click to start Hyper Do (Electron + Vite dev).
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js not found. Install it from https://nodejs.org & pause & exit /b 1)
node scripts\start.mjs %*
if errorlevel 1 pause
