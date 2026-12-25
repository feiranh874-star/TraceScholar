(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const dbName = 'tracescholar-notes-v1', storeName = 'notes';
  const params = new URLSearchParams(location.search);
  let db, currentId = '', saveTimer, paperItems = [], linkSelection = null;
  const editor = $('noteEditor'), title = $('noteTitle');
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
  async function save() {
    if (!currentId) return;
    const record = { id: currentId, title: title.value.trim() || '未命名笔记', html: cleanHtml(editor.innerHTML), updatedAt: Date.now() };
    try {
      await tx('readwrite', store => store.put(record));
      $('saveState').textContent = '已保存到此浏览器';
      await renderList();
    } catch {
      $('saveState').textContent = '保存失败，请检查浏览器存储空间';
    }
  }
  window.TraceNotes = { save };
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
    $('saveState').textContent = '正在保存…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 450);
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
    await save();
    const note = await tx('readonly', store => store.get(id));
    if (!note) return;
    currentId = id;
    setEditorActive(true);
    title.value = note.title;
    editor.innerHTML = cleanHtml(note.html);
    await renderList();
    updateNoteUrl(id);
    localStorage.setItem('tracescholar-last-note', id);
  }
  async function createNote() {
    await save();
    const id = crypto.randomUUID();
    currentId = id;
    setEditorActive(true);
    title.value = '';
    editor.innerHTML = '';
    await tx('readwrite', store => store.put({ id, title: '未命名笔记', html: '', updatedAt: Date.now() }));
    await renderList();
    updateNoteUrl(id);
    title.focus();
    scheduleSave();
  }
  async function importNote(payload) {
    if (!payload || typeof payload.html !== 'string') return;
    await save();
    const id = crypto.randomUUID();
    currentId = id;
    setEditorActive(true);
    title.value = String(payload.title || '导入笔记').slice(0, 120);
    editor.innerHTML = cleanHtml(payload.html);
    await tx('readwrite', store => store.put({ id, title: title.value, html: editor.innerHTML, updatedAt: Date.now() }));
    await renderList();
    updateNoteUrl(id);
    $('saveState').textContent = '已生成独立笔记';
  }
  function command(name, value) {
    editor.focus();
    if (name === 'foreColor' || name === 'hiliteColor') document.execCommand('styleWithCSS', false, true);
    document.execCommand(name, false, value);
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
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const trailingSpace = document.createTextNode(' ');
    const insertion = document.createDocumentFragment();
    insertion.append(anchor, trailingSpace);
    range.insertNode(insertion);
    range.setStartAfter(trailingSpace);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    linkSelection = null;
    scheduleSave();
  }
  async function appendOverviewModule(payload) {
    if (!payload || typeof payload.topic !== 'string' || typeof payload.explanation !== 'string') return;
    await save();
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
    editor.append(section);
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
  document.querySelectorAll('[data-command]').forEach(button => button.onclick = () => command(button.dataset.command));
  $('fontSize').onchange = () => {
    editor.focus();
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
    document.execCommand('insertHTML', false, image.outerHTML);
    scheduleSave();
  };
  editor.addEventListener('input', scheduleSave);
  editor.addEventListener('click', async event => {
    const anchor = event.target.closest('a[href^="/reader/"]');
    if (!anchor || !editor.contains(anchor)) return;
    const target = new URL(anchor.href, location.origin);
    const match = target.pathname.match(/^\/reader\/([\w-]+)$/);
    if (!match || target.origin !== location.origin) return;
    event.preventDefault();
    await save();
    const page = Number(target.searchParams.get('page')) || 1;
    const query = new URLSearchParams({ mode: 'note-paper', paper: match[1], page: String(page), note: currentId,
      return: '/notes?id=' + encodeURIComponent(currentId) });
    location.assign('/workbench?' + query);
  });
  title.addEventListener('input', scheduleSave);
  editor.addEventListener('blur', () => { clearTimeout(saveTimer); save(); });
  title.addEventListener('blur', () => { clearTimeout(saveTimer); save(); });
  editor.addEventListener('paste', event => {
    const file = [...(event.clipboardData?.items || [])].find(item => item.type.startsWith('image/'))?.getAsFile();
    if (!file) {
      const html = event.clipboardData?.getData('text/html');
      if (html) {
        event.preventDefault();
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
      document.execCommand('insertHTML', false, image.outerHTML);
      scheduleSave();
    };
    reader.readAsDataURL(file);
  });
  $('newNote').onclick = createNote;
  $('exportPdf').onclick = () => save().then(() => window.print());
  $('deleteNote').onclick = async () => {
    if (!currentId || !confirm('删除这篇笔记及其内容？此操作无法撤销。不会删除论文库中的 PDF。')) return;
    clearTimeout(saveTimer);
    const deletedId = currentId;
    await save();
    try {
      await tx('readwrite', store => store.delete(deletedId));
      currentId = '';
      title.value = '';
      editor.innerHTML = '';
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
