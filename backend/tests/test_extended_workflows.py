import json
import time
import uuid
import threading
import pymupdf
import pytest
from fastapi.testclient import TestClient
from app import papers,jobs,document_ops,agent_tools,tracking,discovery,research
from app.main import create_app
from app.config import Settings

@pytest.fixture
def client(tmp_path,monkeypatch):
    monkeypatch.setattr(papers,'DATA_DIR',tmp_path/'data')
    with TestClient(create_app(Settings(llm_api_key='test',llm_model='test',llm_base_url='https://example.invalid'))) as c:yield c
    assert not jobs._ACTIVE

def pdf(text,table=False):
    doc=pymupdf.open();p=doc.new_page();p.insert_text((40,40),text,fontsize=11)
    if table:
        xs=[40,180,300];ys=[100,130,160,190]
        for x in xs:p.draw_line((x,ys[0]),(x,ys[-1]))
        for y in ys:p.draw_line((xs[0],y),(xs[-1],y))
        for r,row in enumerate([['Model','BLEU'],['Base','27.3'],['Big','28.4']]):
            for c,v in enumerate(row):p.insert_text((xs[c]+8,ys[r]+20),v)
        p.insert_text((40,90),'Table 1: Translation scores')
    data=doc.tobytes();doc.close();return data

def upload(c,text='1 Introduction\nAcademic attention research uses verified evidence and sources.',name='1706.03762v7.pdf',table=False):
    r=c.post('/api/papers',files={'file':(name,pdf(text,table),'application/pdf')});assert r.status_code==201,r.text;return r.json()

def wait(c,i):
    for _ in range(200):
        r=c.get('/api/jobs/'+i).json()
        if r['status'] not in ('running','queued'):return r
        time.sleep(.01)
    pytest.fail('Task did not finish')

def test_tables_csv_positions_and_crop(client):
    p=upload(client,table=True);pid=p['paper_id'];a=client.get(f'/api/papers/{pid}/analysis/1').json();t=a['tables'][0]
    assert t['rows']==[['Model','BLEU'],['Base','27.3'],['Big','28.4']]
    assert t['source']['paper_id']==pid and not t['verified']
    assert 'Base,27.3' in client.get(f'/api/papers/{pid}/tables/1/'+t['id']+'.csv').text
    r=client.get(f'/api/papers/{pid}/crop/1',params=dict(zip(('x0','y0','x1','y1'),t['bbox'])));assert r.content.startswith(b'\x89PNG')
    assert client.get(f'/api/papers/{pid}/crop/1?x0=200&y0=20&x1=10&y1=50').status_code==422
    assert client.get(f'/api/papers/{pid}/positions/1?q=verified').json()['boxes']
    assert client.get(f'/api/papers/{pid}/analysis/2').status_code==404

def test_versions_archives_and_restore(client):
    a=upload(client,'1 Introduction\nOld attention experiment reports a research result.');pid=a['paper_id']
    b=client.post('/api/papers',files={'file':('1706.03762v1.pdf',pdf('1 Introduction\nNew attention experiment reports revised measurements.'),'application/pdf')},data={'conflict_action':'replace','target_paper_id':pid,'target_sha256':a['sha256']}).json()
    r=client.post('/api/library/version-diff',json={'older':pid,'newer':b['paper_id']});assert r.status_code==200,r.text
    assert r.json()['changes'][0]['before'][0]['page']==1
    assert client.get('/api/library/archives').json()['items'][0]['paper_id']==pid
    assert client.post(f'/api/papers/{pid}/restore').status_code==200
    assert client.get('/api/papers').json()['total']==2
    other=upload(client,'Botanical climate research and soil experiments.',name='2401.12345.pdf')
    assert client.post('/api/library/version-diff',json={'older':pid,'newer':other['paper_id']}).status_code==422

def test_metadata_and_rebuild(client):
    pid=upload(client)['paper_id']
    r=client.patch('/api/papers/'+pid,json={'title':'Corrected title','authors':['A','B'],'abstract':'Corrected abstract'});assert r.json()['authors']==['A','B']
    job=client.post(f'/api/papers/{pid}/rebuild').json();r=wait(client,job['id']);assert r['status']=='done',r
    assert r['completed']==[1] and client.get('/api/papers/'+pid).json()['title']=='Corrected title'

def test_translation_cache_export_and_failure_resume(client,monkeypatch):
    pid=upload(client)['paper_id'];calls=[]
    def translate(*a,**k):calls.append(1);return '经过核对的学术原文译文。'
    monkeypatch.setattr(document_ops,'complete_messages',translate)
    for _ in range(2):
        job=client.post(f'/api/papers/{pid}/translate-document',json={'target':'zh'}).json();r=wait(client,job['id']);assert r['status']=='done',r
    assert len(calls)==1 and client.get(f'/api/papers/{pid}/translations/zh').json()['translation']
    assert '译文' in client.get(f'/api/papers/{pid}/translations/zh/export').text
    entered=threading.Event();release=threading.Event()
    def fail(*a,**k):entered.set();release.wait(3);raise RuntimeError('temporary failure')
    monkeypatch.setattr(document_ops,'complete_messages',fail)
    job=client.post(f'/api/papers/{pid}/translate-document',json={'target':'en'}).json();assert entered.wait(2)
    assert client.delete('/api/papers/'+pid).status_code==409
    assert client.post(f'/api/papers/{pid}/ocr').status_code==409
    release.set();assert wait(client,job['id'])['status']=='failed'
    monkeypatch.setattr(document_ops,'complete_messages',translate)
    assert client.post('/api/jobs/'+job['id']+'/resume').status_code==202
    assert wait(client,job['id'])['status']=='done'

def test_batch_conflicts_and_progress(client):
    upload(client)
    r=client.post('/api/library/batch-upload',files=[('files',('1706.03762v1.pdf',pdf('An old attention paper contains enough text for research.'),'application/pdf')),('files',('2401.11111.pdf',pdf('A distinct calibrated scientific experiment contains measurements.'),'application/pdf'))]);assert r.status_code==202,r.text
    job=wait(client,r.json()['id']);assert job['status']=='done',job
    assert [f['status'] for f in job['result']['files']]==[409,201]
    assert client.get('/api/papers').json()['total']==2

def test_function_call_dispatch_and_foreign_paper_rejection(client,monkeypatch):
    pid=upload(client)['paper_id'];calls=[]
    def turn(messages,tools,settings):
        calls.append(messages.copy())
        return {'tool_calls':[{'id':'call1','type':'function','function':{'name':'inspect_page','arguments':json.dumps({'paper_id':pid,'page':1})}}]} if len(calls)==1 else {'content':'Enough evidence.'}
    monkeypatch.setattr(agent_tools,'turn',turn);monkeypatch.setattr(research,'generate_grounded_answer',lambda *a,**k:'Research uses verified evidence. [E1]')
    r=client.post('/api/research/run',json={'question':'Inspect the first page','paper_ids':[pid]});assert r.status_code==200,r.text
    d=r.json();assert d['steps'][0]['status']=='done' and d['answer']['citations'][0]['source']['paper_id']==pid
    assert any(m['role']=='tool' for m in calls[-1])
    monkeypatch.setattr(agent_tools,'turn',lambda *a:{'tool_calls':[{'id':'bad','type':'function','function':{'name':'inspect_page','arguments':json.dumps({'paper_id':str(uuid.uuid4()),'page':1})}}]})
    d=client.post('/api/research/run',json={'question':'Inspect other','paper_ids':[pid],'max_steps':1}).json()
    assert d['steps'][0]['status']=='failed' and d['answer']['insufficient']
    assert len(client.get('/api/research/runs').json()['items'])==2

def test_tracking_feedback_and_recommendation_exclusion(client,monkeypatch):
    a=upload(client,'Abstract\nAttention learning improves neural model representations.')
    b=upload(client,'Abstract\nAttention learning compares neural model representations.',name='2401.22222.pdf')
    assert client.get('/api/library/recommendations/'+a['paper_id']).json()['items']
    assert client.post('/api/library/feedback',json={'paper_id':b['paper_id'],'vote':'dislike'}).status_code==200
    assert not client.get('/api/library/recommendations/'+a['paper_id']).json()['items']
    entry=client.post('/api/library/tracking',json={'query':'neural attention','hours':6}).json()
    monkeypatch.setattr(discovery,'fetch',lambda *a:b'<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://arxiv.org/abs/2401.12345v2</id><title>Attention Study</title><summary>Code https://github.com/example/research</summary><published>2026-01-01</published></entry></feed>')
    r=client.post('/api/library/tracking/'+entry['id']+'/refresh').json();assert r['items'][0]['items'][0]['code_links']==['https://github.com/example/research']
    assert client.get('/api/library/tracking').json()['subscriptions'][0]['last_checked']
    assert client.delete('/api/library/tracking/'+entry['id']).status_code==204

def test_diagram_and_future_work_sources(client):
    p=upload(client,'1 Introduction\nAttention models support reliable research and measurements.\nFuture work will test longer sequences and more languages.')
    r=client.post('/api/library/review',json={'paper_ids':[p['paper_id']],'topic':'attention','generate':False}).json()
    assert r['timeline'][0]['future_work'][0]['source']['paper_id']==p['paper_id'] and r['draft'] is None
    assert 'graph' not in r and 'central_papers' not in r
    d=client.post('/api/library/diagram',json={'title':'Test','nodes':['Input','Evaluate'],'edges':[[0,1]]}).json();assert 'N0 --> N1' in d['mermaid']
    assert client.post('/api/library/diagram',json={'title':'Test','nodes':['Input','Evaluate'],'edges':[[0,4]]}).status_code==422

@pytest.mark.parametrize('kind',['radar','radar3d','scatter','scatter3d','table'])
def test_chart_extensions_preserve_values(client,kind):
    r=client.post('/api/library/chart',files={'file':('data.csv','x,y,z\n1,0.5,2\n2,0.8,3\n3,0.9,4\n','text/csv')},data={'x':'x','y':'y','z':'z','kind':kind});assert r.status_code==200,r.text
    d=r.json();assert d['stats']['mean']==pytest.approx((.5+.8+.9)/3) and d['table']['rows'][0][1]==.5
    compile(d['script'],'plot.py','exec')

def test_batch_resolve_both_cancel_and_discard(client):
    upload(client)
    r=client.post('/api/library/batch-upload',files=[('files',('1706.03762v1.pdf',pdf('An old attention paper contains enough text for research.'),'application/pdf'))])
    j=wait(client,r.json()['id']);assert j['result']['files'][0]['status']==409
    r=client.post(f"/api/jobs/{j['id']}/files/0/resolve",json={'action':'keep_both'});assert r.status_code==200,r.text
    assert r.json()['status']==201 and client.get('/api/papers').json()['total']==2
    assert not (jobs.directory()/(j['id']+'-0.pdf')).exists()
    assert client.delete('/api/jobs/'+j['id']).status_code==204
    assert client.get('/api/jobs/'+j['id']).status_code==404
    r=client.post('/api/library/batch-upload',files=[('files',('1706.03762v2.pdf',pdf('Another old attention paper with changed research measurements.'),'application/pdf'))])
    j=wait(client,r.json()['id']);assert j['result']['files'][0]['status']==409
    assert client.post(f"/api/jobs/{j['id']}/files/0/resolve",json={'action':'cancel'}).json()['status']==204
    assert not (jobs.directory()/(j['id']+'-0.pdf')).exists()

def test_failed_tracking_obeys_interval(client,monkeypatch):
    entry=client.post('/api/library/tracking',json={'query':'neural attention','hours':6}).json();calls=[]
    def fail(*args):calls.append(1);raise RuntimeError('unavailable')
    monkeypatch.setattr(discovery,'fetch',fail)
    tracking.refresh();tracking.refresh()
    assert len(calls)==1
    assert client.get('/api/library/tracking').json()['subscriptions'][0]['last_attempt']

def test_tool_result_truncation_keeps_valid_json():
    data=json.loads(agent_tools._bounded_result({'large':'a'*40000}))
    assert data['truncated'] and len(data['preview'])<=24000

def test_official_table_geometry_when_samples_available(client):
    import os
    from pathlib import Path
    base=os.getenv('TRACESCHOLAR_SAMPLE_DIR')
    if not base:pytest.skip('Set TRACESCHOLAR_SAMPLE_DIR for official native-table regression')
    path=Path(base)/'1706.03762v7.pdf'
    with path.open('rb') as stream:r=client.post('/api/papers',files={'file':(path.name,stream,'application/pdf')})
    pid=r.json()['paper_id'];t=client.get(f'/api/papers/{pid}/analysis/8').json()['tables'][0]
    rows={row[0]:row for row in t['rows'][1:]}
    assert rows['Transformer (base model)'][1:3]==['27.3','38.1']
    assert rows['Transformer (big)'][1:3]==['28.4','41.8']
    assert rows['Transformer (base model)'][3:] == ['3.3 · 10^(18)',None]
    assert t['merged_cells'][0]['columns']==[3,4]
    refs=client.get(f'/api/papers/{pid}/references').json()['items']
    assert len(refs)==40 and 'Attention Visualizations' not in refs[-1]['text']
    cases=json.loads((Path(__file__).parent/'evaluation/fine_grained_cases.json').read_text())
    for case in cases:
        data=client.post('/api/research/retrieve',json={'paper_ids':[pid],'question':case['question'],'limit':6}).json()
        assert any(h['source']['page_start'] in case['pages'] for h in data['items']),case['id']

def test_claim_review_scope_and_code_source(client,monkeypatch):
    p=upload(client,'1 Introduction\nAttention research reports measurements with reliable evidence.\nFuture work will test long sequences.\nCode: https://github.com/example/research')
    pid=p['paper_id']
    r=client.post('/api/library/claim-review',json={'paper_ids':[pid],'claim':'attention long sequences','generate':False});assert r.status_code==200,r.text
    assert r.json()['evidence'] and '不能证明' in r.json()['scope']
    monkeypatch.setattr(research,'generate_grounded_answer',lambda *a,**k:'需进一步核对。 [E1]')
    d=client.post('/api/library/claim-review',json={'paper_ids':[pid],'claim':'attention long sequences','generate':True}).json()
    assert d['assessment']['citations'][0]['source']['paper_id']==pid
    links=client.get('/api/library/code-links/'+pid).json()['items']
    assert links[0]['url']=='https://github.com/example/research' and links[0]['source']['page_start']==1
    assert not links[0]['verified']

def test_translation_invalidated_when_original_changes(client,monkeypatch):
    pid=upload(client)['paper_id'];monkeypatch.setattr(document_ops,'complete_messages',lambda *a,**k:'译文')
    j=client.post(f'/api/papers/{pid}/translate-document',json={'target':'zh'}).json();assert wait(client,j['id'])['status']=='done'
    path=papers._papers_dir()/pid/'pages/000001.json';record=papers._read_metadata(path);record['text']+=' Updated source.';jobs.atomic(path,record)
    assert client.get(f'/api/papers/{pid}/translations/zh').json()['translation'] is None
    assert client.get(f'/api/papers/{pid}/translations/zh/export').status_code==404

def test_agent_comparison_needs_each_selected_paper(client,monkeypatch):
    a=upload(client);b=upload(client,'Distinct study of climate measurements and calibrated sensors.',name='2401.22222.pdf')
    monkeypatch.setattr(agent_tools,'turn',lambda *args:{'tool_calls':[{'id':'one','type':'function','function':{'name':'inspect_page','arguments':json.dumps({'paper_id':a['paper_id'],'page':1})}}]})
    def forbidden(*a,**k):pytest.fail('Must not generate before all selected sources exist')
    monkeypatch.setattr(research,'generate_grounded_answer',forbidden)
    d=client.post('/api/research/run',json={'paper_ids':[a['paper_id'],b['paper_id']],'question':'比较这两篇研究的结果','max_steps':1}).json()
    assert d['answer']['insufficient'] and d['answer']['answer'] is None


def upload_pages(c, count, label):
    doc=pymupdf.open()
    for number in range(1,count+1):
        page=doc.new_page();page.insert_text((40,50),f'{label} page {number}. Verified academic research evidence and evaluation results.',fontsize=11)
    data=doc.tobytes();doc.close()
    r=c.post('/api/papers',files={'file':(label+'.pdf',data,'application/pdf')},data={'conflict_action':'keep_both'})
    assert r.status_code==201,r.text
    return r.json()['paper_id']


def test_translation_ranges_explain_total_and_validate_before_start(client,monkeypatch):
    a=upload_pages(client,2,'Alpha');b=upload_pages(client,3,'Beta')
    monkeypatch.setattr(document_ops,'complete_messages',lambda *a,**k:pytest.fail('Invalid range must not call a model'))
    r=client.post(f'/api/papers/{a}/translate-document',json={'start':1,'end':20})
    assert r.status_code==422 and '共 2 页' in r.json()['detail'] and '1–2' in r.json()['detail']
    for payload in [dict(mode='range',start=1,end=3),dict(mode='range',start=2,end=1),dict(mode='range',start=1)]:
        r=client.post('/api/library/translate-batch',json={'paper_ids':[b,a],**payload})
        assert r.status_code==422 and '共 ' in r.json()['detail'],r.text
    assert client.get('/api/jobs').json()['items']==[]
    assert client.post('/api/library/translate-batch',json={'paper_ids':[a,a]}).status_code==422
    assert client.post('/api/library/translate-batch',json={'paper_ids':[]}).status_code==422


def test_batch_translation_each_paper_uses_own_page_count_and_cache(client,monkeypatch):
    a=upload_pages(client,2,'Alpha');b=upload_pages(client,3,'Beta');calls=[]
    def translated(messages,**kwargs):calls.append(messages[-1]['content']);return '学术译文。'
    monkeypatch.setattr(document_ops,'complete_messages',translated)
    for _ in range(2):
        r=client.post('/api/library/translate-batch',json={'paper_ids':[a,b],'target':'zh','mode':'all'})
        assert r.status_code==202,r.text
        job=wait(client,r.json()['id']);assert job['status']=='done',job
        assert job['total']==job['progress']==5 and len(set(job['completed']))==5
        assert [(p['start'],p['end']) for p in job['result']['papers']]==[(1,2),(1,3)]
    assert len(calls)==5
    assert client.get(f'/api/papers/{a}/translations/zh?page=2').json()['translation']=='学术译文。'
    assert client.get(f'/api/papers/{b}/translations/zh?page=3').json()['translation']=='学术译文。'
    assert '## 第 3 页' in client.get(f'/api/papers/{b}/translations/zh/export').text


def test_batch_translation_failure_isolated_and_resume_skips_saved_pages(client,monkeypatch):
    a=upload_pages(client,2,'Alpha');b=upload_pages(client,3,'Beta');calls=[]
    def partial(messages,**kwargs):
        source=messages[-1]['content'];calls.append(source)
        if 'Alpha page 2' in source:raise RuntimeError('Temporary failure')
        return '已保存译文。'
    monkeypatch.setattr(document_ops,'complete_messages',partial)
    r=client.post('/api/library/translate-batch',json={'paper_ids':[a,b]});job=wait(client,r.json()['id'])
    assert job['status']=='failed' and job['progress']==4
    assert [p['status'] for p in job['paper_results']]==['failed','done']
    assert job['paper_results'][0]['failed_page']==2
    assert client.get(f'/api/papers/{b}/translations/zh?page=3').json()['translation']
    calls.clear()
    def recovered(messages,**kwargs):calls.append(messages[-1]['content']);return '恢复后译文。'
    monkeypatch.setattr(document_ops,'complete_messages',recovered)
    assert client.post('/api/jobs/'+job['id']+'/resume').status_code==202
    job=wait(client,job['id']);assert job['status']=='done' and job['progress']==5,job
    assert len(calls)==1 and 'Alpha page 2' in calls[0]
    assert all(p['status']=='done' for p in job['result']['papers'])


def test_batch_translation_range_and_all_selected_papers_locked(client,monkeypatch):
    a=upload_pages(client,2,'Alpha');b=upload_pages(client,3,'Beta')
    entered=threading.Event();release=threading.Event()
    def translated(*args,**kwargs):entered.set();release.wait(3);return '指定页译文。'
    monkeypatch.setattr(document_ops,'complete_messages',translated)
    r=client.post('/api/library/translate-batch',json={'paper_ids':[a,b],'mode':'range','start':2,'end':2,'target':'en'})
    assert r.status_code==202,r.text
    try:
        assert entered.wait(2)
        assert client.delete('/api/papers/'+b).status_code==409
        assert client.post(f'/api/papers/{b}/translate-document',json={'target':'en'}).status_code==409
        assert client.post(f'/api/papers/{b}/ocr').status_code==409
    finally:release.set()
    job=wait(client,r.json()['id']);assert job['status']=='done' and job['progress']==2,job
    for pid in [a,b]:
        assert not client.get(f'/api/papers/{pid}/translations/en?page=1').json()['translation']
        assert client.get(f'/api/papers/{pid}/translations/en?page=2').json()['translation']


def test_reference_context_exposes_offline_lookup_hints_and_preserves_original_sources(client):
    pid=upload(client,'1 Introduction\nA verified scientific claim is discussed in [1].\nReferences\n[1] A. Author. A controlled reference example.\nIEEE, doi:10.1109/TEST.123. 2020.')['paper_id']
    r=client.get('/api/library/reference-context/'+pid)
    assert r.status_code==200,r.text
    item=r.json()['items'][0]
    assert 'IEEE' in item['text'] and item['page']==1
    assert item['contexts'][0]['page']==1
    assert item['lookup']['title']=='A controlled reference example'
    assert any('IEEE Xplore' in place for place in item['lookup']['suggested_places'])
    assert item['source']['paper_id']==pid


def test_citation_overlay_and_explicit_repository_extraction(client):
    text = (
        'Introduction. Earlier methods are described in [1].\n'
        'References\n'
        '[1] A. Author. Retrieval for Research. Journal of Systems, 2024.\n'
        'Code: https://github.com/example/research-retrieval.git'
    )
    paper = upload(client, text=text)
    pid = paper['paper_id']
    refs = client.get(f'/api/papers/{pid}/references')
    assert refs.status_code == 200
    assert refs.json()['items'][0]['lookup']['notice']
    boxes = client.get(f'/api/papers/{pid}/citation-boxes/1')
    assert boxes.status_code == 200
    assert any(item['label'] == '1' for item in boxes.json()['items'])
    repositories = client.get(f'/api/papers/{pid}/repositories').json()['items']
    assert repositories == [{'url': 'https://github.com/example/research-retrieval', 'page': 1}]


def test_repository_extraction_does_not_misread_a_host_in_another_url(client):
    paper = upload(client, text='See https://example.org/github.com/wrong/repo for an unrelated page.')
    result = client.get(f"/api/papers/{paper['paper_id']}/repositories").json()
    assert result['items'] == []


def test_quick_overview_requires_a_verifiable_verbatim_excerpt(client, monkeypatch):
    from app import workflow_features
    paper = upload(client, text='Introduction. This paper studies reliable evidence retrieval for scientific research.')
    monkeypatch.setattr(workflow_features, 'complete_messages', lambda *a, **k: json.dumps({
        'items': [{'topic': '研究问题', 'explanation': '研究科学文献检索。', 'page': 1,
                   'quote': 'This paper studies reliable evidence retrieval for scientific research.'}]
    }))
    response = client.post(f"/api/papers/{paper['paper_id']}/quick-overview", json={})
    assert response.status_code == 200, response.text
    assert response.json()['items'][0]['source']['page'] == 1
    monkeypatch.setattr(workflow_features, 'complete_messages', lambda *a, **k: json.dumps({
        'items': [{'topic': '研究问题', 'explanation': 'unsupported', 'page': 1,
                   'quote': 'A sentence that does not occur in the paper.'}]
    }))
    response = client.post(f"/api/papers/{paper['paper_id']}/quick-overview", json={})
    assert response.status_code == 502


def test_quick_overview_adds_innovation_and_improvement_modules_and_merges_methods(client, monkeypatch):
    from app import workflow_features
    source = (
        'The Local Gaussian-Guided module aggregates local context around salient points.\n'
        'The Confidence-Aware Alignment module combines local and global similarity.\n'
        'Our method improves sign language translation results.\n'
        'However, performance remains weak on low-resource signs because of limited training data.'
    )
    paper = upload(client, text=source, name='sign-language-translation.pdf')
    captured = {}

    def fake_complete(messages, **kwargs):
        captured['prompt'] = messages[0]['content']
        return json.dumps({'items': [
            {'topic': '核心方法', 'explanation': 'LGG 聚合局部上下文。', 'page': 1,
             'quote': 'The Local Gaussian-Guided module aggregates local context around salient points.'},
            {'topic': '核心方法', 'explanation': 'CAA 结合局部和全局相似度。', 'page': 1,
             'quote': 'The Confidence-Aware Alignment module combines local and global similarity.'},
            {'topic': '本文创新点', 'explanation': '方法改善了手语翻译结果。', 'page': 1,
             'quote': 'Our method improves sign language translation results.'},
            {'topic': '本文有待改进的缺陷', 'explanation': '低资源手语表现较弱，原因是训练数据有限。', 'page': 1,
             'quote': 'However, performance remains weak on low-resource signs because of limited training data.'},
        ]})

    monkeypatch.setattr(workflow_features, 'complete_messages', fake_complete)
    response = client.post(f"/api/papers/{paper['paper_id']}/quick-overview", json={})

    assert response.status_code == 200, response.text
    items = response.json()['items']
    assert [item['topic'] for item in items] == ['核心方法', '本文创新点', '本文有待改进的缺陷']
    assert items[0]['explanation'].startswith('1、LGG')
    assert '2、CAA' in items[0]['explanation']
    assert len(items[0]['sources']) == 2
    assert '本文创新点' in captured['prompt'] and '本文有待改进的缺陷' in captured['prompt']
    assert 'weaknesses' in captured['prompt'] and 'future-work suggestion is not itself a defect' in captured['prompt']


def test_literature_review_returns_five_step_sops_relationships_and_collection_scope(client, monkeypatch):
    from app import research_extensions
    first = upload(client, text='Introduction. Method A addresses problem X. Figure 1 shows evidence. Discussion notes a data limitation.', name='a.pdf')
    second = upload(client, text='Introduction. Method B extends Method A. Figure 2 validates the mechanism. Future work notes a bias.', name='b.pdf')
    folder = client.post('/api/library/collections', json={'name': '综述材料'}).json()
    for paper in (first, second):
        assert client.patch(f"/api/papers/{paper['paper_id']}/organization", json={'notes': '', 'collection_ids': [folder['id']]}).status_code == 200

    calls = []
    def fake_complete(messages, **kwargs):
        calls.append((messages, kwargs))
        system = messages[0]['content']
        if '跨论文研究脉络整理助手' in system:
            return json.dumps({
                'relationships': [{'from_paper_id': first['paper_id'], 'to_paper_id': second['paper_id'],
                                   'relation': '方法扩展', 'summary': 'B 延伸 A。',
                                   'evidence': [{'paper_id': first['paper_id'], 'step_key': 'methods'},
                                                {'paper_id': second['paper_id'], 'step_key': 'methods'}],
                                   'branches': [{'path': '方法 B', 'condition': '数据可用', 'limitation': '存在偏倚'}]}],
                'synthesis': '两篇论文形成从方法 A 到方法 B 的递进关系。',
            })
        user = messages[-1]['content']
        if 'Method A addresses problem X.' in user:
            steps = {
                'framework': {'explanation': '问题 X 与研究设计。', 'page': 1, 'quote': 'Method A addresses problem X.'},
                'evidence_chain': {'explanation': '图 1 展示证据。', 'page': 1, 'quote': 'Figure 1 shows evidence.'},
                'methods': {'explanation': '采用方法 A。', 'page': 1, 'quote': 'Method A addresses problem X.'},
                'discussion': {'explanation': '讨论数据限制。', 'page': 1, 'quote': 'Discussion notes a data limitation.'},
                'defects': {'explanation': '数据存在限制。', 'page': 1, 'quote': 'Discussion notes a data limitation.'},
            }
        else:
            steps = {
                'framework': {'explanation': '方法 B 扩展方法 A。', 'page': 1, 'quote': 'Method B extends Method A.'},
                'evidence_chain': {'explanation': '图 2 验证机制。', 'page': 1, 'quote': 'Figure 2 validates the mechanism.'},
                'methods': {'explanation': '采用方法 B。', 'page': 1, 'quote': 'Method B extends Method A.'},
                'discussion': {'explanation': '作者提到偏倚。', 'page': 1, 'quote': 'Future work notes a bias.'},
                'defects': {'explanation': '存在偏倚风险。', 'page': 1, 'quote': 'Future work notes a bias.'},
            }
        return json.dumps({'steps': steps})

    monkeypatch.setattr(research_extensions, 'complete_messages', fake_complete)
    response = client.post('/api/library/literature-review', json={'collection_id': folder['id'], 'topic': '方法演进'})

    assert response.status_code == 200, response.text
    payload = response.json()
    assert len(calls) == 3
    assert all(call[1]['max_tokens'] == research_extensions.LITERATURE_REVIEW_PAPER_MAX_TOKENS for call in calls[:2])
    assert all(not ('Method A addresses problem X.' in call[0][-1]['content'] and
                    'Method B extends Method A.' in call[0][-1]['content']) for call in calls[:2])
    assert calls[2][1]['max_tokens'] == research_extensions.LITERATURE_REVIEW_SYNTHESIS_MAX_TOKENS
    assert len(payload['papers']) == 2
    assert set(payload['papers'][0]['steps']) == {'framework', 'evidence_chain', 'methods', 'discussion', 'defects'}
    assert payload['papers'][0]['steps']['evidence_chain']['source']['page'] == 1
    assert payload['relationships'][0]['from_paper_id'] == first['paper_id']
    assert '递进关系' in payload['synthesis']


def test_literature_review_rejects_more_than_ten_papers(client):
    ids = [upload(client, text=f'Paper {index} has research evidence. ', name=f'{index}.pdf')['paper_id'] for index in range(11)]
    response = client.post('/api/library/literature-review', json={'paper_ids': ids, 'topic': 'test'})
    assert response.status_code == 422


def test_literature_review_separates_real_citation_relations(client):
    from app import research_extensions
    base = upload(client, text='Introduction. A base method is described.', name='base.pdf')
    citing = upload(client, text='References\n[1] Alice. Base Method. 2024.', name='citing.pdf')
    assert client.patch(f"/api/papers/{base['paper_id']}", json={'title': 'Base Method'}).status_code == 200
    assert client.patch(f"/api/papers/{citing['paper_id']}", json={'title': 'Optimization Method'}).status_code == 200
    base_meta = research_extensions.papers._load_paper(uuid.UUID(base['paper_id']))
    citing_meta = research_extensions.papers._load_paper(uuid.UUID(citing['paper_id']))
    relations = research_extensions._match_selected_citations([base_meta, citing_meta])
    assert len(relations) == 1
    assert relations[0]['from_paper_id'] == citing['paper_id']
    assert relations[0]['to_paper_id'] == base['paper_id']
    assert relations[0]['match_basis'] == '题名'
    assert not research_extensions._reference_title_matches('Base Method', 'Alice. Base Method Extended. 2024.')


def test_literature_review_single_paper_skips_cross_paper_synthesis(client, monkeypatch):
    from app import research_extensions
    paper = upload(client, text='Introduction. Method C addresses problem Y. Figure 3 shows a result. Discussion notes a limitation.', name='c.pdf')
    calls = []
    def fake_complete(messages, **kwargs):
        calls.append(kwargs)
        return json.dumps({'steps': {
            'framework': {'explanation': '研究问题 Y。', 'page': 1, 'quote': 'Method C addresses problem Y.'},
            'evidence_chain': {'explanation': '图 3 展示结果。', 'page': 1, 'quote': 'Figure 3 shows a result.'},
            'methods': {'explanation': '使用方法 C。', 'page': 1, 'quote': 'Method C addresses problem Y.'},
            'discussion': {'explanation': '讨论研究限制。', 'page': 1, 'quote': 'Discussion notes a limitation.'},
            'defects': {'explanation': '论文指出局限。', 'page': 1, 'quote': 'Discussion notes a limitation.'},
        }})
    monkeypatch.setattr(research_extensions, 'complete_messages', fake_complete)
    response = client.post('/api/library/literature-review', json={'paper_ids': [paper['paper_id']], 'topic': 'test'})
    assert response.status_code == 200, response.text
    payload = response.json()
    assert len(calls) == 1
    assert payload['relationships'] == []
    assert '至少选择两篇' in payload['synthesis']
    assert len(payload['papers'][0]['steps']) == 5


def test_research_discovery_falls_back_to_user_terms_when_model_json_is_invalid(client, monkeypatch):
    from app import discovery
    monkeypatch.setattr(discovery, 'complete_messages', lambda *a, **k: 'not json')
    monkeypatch.setattr(discovery, '_query_arxiv', lambda params: [])
    monkeypatch.setattr(discovery, '_crossref_search', lambda terms: [])
    response = client.post('/api/library/research-search', json={'instruction': 'retrieval augmented generation'})
    assert response.status_code == 200
    assert response.json()['search_terms'] == 'retrieval augmented generation'


def test_research_discovery_fetches_a_bounded_pool_for_five_item_batches(client, monkeypatch):
    from app import discovery
    calls = []
    monkeypatch.setattr(discovery, 'complete_messages', lambda *a, **k: 'not json')
    monkeypatch.setattr(discovery, '_query_arxiv', lambda params: calls.append(params) or [])
    monkeypatch.setattr(discovery, '_crossref_search', lambda terms: [])
    response = client.post('/api/library/research-search', json={'instruction': 'retrieval augmented generation'})
    assert response.status_code == 200
    assert calls and calls[0]['max_results'] == 20


def test_discovery_summary_translation_is_ephemeral_and_grounded(client, monkeypatch):
    from app import discovery
    captured = {}
    def translate(messages, **kwargs):
        captured['messages'] = messages
        return '这是摘要译文。'
    monkeypatch.setattr(discovery, 'complete_messages', translate)
    response = client.post('/api/library/translate-summary', json={
        'summary': 'We study reliable evidence retrieval.',
        'target': 'zh',
    })
    assert response.status_code == 200
    assert response.json() == {
        'original': 'We study reliable evidence retrieval.',
        'translation': '这是摘要译文。',
        'target': 'zh',
    }
    assert '<abstract>\nWe study reliable evidence retrieval.\n</abstract>' in captured['messages'][1]['content']


def test_discovery_summary_translation_removes_model_wrapper(client, monkeypatch):
    from app import discovery
    monkeypatch.setattr(discovery, 'complete_messages', lambda *a, **k: '<abstract>\n摘要译文\n</abstract>')
    response = client.post('/api/library/translate-summary', json={
        'summary': 'A short abstract.',
        'target': 'zh',
    })
    assert response.status_code == 200
    assert response.json()['translation'] == '摘要译文'


def test_discovery_marks_ccf_a_publication_clue_from_journal_reference():
    from app.discovery import top_venue_badge
    assert top_venue_badge("Proceedings of the 2023 Conference on Computer Vision and Pattern Recognition") == {
        'label': 'CCF-A 顶会线索', 'kind': 'conference'
    }
    assert top_venue_badge('Journal of Machine Learning Research, 2024') == {
        'label': 'CCF-A 顶刊线索', 'kind': 'journal'
    }
    assert top_venue_badge("ACM International Conference on Information and Knowledge Management (CIKM '23)") is None


def test_reference_discovery_shows_crossref_publication_when_no_arxiv_match(client, monkeypatch):
    monkeypatch.setattr(discovery, '_query_arxiv', lambda params: [])
    monkeypatch.setattr(discovery, '_crossref_search', lambda query: [{
        'title': 'A Reliable Method for Scientific Retrieval',
        'authors': ['Ada Author'], 'year': 2024, 'venue': 'Journal of Research',
        'publisher': 'Example Press', 'doi': '10.1234/example', 'url': 'https://doi.org/10.1234/example',
        'score': 42,
    }])
    response = client.post('/api/library/reference-discovery', json={
        'reference': 'Ada Author. A Reliable Method for Scientific Retrieval. Journal of Research. 2024.'
    })
    assert response.status_code == 200
    data = response.json()
    assert data['status'] == 'crossref_found'
    assert data['item']['venue'] == 'Journal of Research'
    assert '没有确认到 arXiv' in data['notice']
