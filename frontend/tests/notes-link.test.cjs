const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../assets/notes.js'), 'utf8');

test('paper link picker preserves the editor caret before opening the modal', () => {
  const openPicker = source.slice(source.indexOf('function openPicker()'), source.indexOf("document.querySelectorAll('[data-command]')"));
  assert.match(openPicker, /getSelection\(\)/);
  assert.match(openPicker, /getRangeAt\(0\)\.cloneRange\(\)/);
  assert.match(openPicker, /editor\.contains\(selection\.anchorNode\)/);
});

test('paper selection closes the modal before restoring the caret and inserting a safe reader link', () => {
  const insertion = source.slice(source.indexOf('function appendLink('), source.indexOf('async function renderPaperChoices()'));
  const choice = source.slice(source.indexOf('button.onclick = () => {', source.indexOf('async function renderPaperChoices()')),
    source.indexOf('choices.append(button)', source.indexOf('async function renderPaperChoices()')));
  assert.match(insertion, /selection\.addRange\(linkSelection\)/);
  assert.match(insertion, /insertion\.append\(anchor, trailingSpace\)/);
  assert.match(insertion, /range\.insertNode\(insertion\)/);
  assert.match(insertion, /range\.deleteContents\(\)/);
  assert.ok(choice.indexOf("$('paperPicker').close()") < choice.indexOf('appendLink(paper, page)'), 'close modal before editing contenteditable');
  assert.match(insertion, /\/reader\/[' ]?\s*\+\s*encodeURIComponent\(paper\.paper_id\)/);
});
