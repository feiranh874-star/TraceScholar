const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const ui = fs.readFileSync(path.join(__dirname, '../assets/library-ui.js'), 'utf8');

test('library exposes local backup download and merge restore controls', () => {
  assert.match(html, /id="downloadLibraryBackup"[^>]*>下载备份/);
  assert.match(html, /id="chooseLibraryBackup"[^>]*>从备份恢复/);
  assert.match(html, /笔记保存在当前浏览器/);
  assert.match(ui, /window\.location\.assign\('\/api\/library\/backup'\)/);
  assert.match(ui, /\/api\/library\/backup\/restore\/start/);
  assert.match(ui, /\/finish/);
  assert.match(ui, /线上已有的论文不会被覆盖/);
});
