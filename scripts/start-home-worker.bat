@echo off
rem Starts the render worker on a Windows home PC behind a Cloudflare tunnel.
rem Double-click this file, or run it from a terminal. Guide: docs\HOME_HOSTING.md
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-home-worker.ps1"
pause
