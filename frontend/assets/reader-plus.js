(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const paperId = location.pathname.split('/').filter(Boolean)[1];
  const entryPage = Number(new URLSearchParams(location.search).get('page')) || 1;
  let references = [], returnPage = entryPage, loadId = 0, hoverTimer, hideTimer, lookupBusy = false, lookupRequest = 0, currentPdfCitationLabels = [];
  const cache = new Map(), popover = el('citationPopover');

  async function request(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      throw new Error(d.detail || '请求未完成');
    }
    return r.json();
  }
  async function post(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
    const data = await r.json().catch(() => ({}));
    return { response: r, data };
  }
  function currentPage() { return Number(el('pageNumber').value) || 1; }
  function gotoPage(page) {
    el('pageNumber').value = page;
    el('pageNumber').dispatchEvent(new Event('change', { bubbles: true }));
  }
  function highlight(boxes, width, height) {
    el('sourceHighlights').replaceChildren();
    if (!width || !height) return;
    for (const b of boxes) {
      if (b.length !== 4 || b.some(n => !Number.isFinite(n))) continue;
      const mark = document.createElement('span');
      mark.className = 'source-highlight';
      Object.assign(mark.style, { left: b[0] / width * 100 + '%', top: b[1] / height * 100 + '%', width: (b[2] - b[0]) / width * 100 + '%', height: (b[3] - b[1]) / height * 100 + '%' });
      el('sourceHighlights').append(mark);
    }
  }
  async function locateQuote(quote) {
    const page = currentPage(), id = loadId;
    try {
      const r = await request('/api/papers/' + paperId + '/positions/' + page + '?q=' + encodeURIComponent(quote.slice(0, 200)));
      if (id === loadId) highlight(r.boxes, r.width, r.height);
    } catch {}
  }
  function showReferences(label) {
    for (const item of el('readerReferenceItems').children) item.classList.toggle('is-selected', item.dataset.label === label);
    el('readerReferences').querySelector('details').open = true;
    const target = Array.from(el('readerReferenceItems').children).find(c => c.dataset.label === label);
    (target || el('readerReferences')).scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function placePopover() {
    popover.style.left = '50%';
    popover.style.top = '50%';
    popover.style.transform = 'translate(-50%, -50%)';
  }
  function hidePopoverSoon() {
    clearTimeout(hideTimer);
    if (lookupBusy || dragState) return;
    hideTimer = setTimeout(() => { popover.hidden = true; }, 420);
  }
  function popoverTitle(text) {
    let n = popover.querySelector('.citation-popover-title');
    if (!n) {
      n = document.createElement('h3');
      n.className = 'citation-popover-title';
      popover.querySelector('.citation-popover-header')?.prepend(n);
    }
    n.textContent = text || '未能可靠提取论文题名';
  }
  function popoverText(text, cls) {
    if (!text) return;
    const p = document.createElement('p');
    p.className = cls || '';
    p.textContent = text;
    popover.append(p);
  }
  function addCloseButton() {
    const header = document.createElement('div');
    header.className = 'citation-popover-header';
    header.setAttribute('aria-label', '拖动引用信息窗口');
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭';
    close.className = 'citation-close';
    close.onclick = () => { popover.hidden = true; };
    header.append(close);
    popover.prepend(header);
  }
  async function importArxiv(item, select, button, status) {
    button.disabled = true;
    status.textContent = '正在下载并解析预印本…';
    try {
      const { response, data } = await post('/api/library/import', {
        arxiv_id: item.arxiv_id, collection_id: select.value || '',
        conflict_action: button.dataset.keep ? 'keep_both' : 'ask'
      });
      if (response.status === 409 && data.conflict) {
        button.dataset.keep = '1';
        button.textContent = '保留两个版本';
        status.textContent = '论文库里已有相似记录。再次点击可将此版本也导入。';
        button.disabled = false;
        return;
      }
      if (!response.ok) throw new Error(data.detail || '导入失败');
      status.textContent = (data.duplicate ? '论文已在库中' : '已下载并导入') + (select.value ? '，同时收进所选收藏夹' : '');
      button.textContent = '已完成';
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  }
  async function lookupCitation(button, label) {
    const reference = references.find(r => r.label === label);
    if (!reference) return;
    const requestId = ++lookupRequest;
    button.disabled = true;
    lookupBusy = true;
    clearTimeout(hideTimer);
    popoverText('正在核对 arXiv 记录…', 'citation-status');
    try {
      let info = cache.get(label);
      if (!info) {
        const result = await post('/api/library/reference-discovery', { reference: reference.text });
        if (!result.response.ok) throw new Error(result.data.detail || '引用查询失败');
        info = result.data;
        cache.set(label, info);
      }
      if (requestId !== lookupRequest) return;
      popover.replaceChildren();
      addCloseButton();
      popoverTitle(info.item?.title || info.title_guess);
      if (info.status === 'found' && info.item) {
        popoverText('来源：arXiv · ' + info.item.arxiv_id, 'citation-meta');
        if (info.item.journal_ref) popoverText('可能的期刊/会议：' + info.item.journal_ref, 'citation-meta');
        popoverText('作者：' + (info.item.authors || []).slice(0, 5).join('、') + ((info.item.authors || []).length > 5 ? ' 等' : ''), 'citation-meta');
        popoverText(info.notice, 'citation-status');
        const select = document.createElement('select');
        const first = document.createElement('option');
        first.value = '';
        first.textContent = '只加入论文库';
        select.append(first);
        try {
          const collections = await request('/api/library/collections');
          for (const collection of collections.items || []) {
            const option = document.createElement('option');
            option.value = collection.id;
            option.textContent = '加入收藏夹：' + collection.name;
            select.append(option);
          }
        } catch {}
        const download = document.createElement('button');
        download.type = 'button';
        download.className = 'primary-button';
        download.textContent = '下载 arXiv 预印本';
        const status = document.createElement('p');
        status.className = 'citation-status';
        download.onclick = () => importArxiv(info.item, select, download, status);
        popover.append(select, download, status);
      } else {
        if (info.status === 'crossref_found' && info.item) {
          popoverText('没有确认到 arXiv 预印本', 'citation-status');
          const venue = [info.item.venue, info.item.publisher].filter(Boolean).join(' · ');
          if (venue) popoverText('可能的期刊/出版方：' + venue, 'citation-meta');
          if (info.item.year) popoverText('出版年份：' + info.item.year, 'citation-meta');
          if (info.item.doi) popoverText('DOI：' + info.item.doi, 'citation-meta');
        }
        popoverText(info.notice || '未能确认 arXiv 预印本。', 'citation-status');
        for (const clue of info.source_clues || []) popoverText('出处线索：' + clue.name + '（' + clue.basis + '）', 'citation-meta');
        for (const place of (info.suggested_places || []).slice(0, 3)) popoverText('可尝试：' + place, 'citation-meta');
        popoverText('若检索不到，可能是引用文字或 OCR 有误，不能据此认定论文不存在。', 'citation-status');
      }
      placePopover();
    } catch (error) {
      if (requestId === lookupRequest) {
        popover.replaceChildren();
        addCloseButton();
        popoverTitle('引用查询未完成');
        popoverText(error.message, 'citation-status');
      }
    } finally {
      button.disabled = false;
      if (requestId === lookupRequest) lookupBusy = false;
    }
  }
  function showCitation(button, label, query = false) {
    lookupRequest++;
    lookupBusy = false;
    clearTimeout(hideTimer);
    popover.replaceChildren();
    popover.hidden = false;
    placePopover();
    const reference = references.find(r => r.label === label);
    const hint = reference?.lookup || {};
    addCloseButton();
    popoverTitle(hint.title || reference?.text);
    for (const clue of (hint.source_clues || []).slice(0, 2)) {
      popoverText('出处线索：' + clue.name + '（' + clue.basis + '）', 'citation-meta');
    }
    if (hint.identifiers?.length) popoverText(hint.identifiers.map(i => i.kind + '：' + i.value).join(' · '), 'citation-meta');
    popoverText(hint.notice || '题名和出版来源是根据参考文献条目推测的，请核对原文。', 'citation-status');
    const locate = document.createElement('button');
    locate.type = 'button';
    locate.textContent = '定位参考文献原文';
    locate.onclick = () => { returnPage = currentPage(); showReferences(label); };
    popover.append(locate);
    const queryButton = document.createElement('button');
    queryButton.type = 'button';
    queryButton.textContent = '查询 arXiv 预印本';
    queryButton.onclick = () => lookupCitation(queryButton, label);
    popover.append(queryButton);
    if (query) lookupCitation(queryButton, label);
  }
  function addCitationButton(frag, label) {
    const button = document.createElement('button');
    button.className = 'reader-citation';
    button.textContent = label;
    button.dataset.label = label;
    button.title = '悬浮查看题名和出处，点击查询 arXiv';
    button.onclick = () => { returnPage = currentPage(); showCitation(button, label, true); };
    button.addEventListener('pointerenter', () => {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => showCitation(button, label), 250);
    });
    button.addEventListener('pointerleave', () => { clearTimeout(hoverTimer); hidePopoverSoon(); });
    frag.append(button);
  }
  function decorateCitations() {
    const root = el('pageText');
    if (root.querySelector('.reader-citation')) return;
    const text = root.textContent;
    if (!text || !references.length || text.startsWith('正在')) return;
    const frag = document.createDocumentFragment();
    const pattern = /\[(\d{1,4}(?:\s*[,，–-]\s*\d{1,4})*)\]/g;
    let offset = 0, match;
    while ((match = pattern.exec(text))) {
      frag.append(document.createTextNode(text.slice(offset, match.index)));
      const whole = match[0], inside = match[1], nums = [...inside.matchAll(/\d+/g)];
      frag.append(document.createTextNode('['));
      let innerOffset = 0;
      for (const n of nums) {
        frag.append(document.createTextNode(inside.slice(innerOffset, n.index)));
        addCitationButton(frag, n[0]);
        innerOffset = n.index + n[0].length;
      }
      frag.append(document.createTextNode(inside.slice(innerOffset) + ']'));
      offset = match.index + whole.length;
    }
    frag.append(document.createTextNode(text.slice(offset)));
    root.replaceChildren(frag);
  }
  function currentCitationLabels() {
    const text = el('pageText').textContent || '';
    if (!text || text.startsWith('正在')) return [];
    const labels = new Set(currentPdfCitationLabels), pattern = /\[(\d{1,4}(?:\s*[,，–-]\s*\d{1,4})*)\]/g;
    let match;
    while ((match = pattern.exec(text))) for (const number of match[1].match(/\d+/g) || []) labels.add(number);
    return [...labels];
  }
  function renderCurrentPageReferences() {
    const container = el('currentPageReferenceItems'), status = el('currentPageCitationStatus');
    if (!container || !status) return;
    container.replaceChildren();
    const labels = currentCitationLabels(), items = labels.map(label => references.find(ref => ref.label === label)).filter(Boolean);
    if (!items.length) {
      status.textContent = '本页暂未检测到可对应的编号引用。扫描页请先完成 OCR。';
      return;
    }
    status.textContent = '本页检测到 '+items.length+' 条引用';
    for (const ref of items) {
      const card = document.createElement('article'), text = document.createElement('p'), actions = document.createElement('div');
      card.className = 'reader-current-reference';
      text.textContent = '[' + ref.label + '] ' + ref.text;
      actions.className = 'reader-reference-actions';
      const lookup = document.createElement('button');
      lookup.type = 'button'; lookup.textContent = '查询并获取 arXiv'; lookup.className = 'primary-button';
      lookup.onclick = () => { returnPage = currentPage(); showCitation(lookup,ref.label,true); };
      const original = document.createElement('button');
      original.type = 'button'; original.textContent = '查看参考文献原文';
      original.onclick = () => { returnPage = currentPage(); gotoPage(ref.page); };
      actions.append(lookup,original); card.append(text,actions); container.append(card);
    }
  }
  async function decoratePdfCitations(page) {
    const layer = el('citationLayer');
    layer.replaceChildren();
    currentPdfCitationLabels = [];
    const id = ++loadId;
    try {
      const result = await request('/api/papers/' + paperId + '/citation-boxes/' + page);
      if (page !== currentPage() || id !== loadId) return;
      currentPdfCitationLabels = (result.items || []).map(item => String(item.label));
      for (const item of result.items || []) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'pdf-citation';
        button.textContent = item.label;
        button.title = '引用 [' + item.label + '] · 悬浮查看题名';
        const [x0, y0, x1, y1] = item.box;
        Object.assign(button.style, { left: (x0 / result.width * 100) + '%', top: (y0 / result.height * 100) + '%', width: Math.max(0.4, (x1-x0)/result.width*100) + '%', height: Math.max(0.6, (y1-y0)/result.height*100) + '%' });
        button.addEventListener('pointerenter', () => {
          clearTimeout(hoverTimer);
          hoverTimer = setTimeout(() => showCitation(button, item.label), 250);
        });
        button.addEventListener('pointerleave', () => { clearTimeout(hoverTimer); hidePopoverSoon(); });
        button.onclick = () => { returnPage = currentPage(); showCitation(button, item.label, true); };
        layer.append(button);
      }
      renderCurrentPageReferences();
    } catch {
      layer.replaceChildren();
    }
  }
  async function loadRepositories() {
    const panel = el('codeResults'), button = el('findCode');
    button.disabled = true;
    panel.hidden = false;
    panel.textContent = '正在检查论文原文中明确列出的源码仓库链接…';
    try {
      const result = await request('/api/papers/' + paperId + '/repositories');
      panel.replaceChildren();
      if (!result.items?.length) {
        panel.textContent = '没有从论文文字或 PDF 链接中提取到明确的代码仓库地址。系统不会根据题名猜测仓库，避免链接到错误项目。';
      } else {
        const p = document.createElement('p');
        p.textContent = '以下链接明确出现在论文中，仍建议核对作者、仓库和对应论文版本。';
        panel.append(p);
        for (const item of result.items) {
          const row = document.createElement('article'), link = document.createElement('a'), page = document.createElement('span');
          link.href = item.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = item.url;
          page.textContent = ' · 论文第 ' + item.page + ' 页';
          row.append(link, page);
          panel.append(row);
        }
      }
    } catch (error) {
      panel.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }
  function changedPage() {
    const page = currentPage(), q = new URLSearchParams(location.search);
    el('originalPdfLink').href = '/api/papers/' + paperId + '/source.pdf#page=' + page;
    el('sourceHighlights').replaceChildren();
    decoratePdfCitations(page);
    renderCurrentPageReferences();
    if (page === entryPage && q.get('highlight')) locateQuote(q.get('highlight'));
    const box = (q.get('bbox') || '').split(',').map(Number);
    if (page === entryPage && box.length === 4 && !box.some(v => !Number.isFinite(v))) {
      request('/api/papers/' + paperId + '/positions/' + page + '?q=' + encodeURIComponent(' '))
        .then(r => { if (page === currentPage()) highlight([box], r.width, r.height); }).catch(() => {});
    }
  }
  async function runOverview() {
    const panel = el('quickOverview'), status = el('quickOverviewStatus'), results = el('quickOverviewResults');
    panel.hidden = false;
    status.textContent = '正在从论文正文提取证据并生成速读…';
    results.replaceChildren();
    try {
      const { response, data } = await post('/api/papers/' + paperId + '/quick-overview', {});
      if (!response.ok) throw new Error(data.detail || '速读失败');
      status.textContent = data.notice;
      for (const item of data.items || []) {
        const card = document.createElement('article');
        card.className = 'quick-overview-item';
        const h = document.createElement('strong'), p = document.createElement('p'), add = document.createElement('button');
        h.textContent = item.topic;
        p.textContent = item.explanation;
        const sources = (item.sources?.length ? item.sources : [item.source]).filter(Boolean);
        for (const source of sources) {
          const quote = document.createElement('blockquote');
          quote.textContent = '原文依据：' + source.quote;
          const verify = document.createElement('button');
          verify.type = 'button';
          verify.className = 'quick-overview-verify';
          verify.textContent = '核对第 ' + source.page + ' 页';
          verify.onclick = () => { gotoPage(source.page); el('readerCanvas').scrollIntoView({ behavior: 'smooth' }); };
          card.append(quote, verify);
        }
        if (!sources.length) {
          const notice = document.createElement('p');
          notice.className = 'quick-overview-source-missing';
          notice.textContent = '本次分析没有找到可核对的原文片段，请结合原文判断。';
          card.append(notice);
        }
        add.type = 'button';
        add.className = 'quick-overview-add-note';
        add.textContent = '添加本模块到笔记';
        add.onclick = () => addOverviewModuleToNotes(item, data.title || el('readerTitle').textContent);
        card.prepend(h, p);
        card.append(add);
        results.append(card);
      }
    } catch (error) { status.textContent = error.message; }
  }
  function addOverviewModuleToNotes(item, paperTitle) {
    const payload = {
      paperId,
      paperTitle: String(paperTitle || '').slice(0, 240),
      topic: String(item.topic || '').slice(0, 60),
      explanation: String(item.explanation || '').slice(0, 2400),
      sources: (item.sources?.length ? item.sources : [item.source]).filter(Boolean).map(source => ({
        paperId: String(source.paper_id || paperId),
        page: Number(source.page) || 1,
        quote: String(source.quote || '').slice(0, 500),
      })),
    };
    if (window.top !== window.self) {
      const rightFrame = window.top.document.getElementById('rightFrame');
      const rightSource = rightFrame?.dataset.current || rightFrame?.getAttribute('src') || '';
      if (rightFrame?.contentWindow && /\/notes(?:\?|$)/.test(rightSource)) {
        rightFrame.contentWindow.postMessage({ type: 'tracescholar:add-overview-module', payload }, location.origin);
        el('quickOverviewStatus').textContent = '已将“' + payload.topic + '”添加到并排笔记。';
        return;
      }
    }
    const transferId = crypto.randomUUID();
    localStorage.setItem('tracescholar.quickOverviewNote.' + transferId, JSON.stringify(payload));
    const target = '/notes?overviewImport=' + encodeURIComponent(transferId);
    const opened = window.open(target, '_blank');
    if (!opened) {
      window.location.assign(target);
      return;
    }
    opened.opener = null;
    el('quickOverviewStatus').textContent = '已在新页面添加“' + payload.topic + '”模块到笔记。';
  }
  async function loadFrequentTerms() {
    const status = el('termStatus'), choices = el('termChoices');
    status.textContent = '正在统计正文中的高频术语…';
    choices.replaceChildren();
    try {
      const response = await fetch('/api/papers/' + paperId + '/frequent-terms', {cache:'no-store'});
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || '术语提取失败');
      status.textContent = data.notice;
      for (const item of data.terms || []) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'reader-term-choice';
        button.textContent = item.term;
        button.title = '出现 ' + item.frequency + ' 次 · 页码：' + item.pages.join('、');
        button.onclick = () => explainFrequentTerm(item, button);
        choices.append(button);
      }
      if (!data.terms?.length) choices.textContent = '暂未找到有明确全称的缩写。';
    } catch (error) { status.textContent = error.message; }
  }
  async function explainFrequentTerm(item, button) {
    const term = item.term, label = item.label || term;
    const output = el('termExplanation');
    output.textContent = '正在核对“' + term + '”的本文语境和其他论文用法…';
    document.querySelectorAll('.reader-term-choice').forEach(item => item.classList.toggle('is-selected', item === button));
    try {
      const response = await fetch('/api/papers/' + paperId + '/term-explanation', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({term, query:item.query || term, label})});
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || '术语解析失败');
      output.replaceChildren();
      const heading = document.createElement('h3'); heading.textContent = label + ' · 本文与学术用法'; output.append(heading);
      const citations = new Map((data.answer?.citations || []).map(citation => [citation.citation_id, citation]));
      if (data.answer?.answer) {
        const headingText = label + ' · 本文与学术用法';
        const paragraphs = data.answer.answer.split(/\n+/)
          .map(text => text.trim())
          .filter(text => text && !/^#{1,6}\s/.test(text));
        for (const paragraphText of paragraphs) {
          const paragraph = document.createElement('p');
          const segments = paragraphText.split(/(\[E\d+\])/g);
          for (const segment of segments) {
            const citation = citations.get(segment.slice(1, -1));
            if (segment.startsWith('[E') && citation) {
              const link = document.createElement('a');
              link.className = 'reader-term-citation';
              link.href = '/reader/' + encodeURIComponent(citation.source.paper_id) + '?page=' + citation.source.page_start;
              link.target = '_blank';
              link.title = (citation.paper_title || citation.filename) + ' · 第 ' + citation.source.page_start + ' 页';
              link.textContent = segment;
              paragraph.append(link);
            } else {
              paragraph.append(document.createTextNode(segment));
            }
          }
          output.append(paragraph);
        }
      }
      if (!data.answer?.answer) {
        const modelNotice = document.createElement('p'); modelNotice.className = 'reader-term-source';
        modelNotice.textContent = '已找到原文片段。配置文本模型后可生成术语解释。'; output.append(modelNotice);
      }
      const allEvidence = [...data.paper_evidence, ...data.academic_evidence];
      const evidenceIds = new Map(allEvidence.map((evidence, index) => [evidence.evidence_id, 'E' + (index + 1)]));
      if (!data.academic_evidence?.length) {
        const note = document.createElement('p');
        note.append(document.createTextNode('库内现有证据均来自该论文'));
        for (const evidence of data.paper_evidence) {
          const citationId = evidenceIds.get(evidence.evidence_id);
          const link = document.createElement('a');
          link.className = 'reader-term-citation';
          link.href = '/reader/' + encodeURIComponent(evidence.source.paper_id) + '?page=' + evidence.source.page_start;
          link.target = '_blank';
          link.title = (evidence.paper_title || evidence.filename) + ' · 第 ' + evidence.source.page_start + ' 页';
          link.textContent = ' [' + citationId + ']';
          note.append(link);
        }
        note.append(document.createTextNode('；在现有证据中，尚无其他论文使用或讨论 ' + term + ' 的学术用例。'));
        output.append(note);
      }
      if (allEvidence.length) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = '核对原文证据（' + allEvidence.length + ' 条）';
        details.append(summary);
        for (const evidence of allEvidence) {
          const source = document.createElement('blockquote');
          const citationId = evidenceIds.get(evidence.evidence_id);
          source.textContent = '[' + citationId + '] ' + (evidence.paper_title || evidence.filename) + ' · ' + evidence.text;
          details.append(source);
          const link = document.createElement('a');
          link.href = '/reader/' + encodeURIComponent(evidence.source.paper_id) + '?page=' + evidence.source.page_start;
          link.target = '_blank';
          link.textContent = '查看第 ' + evidence.source.page_start + ' 页';
          details.append(link);
        }
        output.append(details);
      }
    } catch (error) { output.textContent = error.message; }
  }
  el('pageText').addEventListener('mouseup', () => {
    const selection = getSelection()?.toString().trim();
    if (selection && selection.length > 2) locateQuote(selection);
  });
  popover.addEventListener('pointerenter', () => clearTimeout(hideTimer));
  popover.addEventListener('pointerleave', hidePopoverSoon);
  el('quickOverviewButton').onclick = runOverview;
  el('loadFrequentTerms').onclick = loadFrequentTerms;
  el('findCode').onclick = loadRepositories;
  const params = new URLSearchParams(location.search);
  const observer = new MutationObserver(() => changedPage());
  observer.observe(el('readerPageLabel'), { childList: true, subtree: true, characterData: true });
  const textObserver = new MutationObserver(() => {
    textObserver.disconnect();
    decorateCitations();
    renderCurrentPageReferences();
    if (!references.length && !el('pageText').textContent.startsWith('正在')) loadReferences();
    textObserver.observe(el('pageText'), { childList: true });
  });
  textObserver.observe(el('pageText'), { childList: true });
  function loadReferences() {
    return request('/api/papers/' + paperId + '/references').then(result => {
      references = result.items;
      el('readerReferenceItems').replaceChildren();
      for (const ref of references) {
        const item = document.createElement('article'), p = document.createElement('p');
        item.className = 'reader-reference-item';
        item.dataset.label = ref.label;
        p.textContent = '[' + ref.label + '] ' + ref.text;
        const open = document.createElement('button'), back = document.createElement('button');
        open.textContent = '查看参考文献原页 ' + ref.page;
        open.onclick = () => gotoPage(ref.page);
        back.textContent = '返回刚才的正文页';
        back.onclick = () => { gotoPage(returnPage); el('readerCanvas').scrollIntoView({ behavior: 'smooth' }); };
        item.append(p, open, back);
        el('readerReferenceItems').append(item);
      }
      if (!references.length) el('readerReferenceItems').textContent = '未抽取到编号条目；可使用章节导航查看 References 原文。';
      decorateCitations();
      renderCurrentPageReferences();
    }).catch(error => { el('readerReferenceItems').textContent = error.message; });
  }
  loadReferences();
  changedPage();
  if (params.get('overview') === '1') setTimeout(runOverview, 650);
})();
