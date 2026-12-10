(() => {
  'use strict';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let value = false, available = false, saving = null;
  const ready = Promise.all([
    window.TraceRuntime || Promise.resolve({read_only:false}),
    fetch('/api/library/classification-settings', {cache:'no-store'}).then(async r => {
      if (!r.ok) throw new Error();
      return r.json();
    }),
  ]).then(([runtime, setting]) => {
    value = Boolean(setting.enabled);
    available = !runtime.read_only;
    return true;
  }).catch(() => false);

  function message(result) {
    if (!result) return '';
    if (result.status === 'pending_ocr') return '自动分类：等待扫描文字识别，完成 OCR 后会继续分类。';
    if (result.status === 'failed') return result.notice || '已入库，自动分类未完成，请稍后手动整理。';
    if (result.status === 'collection_limit') return '收藏夹已达上限，部分分类未能收纳；论文已保留。';
    const names = result.categories || [];
    if (!names.length) return '自动分类：尚未分配类别。';
    return '自动收纳：' + names.join('、') + '（' + (result.basis === 'keywords' ? '依据论文关键词' : result.basis === 'insufficient' ? '信息不足，待人工整理' : '依据题名、摘要和正文主题规则') + '）';
  }
  const summary = paper => {
    const text = message(paper?.classification);
    return text ? '<p class="classification-result">' + esc(text) + '</p>' : '';
  };
  async function read() {
    if (!await ready) throw new Error('无法读取自动分类设置，请刷新页面后重试。');
    if (saving) await saving;
    return value;
  }
  window.TraceClassification = {read, summary, message};
  document.addEventListener('DOMContentLoaded', async () => {
    const hosts = [...document.querySelectorAll('[data-classification-control]')];
    hosts.forEach(host => {
      host.classList.add('classification-control');
      host.innerHTML = '<label class="classification-toggle"><input type="checkbox" disabled role="switch"><span><strong>导入后自动分类</strong><small>优先按论文关键词收纳到同名类别收藏夹；缺少关键词时参考摘要和正文主题。不调用模型，不产生模型费用。</small></span></label><p class="classification-status" role="status">正在读取设置…</p>';
    });
    const loaded = await ready;
    function render(text) {
      for (const host of hosts) {
        host.querySelector('input').checked = value;
        host.querySelector('input').disabled = !available || Boolean(saving);
        host.querySelector('[role="status"]').textContent = text || (available ? (value ? '已开启 · 适用于后续单篇和批量导入，扫描件完成 OCR 后补分类。' : '已关闭 · 只导入论文，已有分类与收藏夹保持不变。') : '只读演示中不可修改；请在本机运行后使用。');
      }
    }
    render(loaded ? '' : '无法读取设置，请刷新后重试；没有更改你的配置。');
    for (const host of hosts) host.querySelector('input').onchange = () => {
      const next = host.querySelector('input').checked;
      saving = fetch('/api/library/classification-settings', {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({enabled:next})}).then(async r => {
        if (!r.ok) throw new Error('设置保存失败，请刷新后重试。');
        value = Boolean((await r.json()).enabled);
      });
      render('正在保存…');
      saving.then(() => {saving=null;render();}).catch(() => {saving=null;render('设置保存失败，已恢复原选择。');});
    };
  });
})();
