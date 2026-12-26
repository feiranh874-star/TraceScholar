(() => {
  'use strict';
  const key = 'tracescholar-writing-materials-v1';
  const maxItems = 100;
  const maxQuoteLength = 4000;
  const clean = value => String(value ?? '').trim();
  function read() {
    try {
      const value = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(value) ? value.filter(item => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.paperId === 'string' && typeof item.quote === 'string') : [];
    } catch { return []; }
  }
  function add(input) {
    const paperId = clean(input?.paperId), quote = clean(input?.quote).slice(0, maxQuoteLength);
    if (!paperId) throw new Error('缺少来源论文，无法保存素材。');
    if (!quote) throw new Error('请先选中一段原文。');
    const items = read();
    const duplicate = items.find(item => item.paperId === paperId && Number(item.page) === Number(input.page) && clean(item.quote) === quote);
    if (duplicate) return { item: duplicate, duplicate: true };
    if (items.length >= maxItems) throw new Error('素材库已满（最多 100 条），请先整理或删除旧素材。');
    const item = {
      id: globalThis.crypto?.randomUUID?.() || 'material-' + Date.now() + '-' + Math.random().toString(36).slice(2, 9),
      paperId,
      paperTitle: clean(input.paperTitle).slice(0, 500) || '未命名论文',
      page: Math.max(1, Math.trunc(Number(input.page) || 1)),
      quote,
      note: clean(input.note).slice(0, 1000),
      createdAt: Date.now()
    };
    items.unshift(item);
    localStorage.setItem(key, JSON.stringify(items));
    return { item, duplicate: false };
  }
  function remove(id) {
    const items = read(), next = items.filter(item => item.id !== id);
    localStorage.setItem(key, JSON.stringify(next));
    return next;
  }
  window.TraceWritingMaterials = Object.freeze({ key, maxItems, maxQuoteLength, read, add, remove });
})();
