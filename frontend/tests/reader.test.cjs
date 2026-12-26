const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const reader = fs.readFileSync(path.join(__dirname, '../assets/reader.js'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '../assets/app.js'), 'utf8');
function pollHarness(job, error) {
  const cells = {}, calls = [], timers = [];
  const state = {page:1,ocrPage:null,poll:null};
  const context = {state,paperId:'sample',clearTimeout(){},setTimeout(fn,ms){timers.push(ms);return ms;},
    el:id=>cells[id]||=( {} ),request:async()=>{if(error)throw error;return job;},
    renderOcr:value=>calls.push(['render',value]),refreshText:async()=>calls.push(['text']),refreshPaper:async()=>calls.push(['metadata'])};
  const start=reader.indexOf('  async function pollOcr()');
  const end=reader.indexOf('  async function startOcr()',start);
  const poll=vm.runInNewContext(`${reader.slice(start,end)}\npollOcr`,context);
  return {poll,state,cells,calls,timers};
}
test('OCR refreshes completed current page while other pages still run',async()=>{
  const h=pollHarness({status:'running',remaining_pages:[2,3]});
  await h.poll();
  assert.deepEqual(h.calls.map(c=>c[0]),['render','text']);
  assert.equal(h.state.ocrPage,1);
  assert.deepEqual(h.timers,[2000]);
});
test('OCR completion refreshes metadata and text without scheduling more polls',async()=>{
  const h=pollHarness({status:'done',remaining_pages:[]});
  await h.poll();
  assert.ok(h.calls.some(c=>c[0]==='metadata'));
  assert.deepEqual(h.timers,[]);
});
test('OCR network interruption reconnects without enabling duplicate starts',async()=>{
  const h=pollHarness(null,new Error('offline'));
  await h.poll();
  assert.equal(h.cells.ocrButton.disabled,true);
  assert.deepEqual(h.timers,[5000]);
});
test('OCR stops polling deleted papers',async()=>{
  const error=new Error('不存在');error.status=404;
  const h=pollHarness(null,error);
  await h.poll();
  assert.match(h.cells.ocrDetail.textContent,/返回论文库/);
  assert.deepEqual(h.timers,[]);
});
test('evidence opens a new tab and preserves page and return destination',()=>{
  const start=app.indexOf('  function openPaper('),end=app.indexOf('  function setImportCollection(',start);
  let url, target, features;
  const open=vm.runInNewContext(`${app.slice(start,end)}\nopenPaper`,{state:{activeView:'research'},URLSearchParams,window:{open:(value,t,f)=>{url=value;target=t;features=f;}}});
  open('paper-id',null,4);
  assert.equal(url,'/reader/paper-id?page=4&from=research');
  assert.equal(target,'_blank');assert.equal(features,'noopener');
});
test('fit width fills the reader frame while whole-page mode fits both dimensions',()=>{
  const cells={originalPdfImage:{naturalWidth:600,naturalHeight:800,style:{}},readerCanvas:{clientWidth:820,clientHeight:510},readerZoomLabel:{},fitPage:{setAttribute(){}},fitWidth:{setAttribute(){}}};
  const state={fit:false,zoom:100};
  const start=reader.indexOf('  function fitImage()'),end=reader.indexOf('  async function refreshText',start);
  const fit=vm.runInNewContext(`${reader.slice(start,end)}\nfitImage`,{state,el:id=>cells[id]});
  fit();assert.equal(cells.originalPdfImage.style.width,'812px');assert.equal(cells.readerZoomLabel.textContent,'宽度');
  state.fit=true;fit();assert.equal(cells.originalPdfImage.style.width,'377px');assert.equal(cells.readerZoomLabel.textContent,'整页');
  state.fit=false;state.zoom=150;fit();assert.equal(cells.originalPdfImage.style.width,'1218px');
});

test('reader page exposes the note action in its top header beside the original PDF',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../reader.html'),'utf8');
 const header=html.slice(html.indexOf('<header class="reader-header">'),html.indexOf('</header>'));
 assert.match(header,/id="openResearchNotes"[^>]*>去写作/);
 assert.match(header,/id="originalPdfLink"/);
 assert.ok(header.indexOf('id="openResearchNotes"')<header.indexOf('id="originalPdfLink"'));
 assert.doesNotMatch(html.slice(html.indexOf('reader-workspace-actions'),html.indexOf('reader-quick-overview')),/id="openResearchNotes"/);
 assert.match(html,/id="collectWritingMaterial"/);
 assert.match(html,/id="writingMaterialDialog"/);
 assert.match(reader,/new URLSearchParams\(\{paper:paperId,page:String\(state\.page\),return:returnPath\}\)/);
 assert.match(reader,/const destination='\/writing\?'/);
});

test('reader header keeps compact paper status and removes the redundant metadata dropdown',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../reader.html'),'utf8');
 const header=html.slice(html.indexOf('<header class="reader-header">'),html.indexOf('</header>'));
 assert.match(header,/class="reader-heading-line"/);
 assert.match(header,/id="readerHeaderMeta"/);
 assert.doesNotMatch(header,/section-kicker/);
 assert.doesNotMatch(html,/论文信息与版本提示|id="readerMetadata"/);
});

test('embedded reader exposes a collapsible compact paper header',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../reader.html'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../assets/reader.css'),'utf8');
 const js=fs.readFileSync(path.join(__dirname,'../assets/reader.js'),'utf8');
 assert.match(html,/id="toggleReaderHeader"/);
 assert.match(html,/aria-controls="readerHeading"/);
 assert.match(js,/params\.get\('embedded'\)==='1'/);
 assert.match(js,/reader-header-collapsed/);
 assert.match(css,/\.reader-embedded\.reader-header-collapsed \.reader-heading p/);
});

test('reader keeps the paper full-screen and switches auxiliary tools in one panel',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../reader.html'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../assets/reader.css'),'utf8');
 const js=fs.readFileSync(path.join(__dirname,'../assets/reader.js'),'utf8');
 assert.match(html,/id="readerSplit"/);
 assert.match(html,/role="tablist"[^>]*aria-label="辅助功能切换"/);
 for (const id of ['readerToolText','readerToolOverview','readerToolTranslation','readerToolCitations','readerToolFigures','readerToolCode']) assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(html,/id="currentPageReferenceItems"/);
 assert.match(js,/TraceReaderTools = \{ activate: activateReaderTool \}/);
 assert.match(js,/reader-paper-fr/);
 assert.match(css,/grid-template-columns:minmax\(0,var\(--reader-paper-fr\)\)/);
});

test('reader retains reference and code tools and can open them from legacy tool links',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../reader.html'),'utf8');
 const js=fs.readFileSync(path.join(__dirname,'../assets/reader.js'),'utf8');
 assert.match(html,/data-reader-tool="citations"/);
 assert.match(html,/data-reader-tool="code"/);
 assert.match(html,/id="findCode"/);
 assert.match(js,/activateReaderTool\(params\.get\('tool'\) \|\| 'text'\)/);
 assert.match(html,/id="batchTranslateLink"/);
});

test('reader places page navigation in the lower document caption',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../reader.html'),'utf8');
 const caption=html.slice(html.indexOf('<div class="reader-document-caption"'),html.indexOf('</section>',html.indexOf('<div class="reader-document-caption"')));
 const toolbar=html.slice(html.indexOf('<div class="reader-document-toolbar"'),html.indexOf('</div>',html.indexOf('<div class="reader-document-toolbar"'))+6);
 assert.match(caption,/class="page-controls"/);
 assert.doesNotMatch(toolbar,/class="page-controls"/);
});

test('translation panes have a shared fixed-height scroll frame and no redundant helper copy',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../reader.html'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../assets/reader.css'),'utf8');
 assert.doesNotMatch(html,/选中“本页文字”中的连续原文可翻译段落/);
 assert.match(css,/\.reader-bilingual \{ grid-template-rows:minmax\(280px,clamp\(300px,45vh,520px\)\)/);
 assert.match(css,/\.reader-bilingual textarea, \.reader-bilingual \.reader-translation-result \{ height:100%; min-height:0; max-height:none/);
 assert.match(css,/\.reader-tool-panel#readerToolTranslation > \.reader-info\.reader-translation \{ height:100%; min-height:0; display:flex; flex-direction:column; \}/);
 assert.match(css,/\.reader-tool-panel#readerToolTranslation \.reader-bilingual \{ flex:1 1 auto; min-height:0; grid-template-rows:minmax\(280px,1fr\); \}/);
});

test('reader tools heading keeps only the current-page title',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../reader.html'),'utf8');
 const heading=html.slice(html.indexOf('<div class="reader-tools-heading"'),html.indexOf('</div>',html.indexOf('<div class="reader-tools-heading"'))+6);
 assert.match(heading,/<h2>当前页工具<\/h2>/);
 assert.doesNotMatch(heading,/论文辅助功能|section-kicker/);
});
