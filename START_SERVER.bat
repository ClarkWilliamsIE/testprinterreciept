@echo off
echo.
echo  ========================
echo   Receipt Art Printer
echo  ========================
echo.
echo  Starting print server...
echo  Open frontend\index.html in your browser once the server is ready.
echo.
cd /d "%~dp0backend"
node server.js
pause
