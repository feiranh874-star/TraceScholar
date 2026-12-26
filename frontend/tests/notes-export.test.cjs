const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync(__dirname+'/../notes.html','utf8');
const script=fs.readFileSync(__dirname+'/../assets/notes.js','utf8');
test('notes export menu offers PDF, Markdown and Word and loads local Word exporter',()=>{
 assert.match(html,/id="exportMenuToggle"/);
 for(const format of ['pdf','md','docx']) assert.match(html,new RegExp('data-export-format="'+format+'"'));
 assert.match(html,/assets\/vendor\/notes\/docx\.umd\.js/);
 assert.match(script,/Packer\.toBlob/);
 assert.match(script,/text\/markdown;charset=utf-8/);
});
test('note export flushes local autosave before preparing a file',()=>{
 assert.match(script,/async function exportNote\(format\)[\s\S]*?await flushSave\(\)/);
});
