const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const guide = fs.readFileSync(path.join(root, 'assets/onboarding.js'), 'utf8');
const theme = fs.readFileSync(path.join(root, 'assets/onboarding.css'), 'utf8');

test('optional guided tour is available on the app and each main feature page', () => {
  for (const page of ['index.html', 'reader.html', 'notes.html', 'workbench.html', 'discover.html', 'workspace.html']) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    assert.match(html, /onboarding\.js\?v=/, page + ' includes the guide');
    assert.match(html, /onboarding\.css\?v=/, page + ' includes the guide styling');
  }
  assert.match(guide, /guide-launch/);
  assert.match(guide, /guide-target-highlight/);
  assert.match(guide, /完成指引/);
  assert.doesNotMatch(guide, /跳过指引/);
});

test('main walkthrough explains core navigation and new feature pages in order', () => {
  const mainTour = guide.slice(guide.indexOf("'/':"), guide.indexOf("'/reader':"));
  const titles = ['导入论文', '论文库', '证据检索与问答', '研究工具目录', '研究笔记', '并排工作区', '论文发现'];
  let previous = -1;
  for (const title of titles) {
    const current = mainTour.indexOf("title: '" + title + "'");
    assert.ok(current > previous, title + ' is included in the guided sequence');
    previous = current;
  }
  assert.match(guide, /下一步/);
  assert.match(guide, /上一步/);
});

test('sidebar typography and interface accents use the sage theme', () => {
  assert.match(theme, /--primary:\s*#5b806b/);
  assert.match(theme, /\.nav-item\s*\{\s*font-size:15\.5px/);
  assert.match(theme, /\.nav-section-label[^}]*font-size:14px/);
  assert.match(theme, /linear-gradient\(125deg,#345c47/);
});
