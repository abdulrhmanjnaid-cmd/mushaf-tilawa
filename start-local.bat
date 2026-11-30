@echo off
cd /d "%~dp0"
title Mushaf Tilawa - Local Server

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js was not found. Please install Node.js LTS from https://nodejs.org/
  pause
  exit /b 1
)

if not exist node_modules\vite (
  echo [*] Installing project dependencies (first time only)...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed. Check your internet connection and try again.
    pause
    exit /b 1
  )
)

echo [*] Starting local server on http://localhost:5173
echo [*] Keep this window open while using the app.
start "" "http://localhost:5173"
call npm run dev
pause
