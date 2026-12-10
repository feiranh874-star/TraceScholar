"""Runtime isolation remains after removing the browser API-key settings feature."""
import pytest
from fastapi.testclient import TestClient
from app import papers
from app.config import Settings
from app.main import create_app

KEY = 'fixture-only-key-no-real-provider'
CONFIG_NAME = 'model-settings.local.json'


def client_for(tmp_path, monkeypatch, **settings):
    monkeypatch.setattr(papers, 'DATA_DIR', tmp_path)
    app = create_app(Settings(**settings))
    return TestClient(app, base_url='http://127.0.0.1:8000', client=('127.0.0.1', 40000))

def test_demo_blocks_every_non_readonly_route_including_new_routes(tmp_path,monkeypatch):
    client=client_for(tmp_path,monkeypatch,app_mode='demo')
    allowed={'/api/research/retrieve','/api/research/mentions'}
    count=0
    for route_path, operations in client.app.openapi()['paths'].items():
        for operation in operations:
            method=operation.upper()
            if method not in {'POST','PUT','PATCH','DELETE'}:continue
            if method=='POST' and route_path in allowed:continue
            path=route_path
            import re
            path=re.sub(r'\{[^}]+\}','00000000-0000-0000-0000-000000000001',path)
            response=client.request(method,path,json={'api_key':KEY})
            assert response.status_code==403,(method,path,response.text)
            assert KEY not in response.text
            count+=1
    assert count>=30
    for path in allowed:
        response=client.post(path,json={'question':'attention'})
        assert response.status_code==200,(path,response.text)

def test_production_defaults_demo_and_rejects_local_mode(monkeypatch):
    monkeypatch.setenv('APP_ENV','production');monkeypatch.setenv('DEMO_PASSWORD','fixture-password-long-enough')
    monkeypatch.delenv('APP_MODE',raising=False)
    assert Settings.from_env().is_demo
    with pytest.raises(ValueError,match='Local mode'):
        create_app(Settings(environment='production',app_mode='local'))

def test_model_redirects_never_forward_authorization():
    from app.model_transport import NoRedirect
    from urllib.request import Request
    req=Request('https://api.deepseek.com/chat/completions',headers={'Authorization':'Bearer '+KEY})
    for code in (301,302,303,307,308):
        assert NoRedirect().redirect_request(req,None,code,'redirect',{},'https://evil.example') is None

def test_removed_credential_routes_and_assets_are_unavailable(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch, app_mode='local', llm_api_key=KEY)
    for path in ('/settings', '/assets/local-settings.js', '/api/local/models'):
        response = client.get(path)
        assert response.status_code == 404
        assert KEY not in response.text
    for method, path in [('PUT','/api/local/models'), ('DELETE','/api/local/models'),
                         ('POST','/api/local/models/test/text'), ('POST','/api/local/models/test/vision')]:
        response=client.request(method,path,json={'api_key':KEY})
        assert response.status_code == 404 and KEY not in response.text
    assert client.app.state.settings.llm_api_key == KEY
    assert '模型设置' not in client.get('/assets/runtime.js').text
    assert client.get('/local-guide').status_code == 200


def test_old_saved_config_is_ignored_and_preserved(tmp_path,monkeypatch):
    tmp_path.mkdir(exist_ok=True)
    saved = tmp_path / CONFIG_NAME
    saved.write_text('invalid old credential file')
    client=client_for(tmp_path,monkeypatch,app_mode='local',llm_api_key=KEY)
    assert client.app.state.settings.llm_api_key == KEY
    assert saved.read_text() == 'invalid old credential file'
    assert not hasattr(client.app.state,'local_models')
    response=client.get('/api/runtime')
    assert response.json()['text_configured'] and KEY not in response.text


def test_demo_strips_environment_keys_and_does_not_start_scheduler(tmp_path,monkeypatch):
    from app import tracking
    monkeypatch.setattr(tracking,'start',lambda *a:pytest.fail('demo scheduler started'))
    demo=client_for(tmp_path,monkeypatch,app_mode='demo',llm_api_key=KEY,vision_api_key=KEY)
    assert not demo.app.state.settings.llm_api_key and not demo.app.state.settings.vision_api_key
    with demo:
        status=demo.get('/api/runtime').json()
        assert status['read_only'] and not status['text_configured'] and not status['vision_configured']


def test_local_mode_rejects_remote_host_and_cross_site_write(tmp_path,monkeypatch):
    client=client_for(tmp_path,monkeypatch,app_mode='local')
    assert client.get('/api/runtime',headers={'Host':'evil.example'}).status_code==403
    assert client.put('/api/library/classification-settings',json={'enabled':True},
                      headers={'Origin':'https://evil.example'}).status_code==403
