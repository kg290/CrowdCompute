@echo off
setlocal
pushd "%~dp0"
set "NODE_EXE=node.exe"
if exist "runtime\node.exe" (
  set "NODE_EXE=%~dp0runtime\node.exe"
  goto serve
)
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
:serve
set "HOST=127.0.0.1"
set "PORT=4173"
if defined CROWD_LOCAL_PORT set "PORT=%CROWD_LOCAL_PORT%"
set "TLS_KEY="
set "TLS_CERT="
set "CROWD_ORIGIN="
"%NODE_EXE%" --experimental-strip-types "%~dp0server\start.ts" --desktop
if errorlevel 1 goto failure
popd
exit /b 0
:failure
echo CrowdCompute could not start. See the message above.
pause
popd
exit /b 1
