const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'assets/theme.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'assets/app.css'), 'utf8');

const shellPages = ['index.html', 'reader.html', 'compare.html', 'discover.html', 'notes.html', 'workbench.html', 'workspace.html', 'writing.html'];

function rootEl(initial) {
  const attrs = new Map();
  if (initial) attrs.set('data-theme', initial);
  return {
    setAttribute(name, value) { attrs.set(name, String(value)); },
    removeAttribute(name) { attrs.delete(name); },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; }
  };
}

function load({ stored = null, initial = null, iframe = false } = {}) {
  const storage = {
    value: stored,
    getItem(key) { return key === 'tracescholar-theme' ? this.value : null; },
    setItem(key, value) { if (key === 'tracescholar-theme') this.value = String(value); }
  };
  const documentElement = rootEl(initial);
  const listeners = {};
  const document = {
    documentElement,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (name, fn) => { listeners[name] = fn; }
  };
  const window = {
    addEventListener: () => {},
    self: iframe ? {} : null
  };
  window.top = iframe ? {} : window;
  const context = { window, document, localStorage: storage, CustomEvent: function () {} };
  vm.runInNewContext(source, context);
  return { api: window.TraceTheme, storage, documentElement };
}

test('three color themes are switchable and persisted for the next page load', () => {
  const { api, storage, documentElement } = load();
  assert.equal(api.themes.map(theme => theme.id).join(','), 'sage,clay,navy');
  assert.equal(documentElement.getAttribute('data-theme'), null, 'default sage keeps the original tokens');

  api.apply('clay');
  assert.equal(documentElement.getAttribute('data-theme'), 'clay');
  assert.equal(storage.value, 'clay');

  api.apply('navy');
  assert.equal(documentElement.getAttribute('data-theme'), 'navy');

  api.apply('sage');
  assert.equal(documentElement.getAttribute('data-theme'), null, 'sage removes the attribute instead of inventing a fourth palette');
  assert.equal(storage.value, 'sage');

  const reopened = load({ stored: 'navy' });
  assert.equal(reopened.documentElement.getAttribute('data-theme'), 'navy');
  assert.equal(reopened.api.current(), 'navy');
});

test('unknown stored values fall back to sage and embedded frames still follow the theme', () => {
  const fallback = load({ stored: 'purple' });
  assert.equal(fallback.documentElement.getAttribute('data-theme'), null);
  assert.equal(fallback.api.current(), 'sage');

  const embedded = load({ stored: 'clay', iframe: true });
  assert.equal(embedded.documentElement.getAttribute('data-theme'), 'clay');
});

test('clay and navy override the theme tokens without changing semantic colors', () => {
  for (const name of ['clay', 'navy']) {
    const block = css.match(new RegExp(':root\\[data-theme="' + name + '"]\\s*\\{([\\s\\S]*?)\\n\\}'));
    assert.ok(block, name + ' block exists');
    for (const token of ['--primary:', '--primary-strong:', '--primary-soft:', '--primary-pale:', '--primary-mid:', '--primary-deep:', '--primary-light:', '--primary-line:', '--primary-line-strong:', '--sidebar:', '--sidebar-soft:', '--ink:', '--line:', '--muted:']) {
      assert.ok(block[1].includes(token), name + ' overrides ' + token);
    }
    assert.ok(!block[1].includes('--success:'), name + ' keeps success green');
    assert.ok(!block[1].includes('--danger:'), name + ' keeps danger red');
  }
  assert.match(css, /:root\s*\{[\s\S]*?--primary:\s*#5b806b/);
  assert.match(css, /:root\s*\{[\s\S]*?--primary-mid:\s*#527960/);
  assert.match(css, /\.theme-option\[aria-pressed="true"\]/);
  assert.match(css, /:root\[data-theme="clay"\][\s\S]*?:root\[data-theme="navy"\]/);
});

test('every shell page loads the theme script and applies the saved theme before styles paint', () => {
  for (const page of shellPages) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    assert.match(html, /<head><script>try\{var t=localStorage\.getItem\('tracescholar-theme'\)/, page + ' applies saved theme in head');
    assert.match(html, /theme\.js\?v=/, page + ' loads theme.js');
    assert.match(html, /app\.css\?v=theme-sage-1/, page + ' refreshes the themed stylesheet');
    assert.ok(html.includes('global-tasks.js') && html.indexOf('global-tasks.js') < html.indexOf('theme.js'), page + '主题按钮与任务按钮同区且在其后');
  }
});