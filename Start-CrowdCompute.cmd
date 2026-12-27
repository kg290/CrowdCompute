@echo off
setlocal
pushd "%~dp0"
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 22.18 or newer and start again.
  goto failure
)
if not exist "node_modules\ws\package.json" (
  echo Installing the locked packages for this checkout...
  call npm.cmd ci --no-fund
  if errorlevel 1 goto failure
)
if not exist "dist\index.html" (
  call npm.cmd run build
  if errorlevel 1 goto failure
)
set "HOST=127.0.0.1"
set "PORT=4173"
set "TLS_KEY="
set "TLS_CERT="
set "CROWD_ORIGIN="
node.exe --experimental-strip-types "%~dp0server\start.ts" --desktop
if errorlevel 1 goto failure
popd
exit /b 0
:failure
echo CrowdCompute could not start. See the message above.
pause
popd
exit /b 1
