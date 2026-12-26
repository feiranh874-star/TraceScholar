(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const dbName = 'tracescholar-notes-v1', storeName = 'notes';
  const params = new URLSearchParams(location.search);
  let db, currentId = '', saveTimer, paperItems = [], linkSelection = null, savedSnapshot = '', lastEditTarget;
  let undoStack = [], historySnapshot = '', lastHistoryAt = 0, pendingHistoryBoundary = false;
  const editor = $('noteEditor'), title = $('noteTitle');
  lastEditTarget = editor;
  if (params.get('embedded') === '1') document.body.classList.add('embedded-notes');

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(storeName, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function tx(mode, fn) {
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, mode), result = fn(t.objectStore(storeName));
      t.oncomplete = () => resolve(result?.result);
      t.onerror = () => reject(t.error);
    });
  }
  function cleanHtml(html) {
    const parsed = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html');
    const root = parsed.body.firstElementChild;
    const allowed = new Set(['P','DIV','BR','STRONG','B','EM','I','U','S','SPAN','UL','OL','LI','BLOCKQUOTE','H1','H2','H3','A','IMG']);
    function walk(node) {
      for (const child of [...node.children]) {
        if (!allowed.has(child.tagName)) {
          child.replaceWith(parsed.createTextNode(child.textContent || ''));
          continue;
        }
        const keep = {};
        for (const attribute of [...child.attributes]) {
          if (child.tagName === 'A' && attribute.name === 'href' &&
              (/^\/reader\/[\w-]+(?:\?[^\s]*)?$/.test(attribute.value) || /^https?:\/\//i.test(attribute.value))) keep.href = attribute.value;
          if (child.tagName === 'IMG' && attribute.name === 'src' && /^data:image\/(?:png|jpeg|webp);base64,/i.test(attribute.value)) keep.src = attribute.value;
          if (attribute.name === 'style') {
            const safe = attribute.value.split(';').map(x => x.trim())
              .filter(x => /^(color|background-color|font-size|text-align):\s*(#[0-9a-f]{3,8}|rgba?\([\d.,% ]+\)|[\w -]+|\d{1,2}px)$/i.test(x));
            if (safe.length) keep.style = safe.join(';');
          }
        }
        for (const attribute of [...child.attributes]) child.removeAttribute(attribute.name);
        for (const [key, value] of Object.entries(keep)) child.setAttribute(key, value);
        if (child.tagName === 'A') {
          child.setAttribute('rel', 'noopener noreferrer');
        }
        walk(child);
      }
    }
    walk(root);
    return root.innerHTML;
  }
  function contentSnapshot(titleValue = title.value, htmlValue = editor.innerHTML) {
    return JSON.stringify({ title: String(titleValue || '').trim() || '未命名笔记', html: cleanHtml(htmlValue) });
  }
  function currentHistorySnapshot() {
    return JSON.stringify({ title: String(title.value || ''), html: cleanHtml(editor.innerHTML) });
  }
  function resetHistory() {
    undoStack = [];
    historySnapshot = currentHistorySnapshot();
    lastHistoryAt = 0;
    pendingHistoryBoundary = false;
  }
  function captureHistory() {
    const snapshot = currentHistorySnapshot();
    if (snapshot === historySnapshot) {
      pendingHistoryBoundary = false;
      return;
    }
    const now = Date.now();
    if (pendingHistoryBoundary || !lastHistoryAt || now - lastHistoryAt > 900) {
      undoStack.push(historySnapshot);
      if (undoStack.length > 100) undoStack.shift();
    }
    historySnapshot = snapshot;
    lastHistoryAt = now;
    pendingHistoryBoundary = false;
  }
  function savedTime(timestamp = Date.now()) {
    return new Date(timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  async function save(manual = false) {
    if (!currentId) return false;
    const id = currentId;
    const snapshot = contentSnapshot();
    if (snapshot === savedSnapshot) {
      $('saveState').textContent = manual ? '当前内容已保存，没有新的改动' : '内容与已保存版本一致';
      return false;
    }
    const record = { id, title: title.value.trim() || '未命名笔记', html: cleanHtml(editor.innerHTML), updatedAt: Date.now() };
    try {
      await tx('readwrite', store => store.put(record));
      if (currentId !== id) return true;
      savedSnapshot = snapshot;
      await renderList();
      if (contentSnapshot() !== savedSnapshot) scheduleSave();
      else $('saveState').textContent = (manual ? '已手动保存' : '自动保存完成') + ' · ' + savedTime(record.updatedAt);
      return true;
    } catch {
      $('saveState').textContent = '保存失败，请检查浏览器存储空间';
      return false;
    }
  }
  function flushSave(manual = false) {
    clearTimeout(saveTimer);
    return save(manual);
  }
  window.TraceNotes = { save: flushSave };
  function setEditorActive(active) {
    $('notesWorkspace').classList.toggle('is-empty', !active);
    title.disabled = !active;
    editor.contentEditable = String(active);
    document.querySelectorAll('.notes-toolbar button, .notes-toolbar select, .notes-toolbar input').forEach(control => { control.disabled = !active; });
    title.placeholder = active ? '给这篇笔记起个标题' : '笔记已删除，点击“新建笔记”开始记录';
  }
  function updateNoteUrl(id) {
    const url = new URL(location.href);
    if (id) url.searchParams.set('id', id);
    else url.searchParams.delete('id');
    history.replaceState(null, '', url);
  }
  function scheduleSave() {
    captureHistory();
    $('saveState').textContent = '有未保存的改动…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => save(false), 650);
  }
  async function renderList() {
    const records = await tx('readonly', store => store.getAll());
    records.sort((a, b) => b.updatedAt - a.updatedAt);
    $('noteList').replaceChildren();
    for (const note of records) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-current', String(note.id === currentId));
      button.textContent = note.title;
      const small = document.createElement('small');
      small.textContent = new Date(note.updatedAt).toLocaleString();
      button.append(small);
      button.onclick = () => openNote(note.id);
      $('noteList').append(button);
    }
  }
  async function openNote(id) {
    await flushSave();
    const note = await tx('readonly', store => store.get(id));
    if (!note) return;
    currentId = id;
    setEditorActive(true);
    title.value = note.title;
    editor.innerHTML = cleanHtml(note.html);
    lastEditTarget = editor;
    savedSnapshot = contentSnapshot(note.title, note.html);
    resetHistory();
    await renderList();
    updateNoteUrl(id);
    localStorage.setItem('tracescholar-last-note', id);
    $('saveState').textContent = '已保存到此浏览器';
  }
  async function createNote() {
    await flushSave();
    const id = crypto.randomUUID();
    currentId = id;
    setEditorActive(true);
    title.value = '';
    editor.innerHTML = '';
    const record = { id, title: '未命名笔记', html: '', updatedAt: Date.now() };
    await tx('readwrite', store => store.put(record));
    savedSnapshot = contentSnapshot(record.title, record.html);
    resetHistory();
    await renderList();
    updateNoteUrl(id);
    title.focus();
    $('saveState').textContent = '新笔记已创建 · ' + savedTime(record.updatedAt);
  }
  async function importNote(payload) {
    if (!payload || typeof payload.html !== 'string') return;
    await flushSave();
    const id = crypto.randomUUID();
    currentId = id;
    setEditorActive(true);
    title.value = String(payload.title || '导入笔记').slice(0, 120);
    editor.innerHTML = cleanHtml(payload.html);
    const record = { id, title: title.value, html: editor.innerHTML, updatedAt: Date.now() };
    await tx('readwrite', store => store.put(record));
    savedSnapshot = contentSnapshot(record.title, record.html);
    resetHistory();
    await renderList();
    updateNoteUrl(id);
    $('saveState').textContent = '独立笔记已保存 · ' + savedTime(record.updatedAt);
  }
  function command(name, value) {
    editor.focus();
    pendingHistoryBoundary = true;
    if (name === 'foreColor' || name === 'hiliteColor') document.execCommand('styleWithCSS', false, true);
    document.execCommand(name, false, value);
    scheduleSave();
  }
  function undoLastEdit() {
    if (!undoStack.length) {
      $('saveState').textContent = '没有可撤回的编辑操作';
      return;
    }
    const previous = JSON.parse(undoStack.pop());
    title.value = previous.title;
    editor.innerHTML = cleanHtml(previous.html);
    historySnapshot = currentHistorySnapshot();
    lastHistoryAt = Date.now();
    pendingHistoryBoundary = false;
    const target = lastEditTarget || editor;
    target.focus();
    if (target === editor) {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    scheduleSave();
  }
  async function papers() {
    if (paperItems.length) return paperItems;
    const response = await fetch('/api/papers?limit=500&offset=0');
    if (!response.ok) throw new Error('论文库暂时无法读取');
    paperItems = (await response.json()).items || [];
    return paperItems;
  }
  function appendLink(paper, page) {
    const target = '/reader/' + encodeURIComponent(paper.paper_id) + '?from=notes' + (page ? '&page=' + page : '');
    const label = (paper.title || paper.filename) + (paper.version_label ? ' · ' + paper.version_label : '');
    const anchor = document.createElement('a');
    anchor.href = target;
    anchor.rel = 'noopener noreferrer';
    anchor.textContent = label;
    editor.focus();
    const selection = window.getSelection();
    if (linkSelection && editor.contains(linkSelection.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(linkSelection);
    } else {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    pendingHistoryBoundary = true;
    document.execCommand('insertHTML', false, anchor.outerHTML + ' ');
    linkSelection = null;
    scheduleSave();
  }
  async function appendOverviewModule(payload) {
    if (!payload || typeof payload.topic !== 'string' || typeof payload.explanation !== 'string') return;
    await flushSave();
    const section = document.createElement('div');
    const heading = document.createElement('h3');
    heading.textContent = payload.topic.slice(0, 60);
    const paper = document.createElement('p');
    paper.textContent = '论文：' + String(payload.paperTitle || '当前论文').slice(0, 240);
    const explanation = document.createElement('p');
    explanation.textContent = payload.explanation.slice(0, 2400);
    section.append(heading, paper, explanation);
    for (const source of (Array.isArray(payload.sources) ? payload.sources : []).slice(0, 8)) {
      const page = Math.max(1, Math.trunc(Number(source.page) || 1));
      const quote = document.createElement('blockquote');
      quote.textContent = '原文依据：' + String(source.quote || '').slice(0, 500);
      const link = document.createElement('a');
      link.href = '/reader/' + encodeURIComponent(String(source.paperId || payload.paperId || '')) + '?page=' + page;
      link.textContent = '核对第 ' + page + ' 页';
      link.rel = 'noopener noreferrer';
      section.append(quote, link);
    }
    editor.focus();
    pendingHistoryBoundary = true;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('insertHTML', false, section.outerHTML);
    scheduleSave();
    $('saveState').textContent = '已将“' + heading.textContent + '”添加到笔记';
  }
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.data?.type !== 'tracescholar:add-overview-module') return;
    appendOverviewModule(event.data.payload);
  });
  async function renderPaperChoices() {
    const term = $('paperSearch').value.trim().toLocaleLowerCase();
    const choices = $('paperChoices');
    choices.replaceChildren();
    try {
      const list = await papers();
      const filtered = list.filter(p => [p.title, p.filename, p.author].some(x => String(x || '').toLocaleLowerCase().includes(term)));
      if (!filtered.length) {
        choices.textContent = '没有找到论文。';
        return;
      }
      for (const paper of filtered) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('role', 'option');
        button.textContent = (paper.title || paper.filename) + (paper.version_label ? ' · ' + paper.version_label : '') + ' · ' + paper.page_count + ' 页';
        button.onclick = () => {
          const max = Number(paper.page_count) || 1;
          const pageValue = Number($('paperPage').value);
          const page = pageValue > 0 ? Math.min(max, Math.trunc(pageValue)) : 0;
          $('paperPicker').close();
          appendLink(paper, page);
        };
        choices.append(button);
      }
    } catch (error) {
      choices.textContent = error.message;
    }
  }
  function openPicker() {
    const selection = window.getSelection();
    linkSelection = selection && selection.rangeCount && editor.contains(selection.anchorNode)
      ? selection.getRangeAt(0).cloneRange()
      : null;
    $('paperPage').value = '';
    $('paperSearch').value = '';
    renderPaperChoices();
    $('paperPicker').showModal();
    $('paperSearch').focus();
  }
  function fileStem() {
    const value = String(title.value || '未命名笔记').trim() || '未命名笔记';
    return value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 100);
  }
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function absoluteNoteLink(href) {
    try { return new URL(href, location.origin).href; }
    catch { return href || ''; }
  }
  function markdownInline(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName;
    const content = [...node.childNodes].map(markdownInline).join('');
    if (tag === 'BR') return '\n';
    if (tag === 'IMG') return '![' + String(node.alt || '笔记图片').replace(/\]/g, '\\]') + '](' + (node.src || '') + ')';
    if (tag === 'A') return '[' + (content || node.href) + '](' + absoluteNoteLink(node.getAttribute('href')) + ')';
    if (tag === 'STRONG' || tag === 'B') return '**' + content + '**';
    if (tag === 'EM' || tag === 'I') return '*' + content + '*';
    if (tag === 'U') return '<u>' + content + '</u>';
    if (tag === 'S' || tag === 'DEL') return '~~' + content + '~~';
    return content;
  }
  function markdownBlocks(root) {
    const output = [];
    for (const node of [...root.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.nodeValue.trim();
        if (text) output.push(text);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.tagName;
      if (tag === 'UL' || tag === 'OL') {
        const entries = [...node.children].filter(item => item.tagName === 'LI').map((item, index) =>
          (tag === 'OL' ? (index + 1) + '. ' : '- ') + markdownInline(item).trim());
        if (entries.length) output.push(entries.join('\n'));
      } else if (tag === 'BLOCKQUOTE') {
        output.push(markdownInline(node).trim().split('\n').map(line => '> ' + line).join('\n'));
      } else if (tag === 'DIV' && [...node.children].some(child => /^(P|DIV|UL|OL|H1|H2|H3|BLOCKQUOTE)$/.test(child.tagName))) {
        output.push(...markdownBlocks(node));
      } else {
        const content = markdownInline(node).trim();
        if (!content) continue;
        const prefix = {H1:'# ',H2:'## ',H3:'### ' }[tag] || '';
        output.push(prefix + content);
      }
    }
    return output.filter(Boolean);
  }
  function toMarkdown() {
    const heading = String(title.value || '未命名笔记').trim() || '未命名笔记';
    const blocks = markdownBlocks(editor);
    return '# ' + heading + (blocks.length ? '\n\n' + blocks.join('\n\n') : '') + '\n';
  }
  function wordColor(value) {
    const hex = String(value || '').match(/^#?([\da-f]{6})$/i);
    if (hex) return hex[1].toUpperCase();
    const rgb = String(value || '').match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
    return rgb ? rgb.slice(1).map(part => Number(part).toString(16).padStart(2, '0')).join('').toUpperCase() : '';
  }
  async function wordImageRun(imageNode) {
    const source = imageNode.src || '';
    if (!source.startsWith('data:image/')) return new window.docx.TextRun({text: imageNode.alt || '[图片未嵌入]'});
    const image = new Image();
    image.src = source;
    await image.decode();
    const maxWidth = 540, scale = Math.min(1, maxWidth / Math.max(1, image.naturalWidth));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return new window.docx.TextRun({text: imageNode.alt || '[图片未嵌入]'});
    const data = new Uint8Array(await blob.arrayBuffer());
    return new window.docx.ImageRun({data, transformation:{width:canvas.width,height:canvas.height}});
  }
  async function wordInlineRuns(node, inherited = {}) {
    const docx = window.docx;
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.nodeValue) return [];
      return [new docx.TextRun({text:node.nodeValue, ...inherited})];
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return [];
    const tag = node.tagName;
    if (tag === 'BR') return [new docx.TextRun({text:'\n', ...inherited})];
    if (tag === 'IMG') {
      try { return [await wordImageRun(node)]; }
      catch { return [new docx.TextRun({text:node.alt || '[图片未能导出]'})]; }
    }
    const style = node.style || {};
    const color = wordColor(style.color);
    const highlight = style.backgroundColor && !['transparent','rgba(0, 0, 0, 0)'].includes(style.backgroundColor)
      ? 'yellow' : '';
    const size = Number.parseFloat(style.fontSize);
    const flags = {
      ...inherited,
      ...(tag === 'B' || tag === 'STRONG' ? {bold:true} : {}),
      ...(tag === 'I' || tag === 'EM' ? {italics:true} : {}),
      ...(tag === 'U' ? {underline:{}} : {}),
      ...(tag === 'S' || tag === 'DEL' ? {strike:true} : {}),
      ...(color ? {color} : {}),
      ...(highlight ? {highlight} : {}),
      ...(Number.isFinite(size) ? {size:Math.round(size * 1.5)} : {}),
    };
    const children = [];
    for (const child of [...node.childNodes]) children.push(...await wordInlineRuns(child, flags));
    if (tag === 'A' && node.getAttribute('href')) {
      return [new docx.ExternalHyperlink({link:absoluteNoteLink(node.getAttribute('href')),children})];
    }
    return children;
  }
  async function wordBlocks(root, output = []) {
    const docx = window.docx;
    for (const node of [...root.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.nodeValue.trim()) output.push(new docx.Paragraph({children:[new docx.TextRun(node.nodeValue.trim())]}));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.tagName;
      if (tag === 'UL' || tag === 'OL') {
        const items = [...node.children].filter(item => item.tagName === 'LI');
        for (let index = 0; index < items.length; index++) {
          const marker = tag === 'OL' ? (index + 1) + '. ' : '• ';
          output.push(new docx.Paragraph({children:[new docx.TextRun({text:marker,bold:true}), ...await wordInlineRuns(items[index])],indent:{left:360},spacing:{after:100}}));
        }
        continue;
      }
      if (tag === 'DIV' && [...node.children].some(child => /^(P|DIV|UL|OL|H1|H2|H3|BLOCKQUOTE)$/.test(child.tagName))) {
        await wordBlocks(node, output);
        continue;
      }
      const runs = await wordInlineRuns(node);
      if (!runs.length) continue;
      const heading = {H1:docx.HeadingLevel.HEADING_1,H2:docx.HeadingLevel.HEADING_2,H3:docx.HeadingLevel.HEADING_3}[tag];
      const options = {children:runs,spacing:{after:150}};
      if (heading) options.heading = heading;
      if (tag === 'BLOCKQUOTE') options.indent = {left:560};
      const align = node.style?.textAlign;
      if (align === 'center') options.alignment = docx.AlignmentType.CENTER;
      else if (align === 'right') options.alignment = docx.AlignmentType.RIGHT;
      output.push(new docx.Paragraph(options));
    }
    return output;
  }
  async function exportWord() {
    if (!window.docx?.Document || !window.docx?.Packer) throw new Error('Word 导出组件尚未加载，请刷新页面重试。');
    const docx = window.docx;
    const children = [new docx.Paragraph({text:String(title.value || '未命名笔记').trim() || '未命名笔记',heading:docx.HeadingLevel.TITLE,spacing:{after:240}})];
    await wordBlocks(editor, children);
    const documentFile = new docx.Document({sections:[{properties:{page:{margin:{top:900,right:1000,bottom:900,left:1000}}},children}]});
    const blob = await docx.Packer.toBlob(documentFile);
    downloadBlob(blob, fileStem() + '.docx');
  }
  async function exportNote(format) {
    await flushSave();
    if (format === 'pdf') {
      const previous = document.title;
      document.title = fileStem();
      window.print();
      setTimeout(() => { document.title = previous; }, 1000);
      return;
    }
    if (format === 'md') {
      downloadBlob(new Blob([toMarkdown()],{type:'text/markdown;charset=utf-8'}),fileStem()+'.md');
      return;
    }
    if (format === 'docx') {
      try { await exportWord(); }
      catch (error) { $('saveState').textContent = error.message || 'Word 文件导出失败'; }
    }
  }
  document.querySelectorAll('[data-command]').forEach(button => button.onclick = () => command(button.dataset.command));
  $('fontSize').onchange = () => {
    editor.focus();
    pendingHistoryBoundary = true;
    document.execCommand('fontSize', false, '7');
    editor.querySelectorAll('font[size="7"]').forEach(node => {
      node.removeAttribute('size');
      node.style.fontSize = $('fontSize').value;
    });
    scheduleSave();
  };
  $('textColor').oninput = () => command('foreColor', $('textColor').value);
  $('highlightText').onclick = () => command('hiliteColor', '#fff19a');
  $('addLink').onclick = openPicker;
  $('paperSearch').oninput = renderPaperChoices;
  $('insertCurrentPaper').onclick = async () => {
    try {
      const paper = (await papers()).find(item => item.paper_id === params.get('paper'));
      if (!paper) {
        $('saveState').textContent = '这篇论文尚未出现在当前论文库中';
        return;
      }
      const page = Number(params.get('page')) || 0;
      appendLink(paper, page);
      $('saveState').textContent = '已插入论文链接' + (page ? '，并定位到第 ' + page + ' 页' : '');
    } catch (error) {
      $('saveState').textContent = error.message;
    }
  };
  if (params.has('paper')) $('insertCurrentPaper').hidden = false;
  $('imageFile').onchange = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if (!['image/png','image/jpeg','image/webp'].includes(file.type)) { alert('目前支持 PNG、JPEG、WebP 图片。'); return; }
    if (file.size > 5 * 1024 * 1024) { alert('图片不能超过 5 MB。'); return; }
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const image = document.createElement('img');
    image.src = data;
    image.alt = '笔记图片';
    editor.focus();
    pendingHistoryBoundary = true;
    document.execCommand('insertHTML', false, image.outerHTML);
    scheduleSave();
  };
  editor.addEventListener('input', () => scheduleSave());
  editor.addEventListener('focus', () => { lastEditTarget = editor; });
  editor.addEventListener('click', async event => {
    const anchor = event.target.closest('a[href^="/reader/"]');
    if (!anchor || !editor.contains(anchor)) return;
    const target = new URL(anchor.href, location.origin);
    const match = target.pathname.match(/^\/reader\/([\w-]+)$/);
    if (!match || target.origin !== location.origin) return;
    event.preventDefault();
    await flushSave();
    const page = Number(target.searchParams.get('page')) || 1;
    const query = new URLSearchParams({ mode: 'note-paper', paper: match[1], page: String(page), note: currentId,
      return: '/notes?id=' + encodeURIComponent(currentId) });
    location.assign('/workbench?' + query);
  });
  title.addEventListener('input', () => scheduleSave());
  title.addEventListener('focus', () => { lastEditTarget = title; });
  editor.addEventListener('paste', event => {
    const file = [...(event.clipboardData?.items || [])].find(item => item.type.startsWith('image/'))?.getAsFile();
    if (!file) {
      const html = event.clipboardData?.getData('text/html');
      if (html) {
        event.preventDefault();
        pendingHistoryBoundary = true;
        document.execCommand('insertHTML', false, cleanHtml(html));
        scheduleSave();
      }
      return;
    }
    event.preventDefault();
    if (!['image/png','image/jpeg','image/webp'].includes(file.type)) { alert('目前支持 PNG、JPEG、WebP 图片。'); return; }
    if (file.size > 5 * 1024 * 1024) { alert('图片不能超过 5 MB。'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const image = document.createElement('img');
      image.src = reader.result;
      image.alt = '笔记图片';
      editor.focus();
      pendingHistoryBoundary = true;
      document.execCommand('insertHTML', false, image.outerHTML);
      scheduleSave();
    };
    reader.readAsDataURL(file);
  });
  $('undoNote').addEventListener('mousedown', event => event.preventDefault());
  $('saveNote').addEventListener('mousedown', event => event.preventDefault());
  $('undoNote').onclick = undoLastEdit;
  $('saveNote').onclick = () => flushSave(true);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSave(); });
  window.addEventListener('pagehide', () => { flushSave(); });
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      flushSave(true);
      return;
    }
    const editingNote = event.target === title || event.target === editor || editor.contains(event.target);
    if (editingNote && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey) {
      event.preventDefault();
      undoLastEdit();
    }
  });
  $('newNote').onclick = createNote;
  $('openNoteWorkbench').onclick = async () => {
    try {
      if (!currentId) await createNote();
      await flushSave();
      const query = new URLSearchParams({
        mode: 'note-paper',
        note: currentId,
        return: '/notes?id=' + encodeURIComponent(currentId),
      });
      location.assign('/workbench?' + query);
    } catch {
      $('saveState').textContent = '笔记保存失败，暂时无法打开并排工作区';
    }
  };
  const exportToggle = $('exportMenuToggle'), exportMenu = $('noteExportMenu');
  exportToggle.onclick = () => {
    const open = exportMenu.hidden;
    exportMenu.hidden = !open;
    exportToggle.setAttribute('aria-expanded',String(open));
    if (open) exportMenu.querySelector('[role="menuitem"]:not(:disabled)')?.focus();
  };
  exportMenu.querySelectorAll('[data-export-format]').forEach(button => button.onclick = async () => {
    exportMenu.hidden = true;
    exportToggle.setAttribute('aria-expanded','false');
    await exportNote(button.dataset.exportFormat);
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('.note-export')) {
      exportMenu.hidden = true;
      exportToggle.setAttribute('aria-expanded','false');
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !exportMenu.hidden) {
      exportMenu.hidden = true;
      exportToggle.setAttribute('aria-expanded','false');
      exportToggle.focus();
    }
  });
  $('deleteNote').onclick = async () => {
    if (!currentId || !confirm('删除这篇笔记及其内容？此操作无法撤销。不会删除论文库中的 PDF。')) return;
    clearTimeout(saveTimer);
    const deletedId = currentId;
    try {
      await tx('readwrite', store => store.delete(deletedId));
      currentId = '';
      savedSnapshot = '';
      title.value = '';
      editor.innerHTML = '';
      resetHistory();
      updateNoteUrl('');
      await renderList();
      const records = await tx('readonly', store => store.getAll());
      if (records.length) {
        records.sort((a, b) => b.updatedAt - a.updatedAt);
        await openNote(records[0].id);
        $('saveState').textContent = '已删除该笔记';
      } else {
        setEditorActive(false);
        $('saveState').textContent = '笔记已删除，可点击“新建笔记”继续记录';
      }
    } catch {
      $('saveState').textContent = '删除失败，请稍后重试';
    }
  };
  (async () => {
    try {
      db = await openDb();
      await renderList();
      const records = await tx('readonly', store => store.getAll());
      const noteImportId = params.get('noteImport');
      let importedNote = false;
      if (noteImportId) {
        const storageKey = 'tracescholar.noteImport.' + noteImportId;
        const raw = localStorage.getItem(storageKey);
        localStorage.removeItem(storageKey);
        if (raw) {
          try { await importNote(JSON.parse(raw)); importedNote = true; }
          catch { $('saveState').textContent = '独立笔记生成失败，请返回综述页面重试'; }
        }
        const url = new URL(location.href);
        url.searchParams.delete('noteImport');
        history.replaceState(null, '', url);
      }
      if (!importedNote) {
        const requested = params.get('id');
        if (requested && records.some(note => note.id === requested)) await openNote(requested);
        else if (!requested && localStorage.getItem('tracescholar-last-note') && records.some(note => note.id === localStorage.getItem('tracescholar-last-note'))) await openNote(localStorage.getItem('tracescholar-last-note'));
        else if (records.length) await openNote(records.sort((a, b) => b.updatedAt - a.updatedAt)[0].id);
        else await createNote();
      }
      const transferId = params.get('overviewImport');
      if (transferId) {
        const storageKey = 'tracescholar.quickOverviewNote.' + transferId;
        const raw = localStorage.getItem(storageKey);
        localStorage.removeItem(storageKey);
        if (raw) {
          try { await appendOverviewModule(JSON.parse(raw)); }
          catch { $('saveState').textContent = '模块没有导入成功，请返回论文页重试'; }
        }
        const url = new URL(location.href);
        url.searchParams.delete('overviewImport');
        history.replaceState(null, '', url);
      }
    } catch {
      $('saveState').textContent = '浏览器不支持本地笔记存储';
    }
  })();
})();
