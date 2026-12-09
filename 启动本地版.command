#!/bin/bash
set -eu
cd -- "$(dirname -- "$0")"
trap 'code=$?; if [ "$code" -ne 0 ]; then echo "启动失败，请查看上面的错误。按回车关闭。"; read -r _; fi' EXIT
if ! command -v python3 >/dev/null 2>&1; then
  echo '请先安装 Python 3.10 或更新版本，再运行此文件。'
  exit 1
fi
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)' || { echo '需要 Python 3.10 或更新版本。'; exit 1; }
if [ ! -x backend/.venv/bin/python ]; then python3 -m venv backend/.venv; fi
backend/.venv/bin/python -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)' || { echo '虚拟环境过旧，请重新创建 backend/.venv。'; exit 1; }
# pip uses its cache and only installs when requirements have changed.
backend/.venv/bin/python -m pip install -r backend/requirements.txt
backend/.venv/bin/python scripts/start_local.py
