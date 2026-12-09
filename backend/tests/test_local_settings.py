"""Credential boundaries and read-only policy; all model calls are mocked."""
from dataclasses import replace
import json
import os
from types import SimpleNamespace

from fastapi.testclient import TestClient
import httpx
import pytest

from app import papers
from app.config import Settings
from app.main import create_app
from app.local_settings import CONFIG_NAME, LocalModels

KEY = 'fixture-only-key-no-real-provider'
OTHER_KEY = 'fixture-only-second-key-no-provider'


def update(key=KEY):
    return {'text': {'provider':'deepseek', 'base_url':'https://api.deepseek.com',
                     'model':'test-text-model', 'api_key':key}, 'persist':False}


def client_for(tmp_path, monkeypatch, **settings):
    monkeypatch.setattr(papers, 'DATA_DIR', tmp_path)
    app = create_app(Settings(**settings))
    return TestClient(app, base_url='http://127.0.0.1:8000', client=('127.0.0.1', 40000))


def test_memory_config_never_returns_secret_and_reaches_all_consumers(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch, app_mode='local')
    response = client.put('/api/local/models', json=update())
    assert response.status_code == 200
    assert response.json()['text']['configured']
    assert KEY not in response.text
    assert 'no-store' in response.headers['cache-control']
    assert not (tmp_path / CONFIG_NAME).exists()
    assert client.app.state.settings.llm_api_key == KEY
    assert client.get('/api/runtime').json()['text_configured']
    restarted = client_for(tmp_path, monkeypatch, app_mode='local')
    assert not restarted.get('/api/local/models').json()['text']['configured']


def test_persist_reload_permissions_and_clear(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch, app_mode='local')
    body=update(); body['persist']=True
    assert client.put('/api/local/models', json=body).status_code == 200
    path=tmp_path / CONFIG_NAME
    if os.name != 'nt':
        assert path.stat().st_mode & 0o777 == 0o600
    restarted = client_for(tmp_path, monkeypatch, app_mode='local')
    assert restarted.app.state.settings.llm_api_key == KEY
    assert restarted.get('/api/local/models').json()['persisted']
    response=restarted.delete('/api/local/models')
    assert response.status_code == 200 and KEY not in response.text
    assert not path.exists() and not restarted.app.state.settings.llm_api_key


def test_unchecking_save_removes_file_and_blank_keeps_key(tmp_path, monkeypatch):
    client=client_for(tmp_path,monkeypatch)
    body=update();body['persist']=True
    client.put('/api/local/models',json=body)
    body=update(None)
    assert client.put('/api/local/models',json=body).status_code==200
    assert client.app.state.settings.llm_api_key==KEY
    assert not (tmp_path / CONFIG_NAME).exists()


def test_one_model_can_be_configured_independently(tmp_path, monkeypatch):
    client=client_for(tmp_path,monkeypatch)
    body={'vision':{'provider':'doubao','base_url':'https://ark.cn-beijing.volces.com/api/v3',
                    'model':'test-vision-model','api_key':OTHER_KEY},'persist':True}
    r=client.put('/api/local/models',json=body)
    assert r.status_code==200 and not r.json()['text']['configured']
    restarted=client_for(tmp_path,monkeypatch,llm_api_key=KEY)
    assert not restarted.app.state.settings.llm_api_key
    assert restarted.app.state.settings.vision_api_key==OTHER_KEY


@pytest.mark.parametrize('host,origin,peer', [
    ('127.0.0.1:8000','https://evil.example','127.0.0.1'),
    ('evil.example:8000','http://evil.example:8000','127.0.0.1'),
    ('127.0.0.1:8000','http://127.0.0.1:8000','192.0.2.5'),
])
def test_settings_reject_remote_origin_dns_rebinding_and_remote_clients(tmp_path,monkeypatch,host,origin,peer):
    monkeypatch.setattr(papers,'DATA_DIR',tmp_path)
    client=TestClient(create_app(Settings()),base_url='http://'+host,client=(peer,40000))
    for method in ('get','put','delete'):
        r=getattr(client,method)('/api/local/models',headers={'Origin':origin},**({'json':update()} if method=='put' else {}))
        assert r.status_code==403


@pytest.mark.parametrize('bad_url', ['http://api.deepseek.com','https://evil.example',
    'https://api.deepseek.com@evil.example','https://api.deepseek.com/?secret=bad',
    'https://api.deepseek.com/../evil','http://127.0.0.1:9'])
def test_settings_endpoint_allowlist_and_no_secret_echo(tmp_path,monkeypatch,bad_url):
    client=client_for(tmp_path,monkeypatch)
    body=update();body['text']['base_url']=bad_url
    r=client.put('/api/local/models',json=body)
    assert r.status_code==422 and KEY not in r.text
    assert not client.app.state.settings.llm_api_key


def test_validation_errors_do_not_echo_credentials(tmp_path,monkeypatch):
    client=client_for(tmp_path,monkeypatch)
    for body in ({'text':{'api_key':KEY}}, {'unknown':KEY}, {'text':KEY}, [KEY]):
        response=client.put('/api/local/models',json=body)
        assert response.status_code==422 and KEY not in response.text
    assert KEY not in repr(Settings(llm_api_key=KEY,vision_api_key=KEY,demo_password=KEY))


def test_provider_change_requires_new_key(tmp_path,monkeypatch):
    client=client_for(tmp_path,monkeypatch)
    client.put('/api/local/models',json=update())
    body=update(None);body['text'].update(provider='openai',base_url='https://api.openai.com/v1')
    assert client.put('/api/local/models',json=body).status_code==422
    assert client.app.state.settings.llm_base_url=='https://api.deepseek.com'


def test_connection_test_uses_candidate_without_saving(tmp_path,monkeypatch):
    from app import llm
    client=client_for(tmp_path,monkeypatch)
    calls=[]
    monkeypatch.setattr(llm,'complete_messages',lambda *a,**k:calls.append(k) or 'OK')
    response=client.post('/api/local/models/test/text',json=update())
    assert response.status_code==200 and KEY not in response.text
    assert calls[0]['api_key']==KEY
    assert not client.app.state.settings.llm_api_key and not (tmp_path/CONFIG_NAME).exists()
    monkeypatch.setattr(llm,'complete_messages',lambda *a,**k:(_ for _ in ()).throw(RuntimeError(KEY)))
    r=client.post('/api/local/models/test/text',json=update())
    assert r.status_code==502 and KEY not in r.text


def test_demo_strips_keys_ignores_local_file_and_stops_scheduler(tmp_path,monkeypatch):
    from app import tracking
    client=client_for(tmp_path,monkeypatch)
    body=update();body['persist']=True
    client.put('/api/local/models',json=body)
    monkeypatch.setattr(tracking,'start',lambda *a:pytest.fail('demo scheduler started'))
    demo=client_for(tmp_path,monkeypatch,app_mode='demo',llm_api_key=KEY,vision_api_key=OTHER_KEY)
    assert not demo.app.state.settings.llm_api_key and not demo.app.state.settings.vision_api_key
    with demo:
        runtime=demo.get('/api/runtime').json()
        assert runtime['read_only'] and not runtime['text_configured']
    assert demo.get('/api/local/models').status_code==403
    assert (tmp_path/CONFIG_NAME).exists()  # Demo must not edit the local user's config.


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


def test_new_settings_reach_qa_translation_agent_and_background_jobs(tmp_path, monkeypatch):
    import time
    import pymupdf
    from app import research, reading, document_ops, agent_tools, vision
    client=client_for(tmp_path,monkeypatch,app_mode='local')
    text='Attention uses query, key and value vectors to combine information.'
    with pymupdf.open() as pdf:
        pdf.new_page().insert_text((40,60),text)
        payload=pdf.tobytes()
    uploaded=client.post('/api/papers',files={'file':('study.pdf',payload,'application/pdf')})
    assert uploaded.status_code==201
    pid=uploaded.json()['paper_id']
    body=update()
    body['vision']={'provider':'doubao','base_url':'https://ark.cn-beijing.volces.com/api/v3',
                    'model':'fixture-vision','api_key':OTHER_KEY}
    assert client.put('/api/local/models',json=body).status_code==200
    captured=[]
    monkeypatch.setattr(research,'generate_grounded_answer',lambda *a,**k:captured.append(k['api_key']) or 'Query and key [E1].')
    response=client.post('/api/research/answer',json={'question':'How does attention use query and key vectors?','paper_ids':[pid]})
    assert response.status_code==200,response.text
    assert captured==[KEY]
    monkeypatch.setattr(reading,'complete_messages',lambda *a,**k:captured.append(k['api_key']) or '注意力使用查询、键和值向量。')
    assert client.post('/api/papers/'+pid+'/translate',json={'page':1,'text':text,'target':'zh'}).status_code==200
    assert captured[-1]==KEY
    def planned(messages,tools,settings):
        captured.append(settings.llm_api_key)
        return {'content':'No more tools','tool_calls':[]}
    monkeypatch.setattr(agent_tools,'turn',planned)
    r=client.post('/api/research/run',json={'question':'Find attention evidence','paper_ids':[pid]})
    assert r.status_code==200,r.text
    assert captured[-1]==KEY
    for factory in ('_translation_runner','_batch_translation_runner'):
        if hasattr(document_ops,factory):
            def wrap(settings):
                captured.append(settings.llm_api_key)
                return lambda record: {'notice':'fixture-only result'}
            monkeypatch.setattr(document_ops,factory,wrap)
    monkeypatch.setattr(vision,'runner',lambda settings:captured.append(settings.vision_api_key) or (lambda record:{'notice':'fixture-only result'}))
    def wait_for(r):
        assert r.status_code==202,r.text
        job=r.json()
        for _ in range(200):
            item=client.get('/api/jobs/'+job['id']).json()
            if item['status'] not in {'queued','running'}:
                assert item['status']=='done',item
                return
            time.sleep(.01)
        pytest.fail('fixture job not finished')
    wait_for(client.post('/api/papers/'+pid+'/translate-document',json={'start':1,'end':1,'target':'zh'}))
    assert captured[-1]==KEY
    wait_for(client.post('/api/papers/'+pid+'/vision/1',json={}))
    assert captured[-1]==OTHER_KEY


def test_vision_connection_uses_synthetic_image_and_no_paper(tmp_path, monkeypatch):
    import base64
    import io
    import pymupdf
    from app import vision
    captured=[]
    def transport(request, **kwargs):
        payload=json.loads(request.data)
        image=payload['input'][0]['content'][0]['image_url']
        captured.append(request.get_header('Authorization'))
        with pymupdf.open(stream=base64.b64decode(image.split(',',1)[1]),filetype='png') as doc:
            assert doc[0].rect.width>0
        assert payload['max_output_tokens']==32
        return io.BytesIO(json.dumps({'status':'completed','output':[{'type':'message','content':[{'type':'output_text','text':'OK'}]}]}).encode())
    monkeypatch.setattr(vision,'open_model_request',transport)
    client=client_for(tmp_path,monkeypatch)
    body={'vision':{'provider':'doubao','base_url':'https://ark.cn-beijing.volces.com/api/v3',
                    'model':'fixture-vision','api_key':OTHER_KEY}}
    response=client.post('/api/local/models/test/vision',json=body)
    assert response.status_code==200,response.text
    assert captured==['Bearer '+OTHER_KEY] and OTHER_KEY not in response.text
    assert not client.app.state.settings.vision_api_key
