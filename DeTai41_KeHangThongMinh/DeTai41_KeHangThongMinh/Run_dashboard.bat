@echo off
chcp 65001 >nul
cd /d "%~dp0node-red"
node start.js
pause
