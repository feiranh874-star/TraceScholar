const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'writing.html'),'utf8');
const js=fs.readFileSync(path.join(root,'assets/writing.js'),'utf8');
const css=fs.readFileSync(path.join(root,'assets/writing.css'),'utf8');
const start=js.indexOf('  function citationNumbers('),end=js.indexOf('  window.TraceWritingCore',start);
const core=vm.runInNewContext(js.slice(start,end)+'\n({citationNumbers,bibliographyText})');

test('writing workspace presents the library source on the left and the manuscript on the right',()=>{
 assert.match(html,/aria-label="论文库参考文献"/);
 assert.match(html,/id="referencePaperSelect"/);
 assert.match(html,/id="paperEditor"[^>]*contenteditable="true"/);
 assert.match(html,/id="insertCitation"/);
 assert.match(css,/grid-template-columns:minmax\(265px,330px\) minmax\(0,1fr\)/);
 assert.match(html,/id="writingMaterialsList"/);
 assert.match(html,/writing-materials\.js/);
 assert.match(css,/\.writing-editor-toolbar\{position:static/);
 assert.match(css,/\.writing-material-card/);
});

test('writing can return to the reader that opened it and has no sticky editor toolbar',()=>{
 assert.match(js,/safeReturnPath\(params\.get\('return'\)\)/);
 assert.match(css,/\.writing-editor-toolbar\{position:static/);
 assert.doesNotMatch(css,/\.writing-editor-toolbar\{position:sticky/);
});

test('selected reference card shows only the paper title and version',()=>{
 const start=js.indexOf('  function renderSelectedPaper()'),end=js.indexOf('  function referenceRecords()',start);
 const card={children:[],replaceChildren(){this.children=[];},append(item){this.children.push(item);}};
 const insertButton={disabled:true};
 const render=vm.runInNewContext(js.slice(start,end)+'\nrenderSelectedPaper(); ({card,insertButton})',{card,insertButton,state:{papers:[{paper_id:'p1',title:'A Paper',version_label:'v2',authors:['A. Author'],identifiers:{arxiv_id:'1234.5678'}}],selectedId:'p1'},getPaper:id=>({paper_id:'p1',title:'A Paper',version_label:'v2',authors:['A. Author'],identifiers:{arxiv_id:'1234.5678'}}),paperTitle:paper=>paper.title,$:id=>id==='selectedPaperCard'?card:insertButton,document:{createElement:()=>({textContent:''})}});
 assert.deepEqual(render.card.children.map(item=>item.textContent),['A Paper','v2']);
 assert.equal(render.insertButton.disabled,false);
});

test('literature review keeps the evidence-based hierarchical path and removes draft generation',()=>{
 const workspace=fs.readFileSync(path.join(root,'workspace.html'),'utf8');
 const workspaceJs=fs.readFileSync(path.join(root,'assets/workspace.js'),'utf8');
 assert.match(workspace,/id="planOutline"/);
 assert.doesNotMatch(workspace,/id="draftOutline"|生成写作初稿/);
 assert.match(workspaceJs,/literature-path-document/);
 assert.match(workspaceJs,/filter\(relation=>\(relation\.evidence\|\|\[\]\)\.length>=2\)/);
 assert.match(workspaceJs,/核对原文/);
});

test('citation numbering follows first appearance and reuses a number for repeated citations',()=>{
 const markers=[{dataset:{paperId:'paper-b'}},{dataset:{paperId:'paper-a'}},{dataset:{paperId:'paper-b'}},{dataset:{paperId:'paper-c'}}];
 const numbers=core.citationNumbers(markers);
 assert.equal(numbers.get('paper-b'),1);
 assert.equal(numbers.get('paper-a'),2);
 assert.equal(numbers.get('paper-c'),3);
 assert.equal(numbers.size,3);
});

test('bibliography formatting only uses metadata recorded in the paper library',()=>{
 assert.equal(core.bibliographyText({authors:['A. Author','B. Writer'],title:'A Paper',identifiers:{arxiv_id:'2401.00001',doi:'10.1000/example'}}),'A. Author, B. Writer. A Paper. DOI: 10.1000/example arXiv: 2401.00001');
 assert.equal(core.bibliographyText({title:'No Identifier'}),'No Identifier.');
 assert.equal(core.bibliographyText(null,'Saved title'),'Saved title.');
});

test('references render on their own final page and Word export inserts a page break',()=>{
 assert.match(html,/id="bibliographyPage"/);
 assert.match(js,/children\.push\(new docx\.Paragraph\(\{children:\[new docx\.PageBreak\(\)\]\}\)\)/);
 assert.match(css,/break-before:page;page-break-before:always/);
 assert.match(js,/localStorage\.setItem\(storageKey,value\)/);
});
