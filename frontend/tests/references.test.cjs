const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');

const root=path.join(__dirname,'..');
const workspace=fs.readFileSync(path.join(root,'workspace.html'),'utf8');
const tools=fs.readFileSync(path.join(root,'assets/tools-nav.js'),'utf8');
const reader=fs.readFileSync(path.join(root,'reader.html'),'utf8');

test('duplicate reference and code tools are absent from the external workbench',()=>{
 assert.doesNotMatch(workspace,/id="loadReferences"|id="loadCodeLinks"|data-panel="discovery"/);
 assert.doesNotMatch(tools,/id:'references'|id:'code'/);
});

test('reference lookup and source repository remain available in the reader',()=>{
 assert.match(reader,/data-reader-tool="citations"/);
 assert.match(reader,/data-reader-tool="code"/);
 assert.match(reader,/id="readerReferences"/);
 assert.match(reader,/id="findCode"/);
});

test('batch translation remains in the workbench and the reader',()=>{
 assert.match(workspace,/data-tab="translation"[^>]*>全文翻译/);
 assert.match(workspace,/<h2>批量翻译<\/h2>/);
 assert.match(reader,/id="batchTranslateLink"/);
});
