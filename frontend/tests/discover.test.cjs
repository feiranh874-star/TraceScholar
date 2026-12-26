const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'discover.html'), 'utf8');
const script = fs.readFileSync(path.join(root, 'assets/discover.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'assets/discover.css'), 'utf8');
const notes = fs.readFileSync(path.join(root, 'notes.html'), 'utf8');
const notesCss = fs.readFileSync(path.join(root, 'assets/notes.css'), 'utf8');

test('notes and discovery pages use their compact headers and shared app sidebar', () => {
  assert.match(html, /class="discover-header"/);
  assert.match(html, /data-sidebar-mobile/);
  assert.match(html, /class="sidebar"/);
  assert.match(html, /效率工具[\s\S]*科研应用/);
  assert.match(html, /assets\/reader\.css\?v=19/);
  assert.match(html, /class="discover-heading-line"/);
  assert.match(notes, /class="notes-header"/);
  assert.match(notes, /class="reader-back reader-back-button"/);
  assert.match(notes, /assets\/reader\.css\?v=20/);
  assert.match(notes, /class="notes-heading-line"/);
  assert.match(css, /\.discover-header\{min-height:62px/);
  assert.match(notesCss, /\.notes-header\{min-height:62px/);
});

test('discovery results show five papers per batch and can cycle batches', () => {
  assert.match(script, /function batchSize\(\) \{ return 5; \}/);
  assert.match(script, /id="changeBatch"/);
  assert.match(script, /batchIndex = \(batchIndex \+ 1\) % Math\.ceil\(arxiv\.length \/ batchSize\(\)\)/);
  assert.match(css, /\.discover-batch-controls/);
});

test('each arXiv abstract has an in-place translation toggle', () => {
  assert.match(script, /data-summary-translate/);
  assert.match(script, /'\/api\/library\/translate-summary'/);
  assert.match(script, /const label = state\.showTranslated \? '原文' : '翻译'/);
  assert.match(css, /\.summary-translate-button/);
  assert.match(css, /\.discover-summary/);
});

test('paper discovery supports topic search and exact arXiv title or identifier lookup', () => {
  assert.match(html, /id="topicMode"/);
  assert.match(html, /id="exactMode"/);
  assert.match(script, /api\('\/api\/library\/research-search'/);
  assert.match(script, /api\('\/api\/library\/search'/);
  assert.match(script, /new URLSearchParams\(location\.search\)\.get\('query'\)/);
});
