@echo off
REM Export the dashboard's data and upload the static site to the cPanel host.
REM Starts the backend for a minute if it isn't running. PattN (VPN) must be on
REM so TSETMC / IEE are reachable. Settings: scripts\publish_static.ini
REM Log: scripts\publish_static.log
REM Add --no-upload to only export into static_site\data for a local test.

cd /d "%~dp0.."
"backend\.venv\Scripts\python.exe" "scripts\publish_static.py" %*
