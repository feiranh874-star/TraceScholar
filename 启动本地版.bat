@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "TRACE_PY=py -3"
py -3 -c "import sys; assert sys.version_info >= (3,10)" >nul 2>&1
if errorlevel 1 (
  set "TRACE_PY=python"
  python -c "import sys; assert sys.version_info >= (3,10)" >nul 2>&1
  if errorlevel 1 (
    echo 请安装 Python 3.10 或更新版本，并勾选 Add Python to PATH。
    pause
    exit /b 1
  )
)
if not exist "backend\.venv\Scripts\python.exe" (
  %TRACE_PY% -m venv backend\.venv
  if errorlevel 1 goto failed
)
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
if errorlevel 1 goto failed
backend\.venv\Scripts\python.exe scripts\start_local.py
if errorlevel 1 goto failed
exit /b 0
:failed
echo 启动失败，请查看上面的错误，检查网络、Python 和端口后重试。
pause
exit /b 1
