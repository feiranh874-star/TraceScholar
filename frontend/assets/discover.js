(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));

  let arxiv = [];
  let other = [];
  let searchData = null;
  let batchIndex = 0;
  const summaryState = new Map();

  async function api(url, body) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(data.detail || '请求未完成');
    return data;
  }

  async function loadCollections() {
    const response = await fetch('/api/library/collections');
    if (!response.ok) return;
    const data = await response.json();
    for (const collection of data.items || []) {
      const option = document.createElement('option');
      option.value = collection.id;
      option.textContent = collection.name;
      $('collection').append(option);
    }
  }

  function batchSize() { return 5; }
  function currentBatch() {
    const start = batchIndex * batchSize();
    return arxiv.slice(start, start + batchSize());
  }
  function batchControls() {
    if (arxiv.length <= batchSize()) return '';
    const total = Math.ceil(arxiv.length / batchSize());
    return '<div class="discover-batch-controls" aria-label="论文结果分批查看">' +
      '<span>第 ' + (batchIndex + 1) + ' / ' + total + ' 批 · 每批 5 篇</span>' +
      '<button type="button" class="secondary-button" id="changeBatch">换一批</button>' +
      '</div>';
  }

  function renderArxivCard(paper, index) {
    const state = summaryState.get(index) || {};
    const summary = state.showTranslated ? state.translation : paper.summary;
    const label = state.showTranslated ? '原文' : '翻译';
    const disabled = state.loading ? ' disabled' : '';
    const status = state.loading ? '<span class="summary-translate-status">正在翻译摘要…</span>' :
      state.error ? '<span class="summary-translate-status">' + esc(state.error) + '</span>' : '';
    const published = paper.published || '';
    const venueBadge = paper.venue_badge?.label ?
      '<span class="discover-venue-badge" title="根据 arXiv 出版信息线索匹配到 CCF-A 目录。预印本本身不代表已正式录用，请核对出版状态。">' + esc(paper.venue_badge.label) + '</span>' : '';
    return '<article class="discover-card">' +
      '<h3>' + esc(paper.title) + '</h3>' +
      '<p class="discover-meta">' + esc((paper.authors || []).slice(0, 5).join('、')) +
      ((paper.authors || []).length > 5 ? ' 等' : '') + ' · <time class="discover-date"' + (published ? ' datetime="' + esc(published) + '"' : '') + '>' +
      esc(published || '日期待核对') + '</time> · arXiv:' + esc(paper.arxiv_id) + (venueBadge ? ' ' + venueBadge : '') + '</p>' +
      '<p class="discover-summary">' + esc(summary || '暂无摘要') + '</p>' +
      status +
      (paper.journal_ref ? '<p class="discover-meta">出版信息线索：' + esc(paper.journal_ref) + '</p>' : '') +
      '<div class="discover-actions"><a href="' + esc(paper.url || 'https://arxiv.org/abs/'+encodeURIComponent(paper.arxiv_id)) + '" target="_blank" rel="noopener">查看 arXiv 摘要 ↗</a>' +
      '<button class="primary-button" data-import="' + index + '">下载并导入</button>' +
      '<button type="button" class="secondary-button summary-translate-button" data-summary-translate="' + index + '"' + disabled + '>' + label + '</button></div>' +
      '<p class="import-status" data-status="' + index + '"></p></article>';
  }

  function renderResults() {
    if (!searchData) return;
    const visible = currentBatch();
    let html = '<p class="discover-notice">' + esc(searchData.notice) + '<br>本次搜索词：' +
      esc(searchData.search_terms) + '</p>';
    html += '<h2 class="discover-section-title">arXiv 预印本 · ' + arxiv.length + ' 篇</h2>';
    html += batchControls();
    if (!visible.length) {
      html += '<p class="discover-card">暂时没有找到匹配的 arXiv 论文。可以缩短主题或改用英文技术关键词。</p>';
    } else {
      visible.forEach((paper, offset) => {
        html += renderArxivCard(paper, batchIndex * batchSize() + offset);
      });
    }
    html += '<h2 class="discover-section-title">其他出版信息线索 · ' + other.length + ' 篇</h2>' +
      '<p class="discover-notice">这些是书目搜索结果，不会下载全文。按 DOI 或出版平台入口查找，访问全文可能需要机构权限。</p>';
    for (const paper of other) {
      const link = /^https:\/\//i.test(paper.url || '') ?
        '<a href="' + esc(paper.url || 'https://arxiv.org/abs/'+encodeURIComponent(paper.arxiv_id)) + '" target="_blank" rel="noopener">打开出版信息 ↗</a>' : '';
      const venueBadge = paper.venue_badge?.label ?
        '<span class="discover-venue-badge" title="根据出版信息线索匹配到 CCF-A 目录，具体收录状态请以正式记录为准。">' + esc(paper.venue_badge.label) + '</span>' : '';
      const published = String(paper.year || '');
      html += '<article class="discover-card"><h3>' + esc(paper.title) + '</h3><p class="discover-meta">' +
        esc((paper.authors || []).join('、')) + ' · <time class="discover-date"' + (published ? ' datetime="' + esc(published) + '"' : '') + '>' +
        esc(published || '年份待核对') + '</time> ' + venueBadge + '</p><p>' +
        esc(paper.venue || '出版物信息缺失') + (paper.publisher ? ' · ' + esc(paper.publisher) : '') +
        (paper.doi ? ' · DOI ' + esc(paper.doi) : '') + '</p>' + link + '</article>';
    }
    $('results').innerHTML = html;
    bindResultActions();
  }

  function bindResultActions() {
    document.querySelectorAll('[data-import]').forEach(button => {
      button.onclick = () => importPaper(Number(button.dataset.import), button);
    });
    document.querySelectorAll('[data-summary-translate]').forEach(button => {
      button.onclick = () => toggleSummary(Number(button.dataset.summaryTranslate));
    });
    const change = $('changeBatch');
    if (change) change.onclick = () => {
      batchIndex = (batchIndex + 1) % Math.ceil(arxiv.length / batchSize());
      renderResults();
    };
  }

  async function toggleSummary(index) {
    const paper = arxiv[index];
    if (!paper) return;
    const state = summaryState.get(index) || {};
    if (state.translation) {
      state.showTranslated = !state.showTranslated;
      summaryState.set(index, state);
      renderResults();
      return;
    }
    state.loading = true;
    summaryState.set(index, state);
    renderResults();
    try {
      const result = await api('/api/library/translate-summary', { summary: paper.summary, target: 'zh' });
      state.translation = result.translation || '暂未返回译文。';
      state.showTranslated = true;
      state.error = '';
    } catch (error) {
      state.error = error.message;
    } finally {
      state.loading = false;
      summaryState.set(index, state);
      renderResults();
    }
  }

  async function importPaper(index, button) {
    const paper = arxiv[index];
    const status = document.querySelector('[data-status="' + index + '"]');
    const payload = {
      arxiv_id: paper.arxiv_id,
      collection_id: $('collection').value,
      conflict_action: button.dataset.keep ? 'keep_both' : 'ask'
    };
    button.disabled = true;
    status.textContent = '正在下载并解析论文，请稍候…';
    try {
      const response = await fetch('/api/library/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 409 && data.conflict) {
        button.dataset.keep = '1';
        button.textContent = '保留两个版本';
        status.textContent = '库中已有相似论文。再次点击可保留两个版本，或停止导入。';
        button.disabled = false;
        return;
      }
      if (!response.ok) throw Error(data.detail || '导入失败');
      status.textContent = (data.duplicate ? '论文已存在' : '导入完成') +
        (data.collection_ids?.length ? '，已收进所选收藏夹' : '，已加入论文库');
      button.textContent = '已完成';
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  }

  const input = $('instruction');
  const topicHint = input.placeholder;
  function selectMode(exact) {
    $('exactMode').setAttribute('aria-pressed', String(exact));
    $('topicMode').setAttribute('aria-pressed', String(!exact));
    $('queryLabel').textContent = exact ? '输入英文题名、arXiv 编号或链接' : '告诉助手你想找什么';
    input.placeholder = exact ? '例如 Attention Is All You Need 或 1706.03762' : topicHint;
    $('searchStatus').textContent = '';
    $('results').replaceChildren();
  }
  $('exactMode').onclick = () => selectMode(true);
  $('topicMode').onclick = () => selectMode(false);
  selectMode(new URLSearchParams(location.search).get('mode') === 'exact');
  input.value = new URLSearchParams(location.search).get('query') || '';

  $('searchButton').onclick = async () => {
    const instruction = $('instruction').value.trim();
    if (!instruction) {
      $('searchStatus').textContent = '输入不能为空';
      return;
    }
    const identifier = /^(?:https?:\/\/(?:www\.)?arxiv\.org\/|arxiv:\s*|\d{4}\.\d{4,5}(?:v\d+)?$)/i.test(instruction);
    if (identifier && $('exactMode').getAttribute('aria-pressed') !== 'true') selectMode(true);
    const exact = $('exactMode').getAttribute('aria-pressed') === 'true' || identifier;
    if (exact && instruction.length > 180) {
      $('searchStatus').textContent = '精准查找最多输入 180 个字符，请缩短题名或使用编号。';
      return;
    }
    $('topicMode').disabled = $('exactMode').disabled = true;
    $('searchButton').disabled = true;
    $('searchStatus').textContent = '正在整理检索词并查询公开书目…';
    $('results').replaceChildren();
    summaryState.clear();
    batchIndex = 0;
    try {
      if (exact) {
        const result = await api('/api/library/search', {query:instruction});
        searchData = {notice:result.notice, search_terms:instruction, arxiv_items:result.items, other_items:[]};
      } else {
        searchData = await api('/api/library/research-search', { instruction });
      }
      arxiv = searchData.arxiv_items || [];
      other = searchData.other_items || [];
      renderResults();
      $('searchStatus').textContent = '检索完成';
    } catch (error) {
      $('searchStatus').textContent = error.message;
    } finally {
      $('topicMode').disabled = $('exactMode').disabled = $('searchButton').disabled = false;
    }
  };

  loadCollections().catch(() => {});
})();
