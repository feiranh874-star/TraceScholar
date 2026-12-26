(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const paperId = location.pathname.split('/').filter(Boolean)[1];
  const params = new URLSearchParams(location.search);
  const state = {paper:null,page:1,request:0,poll:null,fit:false,zoom:100,text:'',translating:false,ocrPage:null,translationVersion:0,translationMode:'page',translationJob:null,translationPoll:null,materialSelection:''};

  const toolIds = {text:'readerToolText',overview:'readerToolOverview',translation:'readerToolTranslation',citations:'readerToolCitations',figures:'readerToolFigures',code:'readerToolCode',terms:'readerToolTerms'};
  function activateReaderTool(name) {
    const active = toolIds[name] ? name : 'text';
    for (const button of document.querySelectorAll('[data-reader-tool]')) {
      const selected = button.dataset.readerTool === active;
      button.setAttribute('aria-selected',String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    for (const [key,id] of Object.entries(toolIds)) {
      const panel = el(id);
      if (panel) panel.hidden = key !== active;
    }
    const figures = el('pageFiguresPanel');
    if (figures) figures.hidden = active !== 'figures';
    return active;
  }
  window.TraceReaderTools = { activate: activateReaderTool };

  function setReaderSplit(value, persist = true) {
    const input = el('readerSplit'), layout = el('readerLayout');
    if (!input || !layout) return;
    const left = Math.max(45,Math.min(78,Math.round(Number(value)||68)));
    input.value = left;
    layout.style.setProperty('--reader-paper-fr',left+'fr');
    layout.style.setProperty('--reader-tools-fr',(100-left)+'fr');
    el('readerSplitLabel').textContent = left+' / '+(100-left);
    if (persist) { try { localStorage.setItem('tracescholar-reader-split',String(left)); } catch {} }
  }

  async function request(url, options) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), url.endsWith('/translate') ? 120000 : 20000);
    try {
      const response = await fetch(url, {cache:'no-store', ...options, signal:controller.signal});
      if (!response.ok) {
        let message = '请求未完成（' + response.status + '），请稍后重试。';
        try { const data = await response.json(); if (typeof data.detail === 'string') message = data.detail; } catch {}
        const error = new Error(message); error.status = response.status; throw error;
      }
      return await response.json();
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('请求超时，请检查网络后重试。');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  function authors(paper) {
    const names = (paper.authors?.length ? paper.authors : String(paper.author || '').split(/[,;，；\n]+/)).filter(Boolean);
    return names.slice(0,5).join(', ') + (names.length > 5 ? ', etc' : '');
  }
  function selectedPageText() {
    const selection = getSelection();
    return selection && selection.rangeCount && el('pageText').contains(selection.anchorNode) && el('pageText').contains(selection.focusNode) ? selection.toString().trim() : '';
  }
  function updateWritingMaterialSelection() {
    const selected = selectedPageText();
    state.materialSelection = selected.slice(0, window.TraceWritingMaterials?.maxQuoteLength || 4000);
    const button = el('collectWritingMaterial');
    if (!button) return;
    button.disabled = !state.materialSelection;
    el('writingMaterialStatus').textContent = selected.length > 4000 ? '已选中内容，保存时会保留前 4000 个字符。' : selected ? '已选中 ' + selected.length + ' 个字符。' : '选中一段原文后，可保存为写作素材。';
  }
  function openWritingMaterialDialog() {
    updateWritingMaterialSelection();
    if (!state.materialSelection) { el('writingMaterialStatus').textContent = '请先在本页文字中选中一段原文。'; return; }
    el('writingMaterialSource').textContent = (state.paper?.title || state.paper?.filename || '当前论文') + ' · 第 ' + state.page + ' 页';
    el('writingMaterialQuote').textContent = state.materialSelection;
    el('writingMaterialNote').value = '';
    el('writingMaterialDialog').showModal();
  }
  function saveWritingMaterial() {
    try {
      const result = window.TraceWritingMaterials.add({paperId,paperTitle:state.paper?.title || state.paper?.filename,page:state.page,quote:state.materialSelection,note:el('writingMaterialNote').value});
      el('writingMaterialDialog').close();
      el('writingMaterialStatus').textContent = result.duplicate ? '这段素材已经收集过，可在写作页素材库中找到。' : '已保存。去写作页的“写作素材”中可插入摘录与引用。';
      el('collectWritingMaterial').disabled = true;
    } catch (error) { el('writingMaterialStatus').textContent = error.message || '素材保存失败。'; }
  }
  function renderHeaderMeta(paper) {
    const container = el('readerHeaderMeta');
    container.replaceChildren();
    const pendingOcr = paper.needs_ocr_pages?.length || 0;
    const ocr = document.createElement('span');
    ocr.className = 'reader-header-chip';
    ocr.textContent = '待 OCR ' + pendingOcr + ' 页';
    container.append(ocr);
    if (paper.classification) {
      const classification = document.createElement('span');
      classification.className = 'reader-header-chip reader-header-classification';
      classification.title = window.TraceClassification.message(paper.classification);
      classification.textContent = '自动分类：' + window.TraceClassification.message(paper.classification);
      container.append(classification);
    }
  }
  async function refreshPaper() {
    const paper = await request('/api/papers/' + paperId); state.paper = paper;
    el('readerTitle').textContent = paper.title || paper.filename;
    document.title = (paper.title || paper.filename) + ' · TraceScholar';
    el('readerSubtitle').textContent = [paper.version_label, paper.page_count + ' 页', authors(paper)].filter(Boolean).join(' · ');
    renderHeaderMeta(paper);
    el('pageNumber').max = paper.page_count; el('pageTotal').textContent = '/ ' + paper.page_count;
    const structure = await request('/api/papers/' + paperId + '/structure'), select = el('sectionSelect'), previous=select.value;
    select.replaceChildren(new Option('选择章节',''));
    for (const section of structure.sections||[]) {
      const heading = [section.number, section.title].filter(Boolean).join(' ');
      select.add(new Option(heading+' · 第 '+section.page_start+' 页',section.page_start));
    }
    select.value=previous;
  }
  function fitImage() {
    const image=el('originalPdfImage'), canvas=el('readerCanvas');
    if (!image.naturalWidth||!image.naturalHeight) return;
    const padding=8, width=Math.max(1,canvas.clientWidth-padding), height=Math.max(1,canvas.clientHeight-padding);
    const base=state.fit?Math.min(width,height*image.naturalWidth/image.naturalHeight):width;
    image.style.width=Math.round(base*(state.fit?1:state.zoom/100))+'px'; image.style.height='auto';
    canvas.scrollTop=0; canvas.scrollLeft=0;
    el('readerZoomLabel').textContent=state.fit?'整页':state.zoom===100?'宽度':state.zoom+'%'; el('fitPage').setAttribute('aria-pressed',String(state.fit));
    el('fitWidth').setAttribute('aria-pressed',String(!state.fit&&state.zoom===100));
  }
  async function refreshText(page=state.page) {
    const data=await request('/api/papers/'+paperId+'/pages/'+page); if(page!==state.page)return;
    state.text=data.text||'';
    el('pageText').textContent=state.text.trim()||'本页暂无可检索文字。请启动上方 OCR；处理到本页后，文字会自动更新。';
    el('pageText').classList.toggle('is-empty',!state.text.trim());
    el('textOrigin').textContent=data.text_origin==='ocr'?'OCR 识别':state.text.trim()?'PDF 文字':'待识别';
    el('translateButton').disabled=!state.text.trim()||state.translating;
    el('translatePageButton').disabled=!state.text.trim()||Boolean(state.translationJob&&['running','queued'].includes(state.translationJob.status));
  }
  async function loadPage(number) {
    if(!state.paper)return;
    const page=Math.min(state.paper.page_count,Math.max(1,Math.trunc(Number(number))||1)), requestId=++state.request;
    state.page=page;state.ocrPage=null;state.text='';state.translationVersion++;state.translationMode='page';
    el('pageNumber').value=page;el('prevPage').disabled=page===1;el('nextPage').disabled=page===state.paper.page_count;
    el('readerPageLabel').textContent='原版页面 · 第 '+page+' 页';
    if (el('readerToolsPage')) el('readerToolsPage').textContent='第 '+page+' 页';
    el('translationSource').value='';el('translationResult').textContent='正在读取已保存译文…';el('translatePageButton').disabled=true;
    el('translationPageHint').textContent='第 '+page+' 页 / 共 '+state.paper.page_count+' 页（可阅读 1–'+state.paper.page_count+' 页）';
    el('batchTranslateLink').href='/workspace?tool=translation&tab=translation&paper='+paperId+'&page='+page;el('pageText').textContent='正在读取本页文字…';el('translateButton').disabled=true;
    el('originalPdfImage').hidden=true;el('imageStatus').hidden=false;el('imageStatus').textContent='正在加载原版页面…';
    el('originalPdfImage').src='/api/papers/'+paperId+'/render/'+page;
    const url=new URL(location.href);url.searchParams.set('page',page);history.replaceState(null,'',url);
    try{await refreshText(page);if(requestId===state.request){el('translationSource').value=state.text;await refreshSavedTranslation();}}catch(error){if(requestId===state.request)el('pageText').textContent=error.message;}
  }
  function renderOcr(job) {
    const remaining=job.remaining_pages||[], active=job.status==='running';
    el('ocrPanel').hidden=!remaining.length&&job.status==='idle';el('ocrButton').disabled=active;el('ocrButton').hidden=!remaining.length&&!active;
    el('ocrButton').textContent=job.status==='idle'?'开始 OCR 识别':'继续 / 重试 OCR';
    el('ocrProgress').max=Math.max(1,job.total||remaining.length);el('ocrProgress').value=job.processed||0;
    const phase={preparing:'正在准备识别引擎',rendering:'正在准备第 '+job.current_page+' 页图片',recognizing:'正在识别第 '+job.current_page+' 页',indexing:'正在更新检索索引'}[job.phase]||'正在处理';
    const label={done:'OCR 已完成',partial:'部分页面未识别',failed:'OCR 未完成',interrupted:'任务已中断'}[job.status]||job.status;
    el('ocrStatus').textContent=active?phase+' · 已处理 '+(job.processed||0)+'/'+job.total+' 页，成功 '+(job.completed_pages?.length||0)+' 页':job.status==='idle'?remaining.length+' 页扫描文字待识别':label+' · 成功 '+(job.completed_pages?.length||0)+' 页，剩余 '+remaining.length+' 页';
    const details=[job.message,...(job.failed_pages||[]).slice(0,3).map(p=>'第 '+p.page+' 页：'+p.message)].filter(Boolean);
    if(active)details.push('服务端运行 '+Math.round(job.elapsed_seconds||0)+' 秒；可离开阅读页，返回后查看进度。');
    if(active&&job.stalled)details.push('本页耗时较长，正在等待引擎结果；若服务重启，会提示继续识别。');
    el('ocrDetail').textContent=details.join('\n')||'OCR 在服务端运行，不调用大模型；识别后的文字可能有误，请与原版核对。';
  }
  async function pollOcr() {
    clearTimeout(state.poll);
    try {
      const job=await request('/api/papers/'+paperId+'/ocr');renderOcr(job);
      if(!job.remaining_pages?.includes(state.page)&&state.ocrPage!==state.page){await refreshText();state.ocrPage=state.page;}
      if(job.status==='running')state.poll=setTimeout(pollOcr,2000);
      else if(job.status!=='idle'){await refreshPaper();await refreshText();}
    } catch(error) {
      el('ocrPanel').hidden=false;el('ocrStatus').textContent='无法更新识别状态：'+error.message;
      if (error.status===404 || error.status===401) {
        el('ocrDetail').textContent=error.status===404?'该论文已不存在，请返回论文库。':'登录状态已失效，请刷新页面重新登录。';
        el('ocrButton').disabled=true;return;
      }
      el('ocrDetail').textContent='识别可能仍在服务端进行，正在尝试重新连接；请勿重复启动任务。';el('ocrButton').disabled=true;
      state.poll=setTimeout(pollOcr,5000);
    }
  }
  async function startOcr() {
    el('ocrButton').disabled=true;el('ocrStatus').textContent='正在启动识别任务…';
    try{await request('/api/papers/'+paperId+'/ocr',{method:'POST'});await pollOcr();}
    catch(error){el('ocrStatus').textContent=error.message;el('ocrButton').disabled=false;}
  }
  async function refreshSavedTranslation() {
    const page=state.page,target=el('translationTarget').value,version=++state.translationVersion;
    try {
      const result=await request('/api/papers/'+paperId+'/translations/'+target+'?page='+page);
      if(version!==state.translationVersion)return;
      el('translationResult').textContent=result.translation||result.notice||'本页尚未翻译，可点击“翻译当前整页并保存”。';
    } catch(error){if(version===state.translationVersion)el('translationResult').textContent=error.message;}
  }
  async function translateParagraph() {
    if(state.translating)return;
    const selection=getSelection(),selected=selection&&el('pageText').contains(selection.anchorNode)&&el('pageText').contains(selection.focusNode)?selection.toString().trim():'';
    const text=selected||el('translationSource').value.trim(),page=state.page,target=el('translationTarget').value;
    if(!text){el('translationResult').textContent='请先选中或粘贴本页连续原文。';return;}
    if(text.length>8000){el('translationResult').textContent='段落最多 8000 字符，请缩短选文，或使用“翻译当前整页并保存”。';return;}
    const version=++state.translationVersion;state.translationMode='paragraph';
    el('translationSource').value=text;el('translateButton').disabled=true;state.translating=true;el('translationResult').textContent='正在翻译段落…';
    try{const result=await request('/api/papers/'+paperId+'/translate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({page,text,target})});if(version===state.translationVersion)el('translationResult').textContent=result.translation;}
    catch(error){if(version===state.translationVersion)el('translationResult').textContent=error.message;}
    finally{state.translating=false;el('translateButton').disabled=!state.text.trim();}
  }
  function renderTranslationJob(job) {
    const running=['queued','running'].includes(job.status),number=job.payload.start;
    el('pageTranslationStatus').textContent='第 '+number+' 页'+(job.payload.target==='zh'?'中文':'英文')+'翻译 · '+({queued:'等待处理',running:'正在处理，您可继续阅读',done:'译文已保存',failed:'未完成',interrupted:'已中断'}[job.status]||job.status)+(job.message?' · '+job.message:'');
    el('resumePageTranslation').hidden=!['failed','interrupted'].includes(job.status);
    el('translatePageButton').disabled=running||!state.text.trim();
  }
  async function pollTranslationJob() {
    clearTimeout(state.translationPoll);if(!state.translationJob)return;
    const id=state.translationJob.id;
    try {
      const job=await request('/api/jobs/'+id);if(state.translationJob?.id!==id)return;
      state.translationJob=job;renderTranslationJob(job);
      if(['running','queued'].includes(job.status))state.translationPoll=setTimeout(pollTranslationJob,2000);
      else if(job.status==='done'&&state.page===job.payload.start&&el('translationTarget').value===job.payload.target&&state.translationMode==='page')await refreshSavedTranslation();
    } catch(error) {
      el('pageTranslationStatus').textContent='暂时无法读取翻译进度：'+error.message+'；正在重新连接。';
      state.translationPoll=setTimeout(pollTranslationJob,5000);
    }
  }
  async function translateCurrentPage(resume=false) {
    const button=el(resume?'resumePageTranslation':'translatePageButton');button.disabled=true;
    el('pageTranslationStatus').textContent='正在启动翻译任务…';
    try {
      const page=state.page,target=el('translationTarget').value;
      const url=resume?'/api/jobs/'+state.translationJob.id+'/resume':'/api/papers/'+paperId+'/translate-document';
      const job=await request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(resume?{}:{target,start:page,end:page})});
      state.translationJob=job;
      if(state.page===job.payload.start&&el('translationTarget').value===job.payload.target){state.translationMode='page';state.translationVersion++;el('translationSource').value=state.text;el('translationResult').textContent='翻译完成后会自动显示在这里。';}
      renderTranslationJob(job);await pollTranslationJob();
    } catch(error){el('pageTranslationStatus').textContent=error.message;el('translatePageButton').disabled=!state.text.trim();}
    finally{button.disabled=resume?false:Boolean(state.translationJob&&['running','queued'].includes(state.translationJob.status))||!state.text.trim();}
  }
  async function initialize() {
    const labels={overview:'工作台',library:'论文库',research:'证据检索',tools:'实验数据绘图',import:'导入页面'};
    const from=Object.hasOwn(labels,params.get('from'))?params.get('from'):'library';
    const embedded=params.get('embedded')==='1';
    document.body.classList.toggle('reader-embedded',embedded);
    const headerToggle=el('toggleReaderHeader');
    if(embedded){
      document.body.classList.add('reader-header-collapsed');
      headerToggle.setAttribute('aria-expanded','false');
      headerToggle.querySelector('[data-header-toggle-label]').textContent='展开信息';
      headerToggle.querySelector('.reader-header-toggle-icon').textContent='⌄';
      headerToggle.addEventListener('click',()=>{
        const collapsed=document.body.classList.toggle('reader-header-collapsed');
        headerToggle.setAttribute('aria-expanded',String(!collapsed));
        headerToggle.querySelector('[data-header-toggle-label]').textContent=collapsed?'展开信息':'收起信息';
        headerToggle.querySelector('.reader-header-toggle-icon').textContent=collapsed?'⌄':'⌃';
      });
    }
    el('readerBack').href='/?view='+from;el('readerBack').textContent='← 返回'+labels[from];
    el('originalPdfLink').href='/api/papers/'+paperId+'/source.pdf';
    el('originalPdfImage').addEventListener('load',()=>{el('originalPdfImage').hidden=false;el('imageStatus').hidden=true;fitImage();});
    el('originalPdfImage').addEventListener('error',()=>{el('imageStatus').hidden=false;el('imageStatus').textContent='原版预览暂未加载，请重试翻页或打开原版 PDF。';});
    el('fitPage').addEventListener('click',()=>{state.fit=true;fitImage();});
    el('fitWidth').addEventListener('click',()=>{state.fit=false;state.zoom=100;el('readerZoom').value=100;fitImage();});
    el('readerZoom').addEventListener('input',event=>{state.fit=false;state.zoom=Number(event.target.value);fitImage();});
    new ResizeObserver(fitImage).observe(el('readerCanvas'));
    el('prevPage').addEventListener('click',()=>loadPage(state.page-1));el('nextPage').addEventListener('click',()=>loadPage(state.page+1));
    el('pageNumber').addEventListener('change',event=>loadPage(event.target.value));
    el('pageNumber').addEventListener('keydown',event=>{if(event.key==='Enter')loadPage(event.target.value);});
    el('sectionSelect').addEventListener('change',event=>{if(event.target.value)loadPage(event.target.value);});
    el('ocrButton').addEventListener('click',startOcr);el('translateButton').addEventListener('click',translateParagraph);
    const splitInput=el('readerSplit');
    if(splitInput){
      let saved=68;try{saved=Number(localStorage.getItem('tracescholar-reader-split'))||68;}catch{}
      setReaderSplit(saved,false);
      splitInput.addEventListener('input',event=>setReaderSplit(event.target.value));
    }
    const toolButtons=[...document.querySelectorAll('[data-reader-tool]')];
    toolButtons.forEach((button,index)=>{
      button.addEventListener('click',()=>activateReaderTool(button.dataset.readerTool));
      button.addEventListener('keydown',event=>{
        if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
        event.preventDefault();
        const next=event.key==='Home'?0:event.key==='End'?toolButtons.length-1:(index+(event.key==='ArrowRight'?1:-1)+toolButtons.length)%toolButtons.length;
        toolButtons[next].focus();activateReaderTool(toolButtons[next].dataset.readerTool);
      });
    });
    activateReaderTool(params.get('tool') || 'text');
    el('pageText').addEventListener('mouseup',()=>{updateWritingMaterialSelection();const selection=getSelection();if(selection?.toString().trim()&&el('pageText').contains(selection.anchorNode)&&el('pageText').contains(selection.focusNode)){state.translationVersion++;state.translationMode='paragraph';el('translationSource').value=selection.toString().trim();el('translationResult').textContent='原文已选中，点击“翻译段落”。';}});
    document.addEventListener('selectionchange',updateWritingMaterialSelection);
    el('translationSource').addEventListener('input',()=>{state.translationVersion++;state.translationMode='paragraph';el('translationResult').textContent='原文已修改，点击“翻译段落”。';});
    el('translationTarget').addEventListener('change',()=>{state.translationMode='page';el('translationSource').value=state.text;refreshSavedTranslation();});
    el('returnToReader').onclick=()=>{activateReaderTool('text');el('readerCanvas').scrollIntoView({behavior:'smooth',block:'center'});};
    el('translatePageButton').onclick=()=>translateCurrentPage();
    el('resumePageTranslation').onclick=()=>translateCurrentPage(true);
    el('openResearchNotes').addEventListener('click',()=>{
      const topWindow=window.top;
      const returnPath=topWindow!==window.self?topWindow.location.pathname+topWindow.location.search:location.pathname+location.search;
      const query=new URLSearchParams({paper:paperId,page:String(state.page),return:returnPath});
      const destination='/writing?'+query.toString();
      if(topWindow!==window.self)topWindow.location.assign(destination);else location.assign(destination);
    });
    el('openParallelNotes').addEventListener('click',()=>{
      const topWindow=window.top;
      const returnPath=topWindow!==window.self?topWindow.location.pathname+topWindow.location.search:location.pathname+location.search;
      const query=new URLSearchParams({mode:'note-paper',paper:paperId,page:String(state.page),return:returnPath});
      const destination='/workbench?'+query.toString();
      if(topWindow!==window.self)topWindow.location.assign(destination);else location.assign(destination);
    });
    el('collectWritingMaterial').addEventListener('mousedown',event=>event.preventDefault());
    el('collectWritingMaterial').addEventListener('click',openWritingMaterialDialog);
    el('cancelWritingMaterial').addEventListener('click',()=>el('writingMaterialDialog').close());
    el('cancelWritingMaterialAction').addEventListener('click',()=>el('writingMaterialDialog').close());
    el('saveWritingMaterial').addEventListener('click',saveWritingMaterial);
    addEventListener('pagehide',()=>{clearTimeout(state.poll);clearTimeout(state.translationPoll);});
    addEventListener('pageshow',event=>{if(event.persisted){pollOcr();if(state.translationJob)pollTranslationJob();}});
    try{await refreshPaper();await loadPage(params.get('page')||1);await pollOcr();
      try {const tasks=await request('/api/jobs');state.translationJob=tasks.items.find(j=>j.kind==='translate'&&j.paper_ids.includes(paperId)&&j.payload.start===j.payload.end&&(['queued','running'].includes(j.status)||(['failed','interrupted'].includes(j.status)&&j.payload.start===state.page)));
        if(state.translationJob){renderTranslationJob(state.translationJob);if(['queued','running'].includes(state.translationJob.status))pollTranslationJob();}
      } catch {}}
    catch(error){el('readerError').textContent='论文读取未完成：'+error.message;el('readerError').classList.remove('is-hidden');el('readerTitle').textContent='暂时无法打开论文';}
  }
  initialize();
})();
