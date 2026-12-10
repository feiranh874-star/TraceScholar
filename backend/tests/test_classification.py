"""Keyword priority, optional upload classification, folder safety and OCR recovery."""
import time
import uuid
import concurrent.futures
import pymupdf
import pytest
from fastapi.testclient import TestClient
from app import papers, jobs, ocr, classification
from app.config import Settings
from app.main import create_app


def pdf(text, title=None):
    with pymupdf.open() as doc:
        page=doc.new_page()
        page.insert_textbox((40,40,550,750),text,fontsize=10)
        if title: doc.set_metadata({'title':title})
        return doc.tobytes()


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(papers,'DATA_DIR',tmp_path/'data')
    with TestClient(create_app(Settings())) as c: yield c


def upload(c,text,name='study.pdf',**data):
    return c.post('/api/papers',files={'file':(name,pdf(text),'application/pdf')},data=data)


def wait(c,id):
    for _ in range(300):
        r=c.get('/api/jobs/'+id).json()
        with jobs._LOCK:
            if id not in jobs._ACTIVE and r['status'] not in ('queued','running'):return r
        time.sleep(.01)
    pytest.fail('Batch task did not finish')


@pytest.mark.parametrize('heading,body,expected',[
    ('Keywords:','graph neural networks; representation learning.',['graph neural networks','representation learning']),
    ('Index Terms—','remote sensing, image segmentation.',['remote sensing','image segmentation']),
    ('关键词：','自然语言处理；机器翻译。',['自然语言处理','机器翻译']),
    ('关 键 词','密码学、网络安全。',['密码学','网络安全']),
])
def test_keyword_formats(heading,body,expected):
    text='Example Paper\nAbstract\nScientific investigation.\n'+heading+body+'\n1 Introduction\nText.'
    assert classification.keywords_from_pages([{'text':text}])==expected


def test_wrapped_keyword_block_stops_at_body_and_references():
    pages=[{'text':'Abstract\nOverview.\nKey words:\nremote sensing;\nimage segmentation.\nIntroduction\nBackground.'}]
    assert classification.keywords_from_pages(pages)==['remote sensing','image segmentation']
    assert classification.keywords_from_pages([{'text':'Title\nReferences\nKeywords: language model.'}])==[]


def test_keyword_evidence_wins_over_conflicting_summary():
    result=classification.classify({'title':'Computer vision and machine translation','abstract':'Deep learning for language models.'},
        [{'text':'Abstract\nLanguage model study.\nKeywords: remote sensing; hyperspectral.\n1 Introduction\nimage classification','needs_ocr':False}])
    assert result['basis']=='keywords'
    assert result['categories']==['遥感与地理信息']
    assert result['keywords']==['remote sensing','hyperspectral']


def test_fallback_unknown_keywords_and_no_guessed_topic():
    result=classification.classify({'title':'Machine translation with neural networks'},[{'text':'Abstract\nMachine translation study.','needs_ocr':False}])
    assert result['basis']=='summary' and result['categories']==['自然语言处理']
    unknown=classification.classify({},[{'text':'Keywords: botanical ecology; marine biodiversity.\n1 Introduction\nNatural observations.','needs_ocr':False}])
    assert unknown['categories']==['botanical ecology','marine biodiversity']
    none=classification.classify({'title':'A scientific study'},[{'text':'A study reports experimental observations.','needs_ocr':False}])
    assert none['categories']==['待分类'] and none['basis']=='insufficient'
    assert not classification.contains('snlpfile transformerx','nlp')


def test_default_disabled_and_explicit_opt_out(client):
    assert client.get('/api/library/classification-settings').json()=={'enabled':False}
    r=upload(client,'Keywords: remote sensing.\n1 Introduction\nResearch findings.')
    assert r.status_code==201 and r.json()['classification'] is None
    assert not client.get('/api/library/collections').json()['items']
    assert client.put('/api/library/classification-settings',json={'enabled':True}).status_code==200
    r=upload(client,'Keywords: cryptography.\n1 Introduction\nOther research.',name='other.pdf',auto_classify='false')
    assert r.status_code==201 and r.json()['classification'] is None
    assert client.get('/api/library/classification-settings').json()['enabled']


def test_persistent_switch_and_existing_papers_untouched(client):
    original=upload(client,'Keywords: remote sensing.\n1 Introduction\nAn investigation.').json()
    client.put('/api/library/classification-settings',json={'enabled':True})
    fresh=TestClient(create_app(Settings()))
    assert fresh.get('/api/library/classification-settings').json()['enabled']
    assert fresh.get('/api/papers/'+original['paper_id']).json()['classification'] is None
    client.put('/api/library/classification-settings',json={'enabled':False})
    assert not classification.enabled()


def test_folder_reuse_many_to_many_and_removal_never_deletes_paper(client):
    manual=client.post('/api/library/collections',json={'name':'老师推荐'}).json()
    existing=client.post('/api/library/collections',json={'name':'遥感与地理信息'}).json()
    r=upload(client,'Keywords: remote sensing; hyperspectral.\n1 Introduction\nResearch in earth observation.',auto_classify='true',collection_id=manual['id'])
    assert r.status_code==201,r.text
    paper=r.json()
    assert set(paper['collection_ids'])=={manual['id'],existing['id']}
    assert paper['classification']['categories']==['遥感与地理信息']
    assert len(client.get('/api/library/collections').json()['items'])==2
    pid=paper['paper_id']
    assert client.delete('/api/library/collections/'+existing['id']+'/papers/'+pid).status_code==200
    after=client.get('/api/papers/'+pid).json()
    assert after['collection_ids']==[manual['id']]
    assert client.get('/api/papers/'+pid+'/source.pdf').status_code==200


def test_duplicate_idempotence_and_no_readding_manual_removal(client):
    content=pdf('Keywords: graph neural networks.\n1 Introduction\nNetwork representation methods.')
    def send(enabled):
        return client.post('/api/papers',files={'file':('same.pdf',content,'application/pdf')},data={'auto_classify':str(enabled).lower()})
    first=send(False).json()
    second=send(True)
    assert second.status_code==200 and second.json()['duplicate']
    paper=second.json();cid=paper['collection_ids'][0]
    client.delete('/api/library/collections/'+cid+'/papers/'+paper['paper_id'])
    third=send(True).json()
    assert third['paper_id']==first['paper_id'] and third['collection_ids']==[]
    assert client.get('/api/papers').json()['total']==1


def test_batch_snapshot_survives_version_decision_and_cancel(client):
    upload(client,'Keywords: remote sensing.\n1 Introduction\nVersion seven satellite imaging methods.','1706.03762v7.pdf')
    files=[
        ('files',('1706.03762v1.pdf',pdf('Keywords: remote sensing.\n1 Introduction\nVersion one satellite imaging methods.'),'application/pdf')),
        ('files',('fresh.pdf',pdf('Keywords: cryptography.\n1 Introduction\nSecure encryption methods.'),'application/pdf')),
        ('files',('broken.pdf',b'bad','application/pdf')),
    ]
    r=client.post('/api/library/batch-upload',files=files,data={'auto_classify':'true'})
    assert r.status_code==202,r.text
    job=wait(client,r.json()['id'])
    assert job['payload']['auto_classify'] is True
    entries=job['file_results']
    assert entries[0]['status']==409
    assert entries[1]['result']['classification']['categories']==['网络与信息安全']
    assert entries[2]['status']==400
    assert len(client.get('/api/library/collections').json()['items'])==1
    client.put('/api/library/classification-settings',json={'enabled':False})
    r=client.post('/api/jobs/'+job['id']+'/files/0/resolve',json={'action':'keep_both'})
    assert r.status_code==200,r.text
    assert r.json()['result']['classification']['categories']==['遥感与地理信息']


def test_cancel_version_creates_no_categories(client):
    upload(client,'Keywords: remote sensing.\n1 Introduction\nVersion seven methods.','1706.03762v7.pdf')
    r=client.post('/api/library/batch-upload',files=[('files',('1706.03762v1.pdf',pdf('Keywords: cryptography.\n1 Introduction\nVersion one secure methods.'),'application/pdf'))],data={'auto_classify':'true'})
    job=wait(client,r.json()['id'])
    assert job['file_results'][0]['status']==409
    assert client.post('/api/jobs/'+job['id']+'/files/0/resolve',json={'action':'cancel'}).status_code==200
    assert not client.get('/api/library/collections').json()['items']


def test_scan_deferred_then_ocr_reindex_classifies(client):
    r=client.post('/api/papers',files={'file':('scan.pdf',pdf('',title='Transformer scanned study'),'application/pdf')},data={'auto_classify':'true'})
    assert r.status_code==201,r.text
    paper=r.json()
    assert paper['classification']['status']=='pending_ocr' and paper['collection_ids']==[]
    path=papers._papers_dir()/paper['paper_id']/'pages'/'000001.json'
    page=papers._read_metadata(path)
    page.update(text='Keywords: remote sensing; hyperspectral.\n1 Introduction\nAn earth observation study.',needs_ocr=False,text_origin='ocr')
    jobs.atomic(path,page)
    client.put('/api/library/classification-settings',json={'enabled':False})
    ocr._reindex(paper['paper_id'])
    after=client.get('/api/papers/'+paper['paper_id']).json()
    assert after['classification']['basis']=='keywords'
    assert after['classification']['categories']==['遥感与地理信息']
    assert len(after['collection_ids'])==1


def test_folder_capacity_reports_unassigned_categories(client,monkeypatch):
    from app import organizer
    organizer._save([{'id':str(uuid.uuid4()),'name':'manual '+str(i),'created_at':'2026-12-10'} for i in range(100)])
    r=upload(client,'Keywords: cryptography.\n1 Introduction\nA secure network study.',auto_classify='true')
    assert r.status_code==201
    assert r.json()['classification']['status']=='collection_limit'
    assert r.json()['classification']['categories']==[]
    assert client.get('/api/papers').json()['total']==1


def test_failed_classification_keeps_successful_upload(client,monkeypatch):
    from app import organizer
    monkeypatch.setattr(organizer,'_save',lambda *a:(_ for _ in ()).throw(OSError('fixture full disk')))
    r=upload(client,'Keywords: remote sensing.\n1 Introduction\nA study.',auto_classify='true')
    assert r.status_code==201 and r.json()['classification']['status']=='failed'
    assert client.get('/api/papers/'+r.json()['paper_id']+'/source.pdf').status_code==200


def test_production_allows_classification_settings_after_login(client):
    password='test-only-online-password'
    online=TestClient(create_app(Settings(environment='production',demo_password=password,
                     upload_requests_per_minute=10,enable_api_docs=False)))
    assert online.get('/api/library/classification-settings').status_code==401
    online.auth=('viewer',password)
    assert online.put('/api/library/classification-settings',json={'enabled':True}).status_code==200
    assert classification.enabled()


def test_concurrent_imports_reuse_single_category(client):
    def insert(i):
        return upload(client,'Keywords: remote sensing.\n1 Introduction\nDistinct study number '+str(i),'paper'+str(i)+'.pdf',auto_classify='true')
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        results=list(pool.map(insert,range(2)))
    assert all(r.status_code==201 for r in results)
    folders=client.get('/api/library/collections').json()['items']
    assert len(folders)==1 and len(folders[0]['paper_ids'])==2
