@echo off
rem Offline / LAN mode for Windows. Turn on the hotspot (or join the same Wi-Fi), then double-click this file.
cd /d "%~dp0"
set LAN_MODE=1
node server.js
pause
