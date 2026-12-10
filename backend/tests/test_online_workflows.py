"""Production retains full authenticated workflows and server model configuration."""
import time
import pymupdf
from fastapi.testclient import TestClient
from app import papers, research, reading, agent_tools, vision, document_ops, jobs
from app.config import Settings
from app.main import create_app

PASSWORD='test-only-online-password'
TEXT_KEY='fixture-only-server-text-key'
VISION_KEY='fixture-only-server-vision-key'


def online_client(tmp_path,monkeypatch):
    monkeypatch.setattr(papers,'DATA_DIR',tmp_path)
    settings=Settings(environment='production',demo_password=PASSWORD,enable_api_docs=False,
                      upload_requests_per_minute=10,llm_provider='deepseek',llm_api_key=TEXT_KEY,
                      llm_model='fixture-text',llm_base_url='https://api.deepseek.com',
                      vision_api_key=VISION_KEY,vision_model='fixture-vision')
    c=TestClient(create_app(settings),client=('203.0.113.8',40000))
    c.auth=('viewer',PASSWORD)
    return c


def pdf(text):
    with pymupdf.open() as doc:
        doc.new_page().insert_text((40,60),text)
        return doc.tobytes()


def wait(c,response):
    assert response.status_code==202,response.text
    identifier=response.json()['id']
    for _ in range(300):
        result=c.get('/api/jobs/'+identifier).json()
        with jobs._LOCK:
            if result['status'] not in ('queued','running') and identifier not in jobs._ACTIVE:
                assert result['status']=='done',result
                return result
        time.sleep(.01)
    raise AssertionError('Job did not finish')


def test_production_upload_classification_models_and_delete(tmp_path,monkeypatch):
    client=online_client(tmp_path,monkeypatch)
    assert client.app.state.settings.llm_api_key==TEXT_KEY
    assert client.app.state.settings.vision_api_key==VISION_KEY
    assert client.put('/api/library/classification-settings',json={'enabled':True}).status_code==200
    text='Attention uses query, key and value vectors to combine information.'
    upload=client.post('/api/papers',files={'file':('study.pdf',pdf(text),'application/pdf')})
    assert upload.status_code==201,upload.text
    pid=upload.json()['paper_id']
    assert upload.json()['classification'] is not None
    seen=[]
    monkeypatch.setattr(research,'generate_grounded_answer',lambda *a,**k:seen.append(k['api_key']) or 'Query and key [E1].')
    answer=client.post('/api/research/answer',json={'question':'How does attention use query and key vectors?','paper_ids':[pid]})
    assert answer.status_code==200,answer.text
    assert seen[-1]==TEXT_KEY
    monkeypatch.setattr(reading,'complete_messages',lambda *a,**k:seen.append(k['api_key']) or '注意力使用查询、键和值。')
    assert client.post('/api/papers/'+pid+'/translate',json={'page':1,'text':text}).status_code==200
    assert seen[-1]==TEXT_KEY
    def turn(messages,tools,settings):
        seen.append(settings.llm_api_key)
        return {'content':'done','tool_calls':[]}
    monkeypatch.setattr(agent_tools,'turn',turn)
    r=client.post('/api/research/run',json={'question':'Find attention evidence','paper_ids':[pid]})
    assert r.status_code==200,r.text
    assert seen[-1]==TEXT_KEY
    monkeypatch.setattr(vision,'runner',lambda settings:seen.append(settings.vision_api_key) or (lambda record:{'fixture':True}))
    wait(client,client.post('/api/papers/'+pid+'/vision/1',json={}))
    assert seen[-1]==VISION_KEY
    monkeypatch.setattr(document_ops,'_translation_runner',lambda settings:seen.append(settings.llm_api_key) or (lambda record:{'fixture':True}))
    wait(client,client.post('/api/papers/'+pid+'/translate-document',json={'start':1,'end':1,'target':'zh'}))
    assert seen[-1]==TEXT_KEY
    assert client.delete('/api/papers/'+pid).status_code==204
    assert client.get('/api/papers').json()['total']==0
    assert TEXT_KEY not in answer.text and VISION_KEY not in answer.text


def test_legacy_mode_variable_no_longer_disables_production(monkeypatch,tmp_path):
    monkeypatch.setenv('APP_ENV','production')
    monkeypatch.setenv('APP_MODE','demo')  # Old deployment variable is harmless.
    monkeypatch.setenv('DEMO_PASSWORD',PASSWORD)
    monkeypatch.setenv('LLM_API_KEY',TEXT_KEY)
    monkeypatch.setattr(papers,'DATA_DIR',tmp_path)
    settings=Settings.from_env()
    assert not hasattr(settings,'app_mode')
    app=create_app(settings)
    assert app.state.settings.llm_api_key==TEXT_KEY
    c=TestClient(app);c.auth=('viewer',PASSWORD)
    r=c.post('/api/library/collections',json={'name':'线上收藏夹'})
    assert r.status_code==201,r.text


def test_no_personal_key_forms_runtime_or_browser_write_interceptor(tmp_path,monkeypatch):
    c=online_client(tmp_path,monkeypatch)
    for path in ('/settings','/api/local/models','/api/runtime','/assets/runtime.js','/local-guide'):
        assert c.get(path).status_code==404,path
    for method,path in [('PUT','/api/local/models'),('POST','/api/local/models/test/text')]:
        assert c.request(method,path,json={'api_key':'fixture-only'}).status_code==404
    for path in ('/','/workspace','/reader/00000000-0000-0000-0000-000000000001'):
        html=c.get(path)
        assert html.status_code==200
        assert '/assets/runtime.js' not in html.text
        assert '/assets/classification.js' in html.text
    assert c.get('/assets/classification.js').status_code==200


def test_production_tracking_still_starts_with_lifespan(tmp_path,monkeypatch):
    from app import tracking
    calls=[]
    monkeypatch.setattr(tracking,'start',lambda stop:calls.append(stop))
    client=online_client(tmp_path,monkeypatch)
    with client:
        assert len(calls)==1 and not calls[0].is_set()
    assert calls[0].is_set()
