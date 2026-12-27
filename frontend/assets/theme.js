(() => {
  'use strict';

  const STORAGE_KEY = 'tracescholar-theme';
  const DEFAULT_THEME = 'sage';
  const THEMES = [
    { id: 'sage', name: '松绿', note: '绿 + 米黄' },
    { id: 'clay', name: '橙棕', note: '橙棕 + 米黄' },
    { id: 'navy', name: '藏蓝', note: '藏蓝 + 米黄' }
  ];
  const ids = THEMES.map(theme => theme.id);
  const root = document.documentElement;
  let optionButtons = [];

  function readTheme() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return ids.includes(saved) ? saved : DEFAULT_THEME;
    } catch {
      return DEFAULT_THEME;
    }
  }

  function currentTheme() {
    const now = root.getAttribute('data-theme');
    return ids.includes(now) ? now : DEFAULT_THEME;
  }

  function syncOptions() {
    const active = currentTheme();
    optionButtons.forEach(button => {
      button.setAttribute('aria-pressed', button.dataset.themeOption === active ? 'true' : 'false');
    });
  }

  // 默认主题不写属性：页面继续使用 :root 的原始松绿数值，视觉与改动前完全一致。
  function applyTheme(theme, options) {
    const id = ids.includes(theme) ? theme : DEFAULT_THEME;
    if (id === DEFAULT_THEME) root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', id);
    if (!options || options.persist !== false) {
      try { localStorage.setItem(STORAGE_KEY, id); } catch {}
    }
    syncOptions();
    return id;
  }

  applyTheme(readTheme(), { persist: false });

  // 其它标签页、以及被工作台嵌入的阅读/笔记 iframe 会收到同一来源的 storage 事件。
  window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEY) applyTheme(readTheme(), { persist: false });
  });

  window.TraceTheme = { STORAGE_KEY, DEFAULT_THEME, themes: THEMES, current: currentTheme, apply: applyTheme };

  // iframe 内只跟随主题，不再各自注入切换控件，避免重复按钮。
  if (window.self !== window.top) return;
  if (document.querySelector('.theme-widget')) return;

  const appTopbar = document.querySelector('.topbar');
  const appTopActions = appTopbar?.querySelector('.top-actions');
  const host = appTopbar ? appTopActions : [
    '.workspace-header', '.compare-heading', '.discover-header',
    '.notes-header', '.reader-header-actions', '.wb-header', '.writing-header'
  ].map(selector => document.querySelector(selector)).find(Boolean);
  if (!host) return;

  const widget = document.createElement('div');
  widget.className = 'theme-widget';
  const options = THEMES.map(theme => (
    '<button type="button" class="theme-option" data-theme-option="' + theme.id + '" aria-pressed="false">' +
      '<span class="theme-swatch" data-swatch="' + theme.id + '" aria-hidden="true"><i></i><i></i></span>' +
      '<span class="theme-option-text"><strong>' + theme.name + '</strong><small>' + theme.note + '</small></span>' +
      '<span class="theme-check" aria-hidden="true">✓</span>' +
    '</button>'
  )).join('');
  widget.innerHTML =
    '<button type="button" class="theme-trigger" data-theme-trigger aria-expanded="false" aria-label="切换界面配色" title="切换界面配色">' +
      '<span class="theme-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>配色</span>' +
    '</button>' +
    '<div class="theme-popover" data-theme-popover role="dialog" aria-label="选择界面配色" hidden>' +
      '<strong class="theme-popover-title">界面配色</strong>' +
      '<p class="theme-popover-hint">米黄底色不变，只换主色和强调色。选择只保存在当前浏览器。</p>' +
      '<div class="theme-options">' + options + '</div>' +
    '</div>';

  const taskWidget = host.querySelector('.global-task-widget');
  if (taskWidget && taskWidget.parentNode === host) host.insertBefore(widget, taskWidget);
  else host.append(widget);

  if (appTopbar && appTopActions) {
    const syncAppPlacement = () => {
      const compact = appTopbar.classList.contains('is-compact');
      if (compact) {
        if (widget.parentNode !== document.body) document.body.append(widget);
        widget.classList.add('theme-widget-floating');
      } else {
        if (widget.parentNode !== appTopActions) {
          const task = appTopActions.querySelector('.global-task-widget');
          if (task) appTopActions.insertBefore(widget, task);
          else appTopActions.append(widget);
        }
        widget.classList.remove('theme-widget-floating');
      }
    };
    syncAppPlacement();
    if (typeof MutationObserver === 'function') {
      new MutationObserver(syncAppPlacement).observe(appTopbar, { attributes: true, attributeFilter: ['class'] });
    }
  }

  const trigger = widget.querySelector('[data-theme-trigger]');
  const popover = widget.querySelector('[data-theme-popover]');
  optionButtons = Array.from(widget.querySelectorAll('[data-theme-option]'));
  syncOptions();

  const close = () => {
    popover.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  };
  trigger.addEventListener('click', () => {
    if (popover.hidden) {
      popover.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
    } else {
      close();
    }
  });
  optionButtons.forEach(button => button.addEventListener('click', () => {
    applyTheme(button.dataset.themeOption);
    close();
    trigger.focus();
  }));
  document.addEventListener('click', event => {
    if (!popover.hidden && !widget.contains(event.target)) close();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !popover.hidden) {
      close();
      trigger.focus();
    }
  });
})();