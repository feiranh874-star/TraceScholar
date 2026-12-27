const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const guide = fs.readFileSync(path.join(root, 'assets/onboarding.js'), 'utf8');
const theme = fs.readFileSync(path.join(root, 'assets/onboarding.css'), 'utf8');

test('optional guided tour is available on the app and each main feature page', () => {
  for (const page of ['index.html', 'reader.html', 'notes.html', 'workbench.html', 'discover.html', 'workspace.html', 'writing.html']) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    assert.match(html, /onboarding\.js\?v=/, page + ' includes the guide');
    assert.match(html, /onboarding\.css\?v=/, page + ' includes the guide styling');
  }
  assert.match(guide, /guide-launch/);
  assert.match(guide, /window\.self !== window\.top/);
  assert.match(guide, /document\.querySelector\('\.guide-launch'\)/);
  assert.match(guide, /guide-target-highlight/);
  assert.match(guide, /完成指引/);
  assert.doesNotMatch(guide, /跳过指引/);
});

test('main walkthrough explains core navigation and new feature pages in order', () => {
  const mainTour = guide.slice(guide.indexOf("'/':"), guide.indexOf("'/reader':"));
  const titles = ['导入论文', '论文库', '研究笔记', '论文发现', '证据检索', '论文对比分析', '文献综述', '批量翻译', '实验数据绘图', '全局任务中心', '论文库搜索'];
  let previous = -1;
  for (const title of titles) {
    const current = mainTour.indexOf("title: '" + title + "'");
    assert.ok(current > previous, title + ' is included in the guided sequence');
    previous = current;
  }
  assert.match(guide, /下一步/);
  assert.match(guide, /上一步/);
  assert.doesNotMatch(mainTour, /并排工作区/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), /href="\/workbench"/);
  assert.match(guide, /title: '论文写作指引'/);
});

test('sidebar typography and interface accents use the sage theme', () => {
  assert.match(theme, /--primary:\s*#5b806b/);
  assert.match(theme, /\.nav-item\s*\{\s*font-size:15\.5px/);
  assert.match(theme, /\.nav-section-label[^}]*font-size:14px/);
  assert.match(theme, /linear-gradient\(125deg,var\(--primary-deep\)/);
});

test('import, library and notes controls share the green palette and compact labels', () => {
  const app = fs.readFileSync(path.join(root, 'assets/app.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'assets/app.js'), 'utf8');
  const batchJs = fs.readFileSync(path.join(root, 'assets/batch-import.js'), 'utf8');
  const libraryJs = fs.readFileSync(path.join(root, 'assets/library-ui.js'), 'utf8');
  const notesHtml = fs.readFileSync(path.join(root, 'notes.html'), 'utf8');
  assert.match(app, /#batchImportPanel progress::-webkit-progress-value\s*\{\s*background:var\(--primary\)/);
  assert.match(app, /\.collection-grid\s*\{[\s\S]*?grid-template-columns:repeat\(auto-fill,minmax\(min\(100%,290px\),1fr\)\)/);
  assert.match(appJs, /class="table-paper-icon" aria-hidden="true"><\/span>/);
  assert.doesNotMatch(appJs, /class="table-paper-icon"[^>]*>PDF/);
  assert.match(batchJs, /class="batch-file-icon" aria-hidden="true"><\/span>/);
  assert.match(libraryJs, /class="folder-symbol"[^>]*><svg/);
  assert.match(notesHtml, /id="noteTitle" aria-label="笔记标题"/);
  assert.doesNotMatch(notesHtml, /<label class="sr-only"[^>]*>笔记标题|<label class="sr-only"[^>]*>选择笔记/);
});
