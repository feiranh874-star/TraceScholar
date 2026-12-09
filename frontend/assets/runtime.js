(() => {
  'use strict';
  // A failed mode check must not turn into a successful write request.
  const nativeFetch = window.fetch.bind(window);
  const runtime = nativeFetch('/api/runtime', {cache:'no-store'}).then(async r => {
    if (!r.ok) throw new Error('无法确认运行模式，请刷新后重试。');
    return r.json();
  });
  window.TraceRuntime = runtime;
  const safePosts = new Set(['/api/research/retrieve', '/api/research/mentions']);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
    const method = (init.method || input?.method || 'GET').toUpperCase();
    if (url.origin === location.origin && !['GET','HEAD','OPTIONS'].includes(method)) {
      const state = await runtime;
      if (state.read_only && !(method === 'POST' && safePosts.has(url.pathname))) {
        return new Response(JSON.stringify({detail:'当前为只读演示，请在本机运行完整功能。'}), {status:403,headers:{'Content-Type':'application/json'}});
      }
    }
    return nativeFetch(input, init);
  };
  document.addEventListener('DOMContentLoaded', async () => {
    const banner = document.createElement('aside');
    banner.className = 'runtime-banner';
    banner.setAttribute('aria-label','运行模式');
    document.body.prepend(banner);
    new ResizeObserver(() => document.documentElement.style.setProperty('--runtime-height', banner.getBoundingClientRect().height + 'px')).observe(banner);
    try {
      const state = await runtime;
      document.body.dataset.appMode = state.mode;
      const label = document.createElement('span');
      label.textContent = state.read_only ? '线上只读演示 · 可以阅读、检索和查看已有结果；完整功能请在本机运行。' : '本地使用 · 论文保存在这台电脑，模型调用使用本机配置。';
      const link = document.createElement('a');
      link.href = state.read_only ? '/local-guide' : '/settings';
      link.textContent = state.read_only ? '下载与本地使用' : '模型设置';
      banner.append(label, link);
      if (state.read_only) {
        const blocked = '#researchAnswer,#researchCompare,#ocrButton,#refreshAuthors,#translateButton,#translateSelection,#translatePageButton,#resumePageTranslation,#runAgent,#askPage,#translateDocument,#saveMetadata,#rebuildPaper,#uploadBatch,#addTracking,#findPaper,#generateReview,#assessClaim,#expandOutline,#fileInput,#batchFileInput,#batchFiles,#collectionFileInput,[data-go-import],[data-new-folder],[data-manage-folder],[data-rename-folder],[data-delete-folder],[data-upload-folder],[data-resume],[data-restore],[data-discard-job],[data-remove-track],[data-refresh-track],[data-vote],[data-import],[data-delete-paper],[data-manage-paper],[data-organize-paper],[data-remove-collection-paper],[data-remove-paper]';
        const disable = () => document.querySelectorAll(blocked).forEach(el => { if (!el.disabled) el.disabled = true; el.title = '演示中不可操作，请在本机运行完整功能'; });
        disable();
        new MutationObserver(disable).observe(document.body, {childList:true,subtree:true,attributes:true,attributeFilter:['disabled']});
      }
    } catch {
      banner.textContent = '无法确认运行模式，请刷新页面。写入和模型操作已暂停。';
    }
  });
})();
