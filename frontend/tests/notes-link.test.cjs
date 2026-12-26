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
  assert.match(insertion, /document\.execCommand\('insertHTML', false, anchor\.outerHTML/);
  assert.ok(choice.indexOf("$('paperPicker').close()") < choice.indexOf('appendLink(paper, page)'), 'close modal before editing contenteditable');
  assert.match(insertion, /\/reader\/[' ]?\s*\+\s*encodeURIComponent\(paper\.paper_id\)/);
});


test('clicking a saved paper link opens an in-context split workspace and saves first', () => {
  const click = source.slice(source.indexOf("editor.addEventListener('click'"), source.indexOf("title.addEventListener('input'"));
  assert.match(click, /await flushSave\(\)/);
  assert.match(click, /mode: 'note-paper'/);
  assert.match(click, /paper: match\[1\]/);
  assert.match(click, /page: String\(page\)/);
  assert.match(click, /note: currentId/);
  assert.match(click, /return: '\/notes\?id='/);
  assert.match(click, /location\.assign\('\/workbench\?/);
  assert.doesNotMatch(source.slice(source.indexOf('function appendLink('), source.indexOf('async function renderPaperChoices()')), /anchor\.target\s*=/);
});

test('notes page has a direct entry to the side-by-side paper and notes workspace', () => {
  const page = fs.readFileSync(path.join(__dirname, '../notes.html'), 'utf8');
  assert.match(page, /id="openNoteWorkbench"[^>]*>边看论文边记笔记/);
  const handler = source.slice(source.indexOf("$('openNoteWorkbench').onclick"), source.indexOf("const exportToggle", source.indexOf("$('openNoteWorkbench').onclick")));
  assert.match(handler, /await flushSave\(\)/);
  assert.match(handler, /mode: 'note-paper'/);
  assert.match(handler, /note: currentId/);
  assert.match(handler, /location\.assign\('\/workbench\?'/);
});

test('reader writing action opens the writing workspace at the current paper page', () => {
  const reader = fs.readFileSync(path.join(__dirname, '../assets/reader.js'), 'utf8');
  const workbench = fs.readFileSync(path.join(__dirname, '../assets/workbench.js'), 'utf8');
  const page = fs.readFileSync(path.join(__dirname, '../workbench.html'), 'utf8');
  assert.match(reader, /paper:paperId,page:String\(state\.page\),return:returnPath/);
  assert.match(reader, /const destination='\/writing\?'/);
  assert.match(page, /id="wbClose"/);
  assert.match(workbench, /isInternalPath\(params\.get\('return'/);
  assert.doesNotMatch(page, /href="\/workbench/);
  assert.match(page, /论文 \+ 笔记/);
  assert.match(workbench, /side==='right'&&\$\('layoutMode'\)\.value==='note-paper'/);
  assert.match(workbench, /fill\(\$\('leftPaper'\),requestedPaper/);
  assert.match(workbench, /saved\.layoutVersion===2\?saved\.left:requestedMode==='note-paper'\?saved\.right:saved\.left/);
  assert.match(workbench, /layoutVersion:2/);
  assert.match(page, /class="wb-header-controls"/);
});

test('reader has a separate action to open the split paper and notes workspace', () => {
  const reader = fs.readFileSync(path.join(__dirname, '../assets/reader.js'), 'utf8');
  const page = fs.readFileSync(path.join(__dirname, '../reader.html'), 'utf8');
  const header = page.slice(page.indexOf('<header class="reader-header">'), page.indexOf('</header>'));
  assert.match(header, /id="openParallelNotes"[^>]*>边看边记/);
  assert.match(reader, /el\('openParallelNotes'\)\.addEventListener\('click'/);
  assert.match(reader, /mode:'note-paper',paper:paperId,page:String\(state\.page\),return:returnPath/);
  assert.match(reader, /const destination='\/workbench\?'/);
});

test('closing or changing the reading layout waits for note autosave', () => {
  const workbench = fs.readFileSync(path.join(__dirname, '../assets/workbench.js'), 'utf8');
  const notes = fs.readFileSync(path.join(__dirname, '../assets/notes.js'), 'utf8');
  assert.match(notes, /window\.TraceNotes = \{ save: flushSave \}/);
  assert.match(workbench, /async function saveEmbeddedNotes\(\)\{for\(const side of \['left','right'\]\)/);
  assert.match(workbench, /await saveEmbeddedNotes\(\)/);
  assert.match(workbench, /location\.assign\(closeUrl\)/);
});

test('deleting a note removes its record without immediately creating a replacement', () => {
  const start = source.indexOf("$('deleteNote').onclick");
  const end = source.indexOf('  (async () => {', start);
  const handler = source.slice(start, end);
  assert.match(handler, /store\.delete\(deletedId\)/);
  assert.match(handler, /if \(records\.length\)[\s\S]*?await openNote\(records\[0\]\.id\)/);
  assert.match(handler, /setEditorActive\(false\)/);
  assert.doesNotMatch(handler, /await createNote\(\)/);
  assert.match(handler, /不会删除论文库中的 PDF/);
});

test('selecting or saving an unchanged note does not refresh its modification time', () => {
  const save = source.slice(source.indexOf('async function save('), source.indexOf('function flushSave('));
  const open = source.slice(source.indexOf('async function openNote('), source.indexOf('async function createNote('));
  assert.match(save, /if \(snapshot === savedSnapshot\)[\s\S]*?return false/);
  assert.match(save, /updatedAt: Date\.now\(\)/);
  assert.match(open, /await flushSave\(\)/);
  assert.match(open, /savedSnapshot = contentSnapshot/);
  assert.doesNotMatch(open, /updatedAt:\s*Date\.now/);
});

test('notes provide automatic saving, a history-based undo button, and Ctrl/Cmd+S manual-save feedback', () => {
  const page = fs.readFileSync(path.join(__dirname, '../notes.html'), 'utf8');
  assert.match(page, /id="undoNote"/);
  assert.match(page, /id="saveNote"/);
  assert.match(source, /setTimeout\(\(\) => save\(false\), 650\)/);
  assert.match(source, /undoStack\.pop\(\)/);
  assert.match(source, /event\.key\.toLowerCase\(\) === 'z'/);
  assert.match(source, /event\.ctrlKey \|\| event\.metaKey/);
  assert.match(source, /flushSave\(true\)/);
});
