"""Run from the bundled virtualenv; all paths resolve from the checkout root."""
from pathlib import Path
import os
import sys

ROOT = Path(__file__).resolve().parents[1]
# Read the legacy .env before app imports, but never honor a network bind override.
from dotenv import load_dotenv
load_dotenv(ROOT / '.env', override=False)
os.environ['APP_ENV'] = 'development'
os.environ['APP_MODE'] = 'local'
os.environ['DEMO_PASSWORD'] = ''
os.environ.setdefault('STORAGE_DIR', str(ROOT / 'data'))
sys.path.insert(0, str(ROOT / 'backend'))
os.chdir(ROOT)
if __name__ == '__main__':
    import uvicorn
    print('TraceScholar 本地版：http://127.0.0.1:8000  |  停止服务：Ctrl+C')
    uvicorn.run('app.main:app', host='127.0.0.1', port=8000, workers=1, proxy_headers=False)
