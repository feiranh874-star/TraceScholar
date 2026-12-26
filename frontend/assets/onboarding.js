(() => {
  'use strict';

  const path = location.pathname.replace(/\/$/, '') || '/';
  // Notes and reader pages are embedded in the split workbench. Keep their
  // walkthrough launchers out of iframes so the workbench shows one launcher.
  if (window.self !== window.top) return;
  if (document.body.classList.contains('embedded-notes') || document.querySelector('.embedded-notes')) return;
  if (document.querySelector('.guide-launch')) return;

  const pageTours = {
    '/': {
      title: 'TraceScholar 入门指引',
      steps: [
        { target: '.hero-card', title: '欢迎来到科研工作台', text: '这里集中管理论文、原文证据和研究工具。引导会依次带你认识常用入口。', before: () => visit('overview') },
        { target: '[data-view="import"]', title: '导入论文', text: '选择一篇或多篇 PDF 一起导入。扫描件可在阅读页启动 OCR。' },
        { target: '[data-view="library"]', title: '论文库', text: '所有已导入论文都在这里。可以搜索、整理收藏夹、查看版本，打开论文阅读原文。', before: () => visit('library') },
        { target: '[data-guide="efficiency-group"]', title: '效率工具', text: '这一组是笔记、并排阅读和论文发现。每个功能页右下角也有自己的简短指引。' },
        { target: 'a[href="/notes"]', title: '研究笔记', text: '写读书笔记，插入图片和论文链接，可导出为 PDF、Markdown 或 Word。笔记保存在当前浏览器。' },
        { target: 'a[href="/discover"]', title: '论文发现', text: '按主题搜索，或用题名、arXiv 编号和链接精准查找。其他来源会显示书目信息线索；导入前请核对题名和作者。' },
        { target: '.research-tools-link', title: '研究工具目录', text: '按用途打开研究工具。这里保留文献综述和写作等独立工作区。' },
        { target: '#librarySearch', title: '论文库搜索', text: '在论文库中按题名、摘要、作者、分类关键词或备注搜索，结果按匹配度排序。', before: () => visit('library') },
        { target: '#view-tools [data-tools-catalog] .tool-catalog-card', title: '按任务选择工具', text: '工具按查找整理、阅读核对、研究写作等类别排列。先看卡片的用途说明，再进入工具。', before: revealCatalog }
      ]
    },
    '/reader': {
      title: '论文阅读指引',
      steps: [
        { target: '#pageNumber', title: '翻页与页码', text: '输入页码或使用左右按钮，原版 PDF 和旁边的提取文字会对应同一页。' },
        { target: '.reader-document', title: '核对论文原文', text: '左侧展示原版页面，可调整缩放。文字解析或 OCR 可能有误，重要内容请对照这里。' },
        { target: '#pageText', title: '阅读提取文字', text: '右侧便于搜索、选取和翻译。引用序号可以悬浮查看识别到的题名与出处线索。' },
        { target: '#quickOverviewButton', title: 'AI 快速解读', text: '按需生成研究问题、方法和实验等摘要，并显示页码与原文摘录。模型生成可能产生费用，结论仍需核对原文。' },
        { target: '#readerReferences summary', title: '参考文献与源码', text: '展开参考文献可核对原始条目。论文阅读区也可以检查文中明确列出的代码仓库链接。' }
      ]
    },
    '/notes': {
      title: '研究笔记指引',
      steps: [
        { target: '#noteEditor', title: '记录研究想法', text: '点击正文区域开始写。输入内容会自动保存在当前浏览器，不会上传，也不会自动同步到其他设备。' },
        { target: '.notes-toolbar', title: '调整文字样式', text: '选中文字后再改字号、颜色、加粗或使用荧光笔。' },
        { target: '#addLink', title: '插入论文链接', text: '搜索论文库中的论文，可选页码。点击笔记里的论文链接，会进入笔记与原文并排的阅读区。' },
        { target: '.notes-file-button', title: '插入图片', text: '支持选择 PNG、JPEG 或 WebP，也可粘贴图片。单张图片最大 5 MB。' },
        { target: '#exportMenuToggle', title: '导出笔记', text: '打开“导出文件”，选择 PDF、Markdown 或 Word 格式。PDF 会使用浏览器打印窗口。' }
      ]
    },
    '/workbench': {
      title: '并排阅读指引',
      steps: [
        { target: '#layoutMode', title: '选择并排方式', text: '可选择“论文 + 笔记”或“两篇论文”。' },
        { target: '#leftPaper', title: '选择左侧论文', text: '左侧显示论文原文。选择论文后，可以独立翻页和阅读。' },
        { target: '#rightPaper', title: '右侧笔记或论文', text: '笔记布局时右侧用于记录想法；论文对照布局时，右侧选择另一篇论文。' },
        { target: '#splitRatio', title: '调整分栏', text: '拖动滑块改变左右窗格的宽度；选择和分栏比例会保存在当前浏览器。' }
      ]
    },
    '/discover': {
      title: '论文发现指引',
      steps: [
        { target: '#instruction', title: '描述你要找的研究', text: '写研究主题或关键方法，例如“长上下文模型的检索增强评测”。主题越具体，越容易筛选结果。' },
        { target: '#searchButton', title: '开始检索', text: '系统会整理检索词并查询 arXiv。该功能使用服务器配置的文本模型，可能产生模型费用。' },
        { target: '#collection', title: '选择导入位置', text: '可以只加到论文库，也可以同时收进一个收藏夹。' },
        { target: '.discover-search', title: '核对并导入', text: '查看题名、作者和摘要，确认后再下载导入。其他出版来源只提供书目信息线索，不会自动下载全文。' }
      ]
    },
    '/workspace': {
      title: '研究工具指引',
      steps: [
        { target: '.workspace-header', title: '独立研究工具页', text: '每个研究工具都有单独的操作页面。这里会显示当前工具说明和相关步骤。' },
        { target: '.workspace-selection', title: '选择研究资料', text: '按工具需要选择一篇或多篇已入库论文。部分任务还需要指定页码。' },
        { target: '.workspace-panel.is-active .workspace-card:not([hidden])', title: '按页面提示操作', text: '每张卡片说明要提供什么资料、点击哪个按钮以及结果在哪里显示。先从当前页面可见的功能开始。' },
        { target: '.workspace-panel.is-active button.primary-button:not([hidden])', title: '运行当前任务', text: '点击任务按钮后，在按钮下方查看结果。涉及模型的操作可能产生 API 费用，页面会标出说明。' }
      ]
    },
    '/writing': {
      title: '论文写作指引',
      steps: [
        { target: '#referencePaperSelect', title: '选择论文库文献', text: '搜索题名或作者，再从列表切换当前参考文献。' },
        { target: '#paperEditor', title: '撰写正文', text: '在右侧编辑论文。先把光标放在引用位置，再从左侧插入当前文献。' },
        { target: '#insertCitation', title: '插入并维护引用编号', text: '正文里的编号按首次出现顺序自动生成。移动或删除引用后，编号和文末列表会同步更新。' },
        { target: '#bibliographyPage', title: '自动参考文献页', text: '引用条目会自动排到独立分页。导出 Word 会把参考文献放在正文后的新页。' },
        { target: '#exportWord', title: '导出 Word', text: '草稿自动保存到当前浏览器。导出 Word 后可继续在 Word 中排版和提交。' }
      ]
    }
  };

  function visible(node) {
    if (!node || node.hidden || node.getAttribute('aria-hidden') === 'true') return false;
    const style = getComputedStyle(node);
    return style.display !== 'none' && style.visibility !== 'hidden' && node.getClientRects().length > 0;
  }
  function resolve(selector) {
    return [...document.querySelectorAll(selector)].find(visible) || null;
  }
  function visit(view) {
    const button = document.querySelector('.primary-nav .nav-item[data-view="' + view + '"]');
    if (button && !button.classList.contains('is-active')) button.click();
  }

  const isMain = path === '/';
  const matchingPath = isMain ? '/' : Object.keys(pageTours).filter(key => key !== '/').find(key => path.startsWith(key));
  const tour = pageTours[matchingPath] || pageTours['/'];
  const launcher = document.createElement('button');
  launcher.type = 'button';
  launcher.className = 'guide-launch';
  launcher.textContent = '✦ 新手指引';
  launcher.setAttribute('aria-label', '打开新手指引');
  document.body.append(launcher);

  const shade = document.createElement('div');
  shade.className = 'guide-shade-layer';
  shade.hidden = true;
  const shades = ['top', 'left', 'right', 'bottom'].map(name => {
    const panel = document.createElement('div');
    panel.className = 'guide-shade guide-shade-' + name;
    panel.setAttribute('aria-hidden', 'true');
    shade.append(panel);
    return panel;
  });
  const popover = document.createElement('section');
  popover.className = 'guide-popover';
  popover.hidden = true;
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-modal', 'true');
  popover.setAttribute('aria-labelledby', 'guideTitle');
  popover.innerHTML = '<div class="guide-popover-top"><span class="guide-step-count"></span><span class="guide-progress-track" role="progressbar" aria-label="指引进度" aria-valuemin="0" aria-valuemax="100"><i></i></span></div><h2 id="guideTitle"></h2><p class="guide-copy"></p><div class="guide-controls"><button type="button" class="guide-back">上一步</button><button type="button" class="guide-next primary-button">下一步</button></div>';
  document.body.append(shade, popover);
  const count = popover.querySelector('.guide-step-count');
  const progressTrack = popover.querySelector('.guide-progress-track');
  const progress = progressTrack.querySelector('i');
  const heading = popover.querySelector('h2');
  const copy = popover.querySelector('.guide-copy');
  const back = popover.querySelector('.guide-back');
  const next = popover.querySelector('.guide-next');
  let index = 0, active = false, startingView = 'overview', targetNode = null, priorTabIndex = null, originalToolsState = null;

  function clearHighlight() {
    if (targetNode) {
      targetNode.classList.remove('guide-target-highlight');
      if (priorTabIndex === null) targetNode.removeAttribute('tabindex');
      else if (priorTabIndex !== undefined) targetNode.setAttribute('tabindex', priorTabIndex);
    }
    targetNode = null;
    priorTabIndex = null;
  }
  function shadeAround(rect) {
    // Keep the guide overlay independent of the target's exact dimensions.
    // A full-page dim layer plus a soft target glow avoids misaligned cutout edges.
    void rect;
  }
  function positionPopover() {
    popover.style.left = 'auto';
    popover.style.right = innerWidth <= 600 ? '12px' : '24px';
    popover.style.top = 'auto';
    popover.style.bottom = innerWidth <= 600 ? '64px' : '78px';
    popover.style.width = Math.min(368, innerWidth - 24) + 'px';
  }

  function revealCatalog() {
    visit('tools');
    const host = document.getElementById('view-tools');
    if (!host) return;
    if (!originalToolsState) {
      originalToolsState = {
        focused: host.classList.contains('is-focused-tool'),
        catalogHidden: host.querySelector('[data-tools-catalog]').hidden,
        selectionHidden: host.querySelector('.tools-selection').hidden,
        gridHidden: host.querySelector('.tool-grid').hidden,
        pageHeading: document.getElementById('pageTitle')?.textContent,
        toolHeading: document.getElementById('toolPageTitle')?.textContent,
        toolDescription: document.getElementById('toolPageDescription')?.textContent,
        documentTitle: document.title
      };
    }
    host.classList.remove('is-focused-tool');
    host.querySelector('[data-tools-catalog]').hidden = false;
    host.querySelector('.tools-selection').hidden = true;
    host.querySelector('.tool-grid').hidden = true;
    const pageTitle = document.getElementById('pageTitle');
    const toolTitle = document.getElementById('toolPageTitle');
    const description = document.getElementById('toolPageDescription');
    if (pageTitle) pageTitle.textContent = '研究工具';
    if (toolTitle) toolTitle.textContent = '研究工具';
    if (description) description.textContent = '选择一个工具，查看说明并开始操作。';
    document.title = '研究工具 · TraceScholar';
  }
  function drawStep() {
    const step = tour.steps[index];
    clearHighlight();
    if (step.before) step.before();
    if (innerWidth <= 960 && isMain) {
      const menu = document.getElementById('mobileMenu');
      const sidebar = document.getElementById('sidebar');
      if (menu && sidebar && !sidebar.classList.contains('is-open')) menu.click();
    }
    targetNode = resolve(step.target) || document.querySelector('main') || document.body;
    targetNode.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'nearest' });
    priorTabIndex = targetNode.hasAttribute('tabindex') ? targetNode.getAttribute('tabindex') : null;
    if (!targetNode.matches('button,a,input,textarea,select,[tabindex]')) targetNode.setAttribute('tabindex', '-1');
    targetNode.classList.add('guide-target-highlight');
    const rect = targetNode.getBoundingClientRect();
    shadeAround(rect);
    heading.textContent = step.title;
    copy.textContent = step.text;
    count.textContent = (index + 1) + ' / ' + tour.steps.length;
    const progressValue = Math.round((index + 1) / tour.steps.length * 100);
    progress.style.width = progressValue + '%';
    progressTrack.setAttribute('aria-valuenow', String(progressValue));
    back.disabled = index === 0;
    next.textContent = index === tour.steps.length - 1 ? '完成指引' : '下一步';
    positionPopover();
  }
  function finish() {
    active = false;
    clearHighlight();
    shade.hidden = true;
    popover.hidden = true;
    launcher.hidden = false;
    if (isMain && startingView) {
      visit(startingView);
      const host = document.getElementById('view-tools');
      if (host && originalToolsState && startingView === 'tools') {
        host.classList.toggle('is-focused-tool', originalToolsState.focused);
        host.querySelector('[data-tools-catalog]').hidden = originalToolsState.catalogHidden;
        host.querySelector('.tools-selection').hidden = originalToolsState.selectionHidden;
        host.querySelector('.tool-grid').hidden = originalToolsState.gridHidden;
        document.getElementById('pageTitle').textContent = originalToolsState.pageHeading;
        document.getElementById('toolPageTitle').textContent = originalToolsState.toolHeading;
        document.getElementById('toolPageDescription').textContent = originalToolsState.toolDescription;
        document.title = originalToolsState.documentTitle;
      }
    }
  }
  function start() {
    if (active) return;
    active = true;
    index = 0;
    const activePanel = document.querySelector('[data-view-panel].is-active');
    startingView = activePanel?.dataset.viewPanel || 'overview';
    originalToolsState = null;
    launcher.hidden = true;
    shade.hidden = false;
    popover.hidden = false;
    drawStep();
    next.focus();
  }
  launcher.addEventListener('click', start);
  back.addEventListener('click', () => {
    if (index === 0) return;
    index--;
    drawStep();
  });
  next.addEventListener('click', () => {
    if (index >= tour.steps.length - 1) {
      finish();
      return;
    }
    index++;
    drawStep();
  });
  addEventListener('resize', () => { if (active) drawStep(); });
  addEventListener('keydown', event => {
    if (!active) return;
    if (event.key === 'Tab') {
      event.preventDefault();
      if (index === 0) next.focus();
      else (document.activeElement === next ? back : next).focus();
    }
  });
})();
