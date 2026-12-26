(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const state = {papers:[], selectedId:params.get('paper')||'', savedRange:null, saveTimer:null, lastSaved:''};
  const storageKey = 'tracescholar-paper-writing-v1';
  const editor = $('paperEditor');

  function citationNumbers(markers) {
    const numbers = new Map();
    for (const marker of markers || []) {
      const id = marker?.dataset?.paperId || marker?.paperId || '';
      if (id && !numbers.has(id)) numbers.set(id, numbers.size + 1);
    }
    return numbers;
  }
  function bibliographyText(paper, fallbackTitle = '') {
    const authors = Array.isArray(paper?.authors) ? paper.authors.filter(Boolean) : [];
    const author = authors.join(', ') || paper?.author || '';
    const title = paper?.title || paper?.filename || fallbackTitle || '题名未记录';
    const identifiers = paper?.identifiers || {};
    const sources = [identifiers.doi ? 'DOI: ' + identifiers.doi : '', identifiers.arxiv_id ? 'arXiv: ' + identifiers.arxiv_id : ''].filter(Boolean);
    return [author ? author + '.' : '', title + '.', ...sources].filter(Boolean).join(' ');
  }
  window.TraceWritingCore = {citationNumbers, bibliographyText};

  function safeLink(value) {
    const href = String(value || '').trim();
    return /^(?:https:\/\/|http:\/\/|\/reader\/)/i.test(href) && !href.startsWith('//') ? href : '';
  }
  function sanitizeHtml(value) {
    const parsed = new DOMParser().parseFromString('<body>' + String(value || '') + '</body>', 'text/html');
    const allowed = new Set(['P','DIV','H1','H2','H3','UL','OL','LI','STRONG','B','EM','I','U','S','BLOCKQUOTE','BR','A','SPAN']);
    function copyChildren(source, target) {
      for (const node of [...source.childNodes]) {
        if (node.nodeType === Node.TEXT_NODE) { target.append(document.createTextNode(node.nodeValue || '')); continue; }
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const tag = node.tagName;
        if (['SCRIPT','STYLE','IFRAME','OBJECT','SVG'].includes(tag)) continue;
        if (!allowed.has(tag)) { copyChildren(node, target); continue; }
        const clean = document.createElement(tag.toLowerCase());
        if (tag === 'A') {
          const href = safeLink(node.getAttribute('href'));
          if (href) clean.setAttribute('href', href);
          const paperId = node.dataset.paperId;
          if (paperId && /^[\w-]{1,100}$/.test(paperId)) {
            clean.className = 'writing-citation';
            clean.dataset.paperId = paperId;
            clean.dataset.paperTitle = (node.dataset.paperTitle || '').slice(0, 500);
            clean.setAttribute('contenteditable','false');
          }
        }
        copyChildren(node, clean);
        target.append(clean);
      }
    }
    const holder = document.createElement('div');
    copyChildren(parsed.body, holder);
    return holder.innerHTML;
  }
  function getPaper(id) { return state.papers.find(paper => paper.paper_id === id); }
  function paperTitle(paper) { return paper?.title || paper?.filename || '未命名论文'; }
  function renderPaperChoices() {
    const query = $('referenceSearch').value.trim().normalize('NFKC').toLowerCase();
    const previous = state.selectedId;
    const matches = state.papers.filter(paper => [paper.title,paper.filename,paper.author,...(paper.authors || [])].filter(Boolean).join(' ').normalize('NFKC').toLowerCase().includes(query));
    const select = $('referencePaperSelect');
    select.replaceChildren();
    if (!matches.length) {
      const option = document.createElement('option'); option.textContent = state.papers.length ? '没有匹配的论文' : '论文库中暂无论文'; option.disabled = true; select.append(option);
      state.selectedId = ''; renderSelectedPaper(); return;
    }
    for (const paper of matches) {
      const option = document.createElement('option'); option.value = paper.paper_id;
      option.textContent = paperTitle(paper) + (paper.version_label ? ' · ' + paper.version_label : '');
      select.append(option);
    }
    state.selectedId = matches.some(paper => paper.paper_id === previous) ? previous : matches[0].paper_id;
    select.value = state.selectedId;
    $('libraryCount').textContent = state.papers.length + ' 篇';
    renderSelectedPaper();
  }
  function renderSelectedPaper() {
    const paper = getPaper(state.selectedId), card = $('selectedPaperCard');
    card.replaceChildren();
    $('insertCitation').disabled = !paper;
    if (!paper) { const empty = document.createElement('p'); empty.textContent = state.papers.length ? '没有选择论文。' : '先在论文库导入论文。'; card.append(empty); return; }
    const heading = document.createElement('h3'); heading.textContent = paperTitle(paper); card.append(heading);
    const authors = (paper.authors || []).join(', ') || paper.author || '作者信息未记录';
    const authorLine = document.createElement('p'); authorLine.textContent = authors; card.append(authorLine);
    const identifiers = paper.identifiers || {};
    const detail = [identifiers.doi ? 'DOI ' + identifiers.doi : '', identifiers.arxiv_id ? 'arXiv ' + identifiers.arxiv_id : '', paper.version_label || ''].filter(Boolean).join(' · ');
    const detailLine = document.createElement('small'); detailLine.textContent = detail || '论文库未记录 DOI 或 arXiv 编号'; card.append(detailLine);
  }
  function referenceRecords() {
    const markers = [...editor.querySelectorAll('.writing-citation[data-paper-id]')];
    const numbers = citationNumbers(markers), records = [];
    for (const [id, number] of numbers) {
      const marker = markers.find(item => item.dataset.paperId === id);
      records.push({id, number, paper:getPaper(id), fallbackTitle:marker?.dataset.paperTitle || '论文库记录暂不可用'});
    }
    return {markers,numbers,records};
  }
  function renderReferences() {
    const {markers,numbers,records} = referenceRecords();
    $('bibliographyPage').hidden = records.length === 0;
    for (const marker of markers) marker.textContent = '[' + (numbers.get(marker.dataset.paperId) || '?') + ']';
    $('usedReferenceCount').textContent = records.length + ' 篇';
    const used = $('usedReferences'); used.replaceChildren();
    const bibliography = $('bibliographyList'); bibliography.replaceChildren();
    if (!records.length) {
      for (const target of [used,bibliography]) { const empty = document.createElement('p'); empty.className = 'writing-empty'; empty.textContent = '正文插入引用后将在这里生成。'; target.append(empty); }
      return;
    }
    for (const record of records) {
      const button = document.createElement('button'); button.type = 'button'; button.dataset.referencePaper = record.id;
      const number = document.createElement('strong'); number.textContent = '[' + record.number + ']';
      const name = document.createElement('span'); name.textContent = record.paper ? paperTitle(record.paper) : record.fallbackTitle;
      button.append(number,name); used.append(button);
      const item = document.createElement('li'); item.dataset.number = '[' + record.number + ']';
      item.textContent = bibliographyText(record.paper, record.fallbackTitle); bibliography.append(item);
    }
  }
  function renderWritingMaterials() {
    const api = window.TraceWritingMaterials, host = $('writingMaterialsList');
    if (!api || !host) return;
    const items = api.read(), query = $('writingMaterialSearch').value.trim().normalize('NFKC').toLowerCase();
    $('writingMaterialsCount').textContent = items.length + ' 条';
    host.replaceChildren();
    const matches = items.filter(item => [item.paperTitle,item.quote,item.note].join(' ').normalize('NFKC').toLowerCase().includes(query));
    if (!matches.length) {
      const empty = document.createElement('p'); empty.className = 'writing-empty';
      empty.textContent = items.length ? '没有匹配的素材。' : '还没有素材。阅读论文时选中原文，点“收集为写作素材”。';
      host.append(empty); return;
    }
    for (const item of matches) {
      const card = document.createElement('article'); card.className = 'writing-material-card';
      const heading = document.createElement('div'); heading.className = 'writing-material-heading';
      const source = document.createElement('a'); source.href = '/reader/' + encodeURIComponent(item.paperId) + '?page=' + encodeURIComponent(item.page || 1); source.target = '_blank'; source.rel = 'noopener'; source.textContent = (item.paperTitle || '未命名论文') + ' · 第 ' + (item.page || 1) + ' 页';
      const quote = document.createElement('blockquote'); quote.textContent = item.quote;
      heading.append(source); card.append(heading,quote);
      if (item.note) { const note = document.createElement('p'); note.className = 'writing-material-user-note'; note.textContent = '备注：' + item.note; card.append(note); }
      const actions = document.createElement('div'); actions.className = 'writing-material-actions';
      const insert = document.createElement('button'); insert.type = 'button'; insert.className = 'primary-button'; insert.dataset.insertMaterial = item.id; insert.textContent = '插入摘录与引用';
      const remove = document.createElement('button'); remove.type = 'button'; remove.dataset.removeMaterial = item.id; remove.textContent = '移除';
      actions.append(insert,remove); card.append(actions); host.append(card);
    }
  }
  function captureRange() {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (editor.contains(range.commonAncestorContainer)) state.savedRange = range.cloneRange();
  }
  function insertCitation() {
    const paper = getPaper(state.selectedId);
    if (!paper) return;
    editor.focus();
    const range = state.savedRange?.cloneRange();
    if (!range || !editor.contains(range.commonAncestorContainer)) {
      const fallback = document.createRange(); fallback.selectNodeContents(editor); fallback.collapse(false); state.savedRange = fallback;
    }
    const activeRange = state.savedRange.cloneRange();
    const marker = document.createElement('a');
    marker.className = 'writing-citation'; marker.dataset.paperId = paper.paper_id;
    marker.dataset.paperTitle = paperTitle(paper); marker.href = '/reader/' + encodeURIComponent(paper.paper_id);
    marker.target = '_blank'; marker.rel = 'noopener'; marker.setAttribute('contenteditable','false'); marker.textContent = '[?]';
    activeRange.deleteContents(); activeRange.insertNode(marker);
    const space = document.createTextNode('\u00a0'); marker.after(space);
    const caret = document.createRange(); caret.setStartAfter(space); caret.collapse(true);
    window.getSelection().removeAllRanges(); window.getSelection().addRange(caret); state.savedRange = caret.cloneRange();
    renderReferences(); scheduleSave();
  }
  function insertMaterial(item) {
    if (!item || !item.paperId || !String(item.quote || '').trim()) return;
    editor.focus();
    let range = state.savedRange?.cloneRange();
    if (!range || !editor.contains(range.commonAncestorContainer)) { range = document.createRange(); range.selectNodeContents(editor); range.collapse(false); }
    const quote = document.createElement('blockquote');
    quote.append(document.createTextNode('“' + item.quote.trim() + '” '));
    const marker = document.createElement('a'); marker.className = 'writing-citation'; marker.dataset.paperId = item.paperId;
    marker.dataset.paperTitle = item.paperTitle || '未命名论文'; marker.href = '/reader/' + encodeURIComponent(item.paperId) + '?page=' + encodeURIComponent(item.page || 1);
    marker.target = '_blank'; marker.rel = 'noopener'; marker.setAttribute('contenteditable','false'); marker.textContent = '[?]'; quote.append(marker);
    range.deleteContents(); range.insertNode(quote);
    const space = document.createTextNode('\u00a0'); quote.after(space);
    const caret = document.createRange(); caret.setStartAfter(space); caret.collapse(true);
    window.getSelection().removeAllRanges(); window.getSelection().addRange(caret); state.savedRange = caret.cloneRange();
    renderReferences(); scheduleSave();
  }
  function safeReturnPath(value) {
    try { const url = new URL(value || '/?view=library', location.origin); return url.origin === location.origin && value?.startsWith('/') && !value.startsWith('//') ? url.pathname + url.search + url.hash : '/?view=library'; }
    catch { return '/?view=library'; }
  }
  function snapshot() { return JSON.stringify({title:$('writingTitle').value || '未命名论文',html:sanitizeHtml(editor.innerHTML)}); }
  function saveDraft(manual = false) {
    try {
      const value = snapshot(); localStorage.setItem(storageKey,value); state.lastSaved = value;
      $('writingSaveState').textContent = manual ? '已保存到当前浏览器' : '自动保存 · ' + new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
    } catch { $('writingSaveState').textContent = '浏览器存储不可用，导出 Word 可留存草稿'; }
  }
  function scheduleSave() {
    $('writingSaveState').textContent = '正在保存…'; clearTimeout(state.saveTimer); state.saveTimer = setTimeout(() => saveDraft(false),650);
  }
  function loadDraft() {
    try {
      const draft = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (draft && typeof draft === 'object') {
        $('writingTitle').value = String(draft.title || '未命名论文').slice(0,180);
        editor.innerHTML = sanitizeHtml(draft.html || ''); state.lastSaved = snapshot();
        $('writingSaveState').textContent = '已恢复本机草稿';
      } else $('writingSaveState').textContent = '草稿仅保存在当前浏览器';
    } catch { $('writingSaveState').textContent = '草稿暂不可读取'; }
  }
  async function loadPapers() {
    const response = await fetch('/api/papers?limit=500&offset=0',{cache:'no-store'});
    if (!response.ok) throw new Error('论文库读取失败，请确认已登录且服务正常。');
    const data = await response.json(); state.papers = Array.isArray(data.items) ? data.items : [];
    renderPaperChoices(); renderReferences();
  }
  function safeFileName(value) { return String(value || '论文').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').trim().slice(0,80) || '论文'; }
  function wordRuns(node, docx, inherited = {}) {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ? [new docx.TextRun({text:node.nodeValue,...inherited})] : [];
    if (node.nodeType !== Node.ELEMENT_NODE) return [];
    if (node.tagName === 'BR') return [new docx.TextRun({text:'\n',...inherited})];
    const tag = node.tagName;
    const flags = {...inherited,...(['B','STRONG'].includes(tag)?{bold:true}:{}),...(['I','EM'].includes(tag)?{italics:true}:{}),...(tag==='U'?{underline:{}}:{}),...(['S','DEL'].includes(tag)?{strike:true}:{})};
    return [...node.childNodes].flatMap(child => wordRuns(child,docx,flags));
  }
  function wordBlocks(root, docx, output = []) {
    for (const node of [...root.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE) { if (node.nodeValue.trim()) output.push(new docx.Paragraph({children:[new docx.TextRun(node.nodeValue.trim())],spacing:{after:120}})); continue; }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.tagName;
      if (tag === 'UL' || tag === 'OL') {
        [...node.children].filter(child => child.tagName === 'LI').forEach((item,index) => output.push(new docx.Paragraph({children:[new docx.TextRun({text:tag==='OL'?(index+1)+'. ':'• ',bold:true}),...wordRuns(item,docx)],indent:{left:360},spacing:{after:100}})));
        continue;
      }
      if (tag === 'DIV' && [...node.children].some(child => /^(P|DIV|UL|OL|H1|H2|H3|BLOCKQUOTE)$/.test(child.tagName))) { wordBlocks(node,docx,output); continue; }
      const options = {children:wordRuns(node,docx),spacing:{after:150}};
      const heading = {H1:docx.HeadingLevel.HEADING_1,H2:docx.HeadingLevel.HEADING_2,H3:docx.HeadingLevel.HEADING_3}[tag];
      if (heading) options.heading = heading;
      if (tag === 'BLOCKQUOTE') options.indent = {left:560};
      if (options.children.length) output.push(new docx.Paragraph(options));
    }
    return output;
  }
  async function exportWord() {
    if (!window.docx?.Document || !window.docx?.Packer || !window.docx?.PageBreak) throw new Error('Word 导出组件尚未加载，请刷新页面重试。');
    const docx = window.docx, {records} = referenceRecords();
    const children = [new docx.Paragraph({text:$('writingTitle').value.trim() || '未命名论文',heading:docx.HeadingLevel.TITLE,spacing:{after:280}})];
    wordBlocks(new DOMParser().parseFromString('<body>'+sanitizeHtml(editor.innerHTML)+'</body>','text/html').body,docx,children);
    if (records.length) {
      children.push(new docx.Paragraph({children:[new docx.PageBreak()]}));
      children.push(new docx.Paragraph({text:'参考文献',heading:docx.HeadingLevel.HEADING_1,alignment:docx.AlignmentType.CENTER,spacing:{after:300}}));
      for (const record of records) children.push(new docx.Paragraph({children:[new docx.TextRun({text:'['+record.number+'] ',bold:true}),new docx.TextRun(bibliographyText(record.paper,record.fallbackTitle))],indent:{left:500,hanging:500},spacing:{after:160}}));
    }
    const file = new docx.Document({sections:[{properties:{page:{margin:{top:1100,right:1200,bottom:1100,left:1200}}},children}]});
    const blob = await docx.Packer.toBlob(file), link = document.createElement('a'), url = URL.createObjectURL(blob);
    link.href = url; link.download = safeFileName($('writingTitle').value)+'.docx'; link.click(); setTimeout(() => URL.revokeObjectURL(url),1000);
  }
  function format(command, value = null) { editor.focus(); document.execCommand(command,false,value); captureRange(); renderReferences(); scheduleSave(); }
  function bind() {
    const back = document.querySelector('.writing-header .reader-back'); if (back) back.href = safeReturnPath(params.get('return'));
    $('referenceSearch').addEventListener('input',renderPaperChoices);
    $('referencePaperSelect').addEventListener('change',event => {state.selectedId = event.target.value; renderSelectedPaper();});
    $('insertCitation').addEventListener('click',insertCitation);
    $('usedReferences').addEventListener('click',event => {const button=event.target.closest('[data-reference-paper]');if(!button)return;const target=getPaper(button.dataset.referencePaper);if(target){$('referenceSearch').value='';renderPaperChoices();$('referencePaperSelect').value=target.paper_id;state.selectedId=target.paper_id;renderSelectedPaper();}});
    editor.addEventListener('keyup',captureRange); editor.addEventListener('mouseup',captureRange);
    editor.addEventListener('input',() => {renderReferences();scheduleSave();});
    $('writingMaterialSearch').addEventListener('input',renderWritingMaterials);
    $('writingMaterialsList').addEventListener('mousedown',event => { if (event.target.closest('[data-insert-material]')) event.preventDefault(); });
    $('writingMaterialsList').addEventListener('click',event => {
      const insert = event.target.closest('[data-insert-material]'), remove = event.target.closest('[data-remove-material]');
      if (insert) { const item = window.TraceWritingMaterials?.read().find(value => value.id === insert.dataset.insertMaterial); if (item) insertMaterial(item); }
      if (remove) { window.TraceWritingMaterials?.remove(remove.dataset.removeMaterial); renderWritingMaterials(); }
    });
    addEventListener('storage',event => { if (event.key === window.TraceWritingMaterials?.key) renderWritingMaterials(); });
    $('writingTitle').addEventListener('input',scheduleSave);
    document.querySelectorAll('.writing-editor-toolbar [data-command]').forEach(button => {
      button.addEventListener('mousedown',event => event.preventDefault());
      button.addEventListener('click',() => format(button.dataset.command,button.dataset.value || null));
    });
    $('undoWriting').addEventListener('mousedown',event => event.preventDefault());
    $('undoWriting').onclick = () => format('undo');
    $('saveWriting').onclick = () => { clearTimeout(state.saveTimer); saveDraft(true); };
    $('exportWord').onclick = async () => { const button=$('exportWord');button.disabled=true;try{clearTimeout(state.saveTimer);saveDraft();await exportWord();}catch(error){$('writingSaveState').textContent=error.message || 'Word 导出失败';}finally{button.disabled=false;} };
    $('printWriting').onclick = () => {clearTimeout(state.saveTimer);saveDraft();window.print();};
    document.addEventListener('selectionchange',captureRange);
    document.addEventListener('keydown',event => {if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'){event.preventDefault();clearTimeout(state.saveTimer);saveDraft(true);}});
  }
  loadDraft(); bind(); renderWritingMaterials(); loadPapers().catch(error => {$('writingSaveState').textContent=error.message;});
})();
