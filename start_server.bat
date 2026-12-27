@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting 1v1 MOBA LAN Server...
python server.py
pause
