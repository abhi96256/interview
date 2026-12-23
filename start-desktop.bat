@echo off
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
echo Starting Interview Copilot (Hidden from Screen Share)...
.\node_modules\.bin\electron.cmd .
