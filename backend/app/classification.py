"""Offline keyword-first classification into many-to-many logical collections."""
import re
import unicodedata
import uuid
from datetime import datetime, timezone
from fastapi import APIRouter
from pydantic import BaseModel
from app import papers, jobs

router = APIRouter(prefix='/api/library', tags=['classification'])
TOPICS = {
 '自然语言处理':['natural language processing','machine translation','language model','text classification','nlp','自然语言处理','机器翻译','语言模型'],
 '计算机视觉':['computer vision','image classification','object detection','image segmentation','计算机视觉','图像分类','目标检测','图像分割'],
 '多模态学习':['multimodal','multi-modal','vision-language','image-text','多模态','图文对齐'],
 '注意力与Transformer':['transformer','self-attention','attention mechanism','注意力机制','自注意力'],
 '图学习':['graph neural network','graph learning','graph convolution','图神经网络','图学习'],
 '强化学习':['reinforcement learning','policy gradient','强化学习','策略梯度'],
 '自监督与表征学习':['self-supervised','contrastive learning','representation learning','自监督','对比学习','表征学习'],
 '生成模型':['diffusion model','generative adversarial','generative model','扩散模型','生成对抗','生成模型'],
 '检索与推荐':['information retrieval','retrieval-augmented','retrieval augmented','recommender','推荐系统','信息检索','检索增强'],
 '优化与训练':['optimization','optimizer','stochastic gradient','gradient descent','优化算法','优化器','梯度下降'],
 '遥感与地理信息':['remote sensing','hyperspectral','遥感','高光谱','地理信息'],
 '医学与生物信息':['medical imaging','bioinformatics','protein folding','医学影像','生物信息','蛋白质'],
 '时间序列与预测':['time series','weather forecasting','时间序列','气象预测','天气预报'],
 '网络与信息安全':['cybersecurity','intrusion detection','cryptography','网络安全','入侵检测','密码学'],
 '机器学习':['machine learning','deep learning','neural network','机器学习','深度学习','神经网络'],
}

def normalize(text):
    return unicodedata.normalize('NFKC', text or '').casefold()

def contains(text, term):
    term = normalize(term)
    if re.search(r'[\u3400-\u9fff]', term):
        return term in text
    return bool(re.search(r'(?<![a-z0-9])' + re.escape(term) + r'(?:s)?(?![a-z0-9])', text))

def keywords_from_pages(pages):
    text = '\n'.join(p.get('text', '') for p in pages[:3])[:24000]
    lines = text.splitlines()
    values = []
    for i, line in enumerate(lines):
        if re.match(r'^\s*(?:references|参考文献)\s*$', line, re.I): break
        match = re.match(r'^\s*(?:keywords?|key\s+words|index\s+terms|关\s*键\s*词)(?![A-Za-z])\s*[:：.—–-]?\s*(.*)$', line, re.I)
        if not match: continue
        parts = [match[1]] if match[1].strip() else []
        for following in lines[i+1:i+5]:
            following = following.strip()
            if not following or re.match(r'^(?:\d+[.\s]|[IVX]+[.\s]|abstract\b|introduction\b|references\b|摘要|引言|中图分类|收稿|DOI\s*[:：])', following, re.I): break
            if parts and re.search(r'[.。]\s*$', parts[-1]): break
            if re.search(r'[.!?。！？]\s*$', following) and len(following.split()) > 12: break
            if len(' '.join(parts + [following])) > 400: break
            parts.append(following)
        block = ' '.join(parts).strip().rstrip('.。')
        for item in re.split(r'[;,；，、•·]', block):
            item = re.sub(r'\s+', ' ', item).strip(' .—–-')
            if 2 <= len(item) <= 80 and len(item.split()) <= 10 and not re.search(r'https?://|@|[=<>]', item):
                if normalize(item) not in {normalize(v) for v in values}: values.append(item)
        if values: break
    return values[:12]

def classify(metadata, pages):
    keywords = keywords_from_pages(pages)
    if keywords:
        source, text = 'keywords', normalize(' ; '.join(keywords))
    else:
        source = 'summary'
        front = '\n'.join(p.get('text', '') for p in pages[:2])
        front = re.split(r'\n\s*(?:references|参考文献)\s*\n', front, flags=re.I)[0]
        text = normalize((metadata.get('title') or '') + '\n' + (metadata.get('abstract') or '') + '\n' + front[:6000])
    matches = [(name, [term for term in terms if contains(text, term)]) for name, terms in TOPICS.items()]
    matches = [(name, terms) for name, terms in matches if terms]
    if len(matches) > 1: matches = [(n,t) for n,t in matches if n != '机器学习']
    matches.sort(key=lambda pair: -len(pair[1]))
    categories = [n for n,t in matches[:3]]
    if not categories and keywords: categories = keywords[:3]
    waiting = not keywords and bool(pages and pages[0].get('needs_ocr'))
    if waiting: categories = []
    if not categories and not waiting: categories = ['待分类']
    return {'enabled':True, 'status':'pending_ocr' if waiting else 'classified' if categories != ['待分类'] else 'unclassified',
            'method':'offline-keyword-first-v1', 'basis':source if categories != ['待分类'] else 'insufficient',
            'keywords':keywords, 'categories':categories, 'matched_terms':[t for _,ts in matches[:3] for t in ts],
            'notice':'优先使用论文显式关键词；缺少关键词时匹配题名、摘要和前部正文，不是模型全文理解。'}

def settings_path(): return papers.DATA_DIR / 'classification-settings.json'
def enabled():
    return (papers._read_metadata(settings_path()) or {}).get('enabled') is True

class Preference(BaseModel):
    enabled: bool

@router.get('/classification-settings')
def get_settings(): return {'enabled':enabled()}

@router.put('/classification-settings')
def set_settings(body: Preference):
    with papers._STORE_LOCK:
        jobs.atomic(settings_path(), {'enabled':body.enabled})
    return {'enabled':body.enabled}

def apply(metadata, pages):
    """Add memberships without replacing manual folders or moving source files."""
    from app import organizer
    result = classify(metadata, pages)
    with papers._STORE_LOCK:
        items = organizer._collections()
        ids = list(metadata.get('collection_ids', []))
        assigned = []
        for name in result['categories']:
            existing = next((c for c in items if normalize(c['name']).strip() == normalize(name).strip()), None)
            if not existing:
                if len(items) >= 100:
                    result['status'] = 'collection_limit'
                    continue
                existing = {'id':str(uuid.uuid4()),'name':name[:80],'created_at':datetime.now(timezone.utc).isoformat()}
                items.append(existing)
            if existing['id'] not in ids: ids.append(existing['id'])
            assigned.append(existing['name'])
        result['suggested_categories'] = list(result['categories'])
        result['categories'] = assigned
        organizer._save(items)
        metadata.update(collection_ids=ids, classification=result)
        jobs.atomic(papers._metadata_path(metadata['paper_id']), metadata)
    return metadata

def safely_apply(metadata, pages):
    try:
        return apply(metadata, pages)
    except OSError:
        metadata['classification'] = {'enabled':True,'status':'failed','categories':[],'keywords':[],
                                     'notice':'论文已入库，分类保存失败；可稍后手动整理。'}
        return metadata
