const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/../assets/tools-nav.js','utf8');
const home=fs.readFileSync(__dirname+'/../index.html','utf8');
const workspace=fs.readFileSync(__dirname+'/../workspace.html','utf8');
function cell(){return {hidden:false,textContent:'',value:'',closest:()=>null,classList:{add(){},toggle(){}}};}
function load(query='', replace=()=>{}){
 const cells={},cards={},selectionIntro={querySelector:()=>cell()};
 const document={body:cell(),title:'',getElementById:id=>cells[id]||=(cell()),querySelectorAll:()=>[],querySelector:selector=>selector==='[data-sidebar-collapse]'?null:cell()};
 document.body.classList.contains=()=>false;
 const window={};vm.runInNewContext(source,{window,document,location:{search:query,pathname:'/',replace},URLSearchParams,matchMedia:()=>({matches:false})});
 return {api:window.TraceTools,document,cells,cards,selectionIntro};
}
test('all tools have unique independently addressable pages and real controls',()=>{
 const {api}=load();const ids=api.tools.map(t=>t.id);
 assert.equal(new Set(ids).size,13);
 for(const id of ['online','recommend','tracking','code','references','graph']) assert.ok(!ids.includes(id));
 for(const tool of api.tools){
  const html=tool.kind==='home'?home:tool.kind==='page'?fs.readFileSync(__dirname+'/../writing.html','utf8'):workspace;
  assert.ok(html.includes('id="'+tool.control+'"'),tool.id+' control exists');
  const url=new URL(api.href(tool),'https://example.test');
  if(tool.kind==='page')assert.equal(url.pathname,'/writing');else assert.equal(url.searchParams.get('tool'),tool.id);
  if(tool.kind==='workspace')assert.ok(html.includes('data-panel="'+tool.panel+'"'));
 }
});
test('sidebar keeps a single research-tools entry under research applications',()=>{
 for(const query of ['', '?view=tools', '?tool=translation']){
  const h=load(query),host=cell();
  h.document.querySelectorAll=selector=>selector==='[data-tools-navigation]'?[host]:[];
  h.api.mount();
  assert.equal((host.innerHTML.match(/<a /g)||[]).length,1);
  assert.ok(host.innerHTML.includes('href="/?view=tools"'));
  assert.ok(host.innerHTML.includes('研究工具'));
  assert.ok(!host.innerHTML.includes('href="/compare"'));
  assert.ok(!host.innerHTML.includes('论文对比分析'));
  assert.ok(!host.innerHTML.includes('引用图谱'));
  assert.ok(!host.innerHTML.includes('<details'));
  assert.ok(!host.innerHTML.includes('<summary'));
  assert.ok(!host.innerHTML.includes('target="_blank"'));
 }
});
test('all app sidebars place efficiency tools before research applications',()=>{
 for(const file of ['index.html','compare.html','discover.html','workspace.html']){
  const html=fs.readFileSync(__dirname+'/../'+file,'utf8');
  assert.ok(html.indexOf('效率工具')<html.indexOf('科研应用'),file);
  assert.ok(!html.includes('>证据检索</a>') || file==='index.html',file);
  assert.ok(html.includes('data-tools-navigation'),file);
 }
});
test('the full catalog keeps all 13 individual tool links opening separately',()=>{
 const h=load(),host=cell();
 h.document.querySelectorAll=selector=>selector==='[data-tools-catalog]'?[host]:[];
 h.api.mount();
 assert.equal((host.innerHTML.match(/class="tool-catalog-card"/g)||[]).length,13);
 assert.equal((host.innerHTML.match(/target="_blank"/g)||[]).length,13);
 for(const tool of h.api.tools)assert.ok(host.innerHTML.includes('href="'+h.api.href(tool)+'"'));
});
test('workspace pages show only their own cards and the required paper controls',()=>{
 const base=load();
 const tools=base.api.tools.filter(t=>t.kind==='workspace');
 for(const tool of tools){
  const h=load('?tool='+tool.id);
  const cards=tools.map(t=>({id:t.control,hidden:false}));
  h.document.querySelectorAll=selector=>selector==='[data-panel] .workspace-card'?cards:[];
  h.document.querySelector=selector=>selector==='.workspace-selection>div'?h.selectionIntro:(h.cells[selector]||=cell());
  for(const item of tools)h.document.getElementById(item.control).closest=()=>cards.find(c=>c.id===item.control);
  h.document.getElementById('activePage').closest=()=>h.cells.pageLabel||=cell();
  assert.equal(h.api.applyWorkspace(),true);
  assert.equal(cards.find(c=>c.id===tool.control).hidden,false,tool.id);
  assert.ok(cards.filter(c=>!c.hidden).every(c=>[tool.control,...(tool.extra||[])].includes(c.id)),tool.id);
  assert.equal(h.cells['.workspace-selection'].hidden,tool.selection==='none',tool.id);
  assert.equal(h.cells['paperChoices'].hidden,tool.selection!=='multi',tool.id);
  assert.equal(h.cells['.workspace-tabs'].hidden,true);
 }
});
test('legacy URLs remain unfocused instead of hiding their original controls',()=>{
 const h=load('?tab=discovery');assert.equal(h.api.applyWorkspace(),false);
});

test('removed research tools redirect old links to their replacement pages',()=>{
 for(const [query,destination] of [
  ['?tool=online&query=Graph+Neural+Networks','/discover?mode=exact&query=Graph%20Neural%20Networks'],
  ['?tool=recommend','/?view=library'],
  ['?tool=tracking','/discover'],
  ['?tool=outline','/workspace?tab=review'],
  ['?tool=code','/?view=library'],
  ['?tool=references','/?view=library'],
  ['?tool=graph','/workspace?tab=review&tool=review'],
  ['?tool=code&paper=paper-7&page=4','/reader/paper-7?page=4&tool=code'],
  ['?tool=references&paper=paper-8&page=2','/reader/paper-8?page=2&tool=citations']
 ]){
  let redirected='';load(query,value=>{redirected=value;});assert.equal(redirected,destination);
 }
});

test('paper writing is a standalone tool and the five-step review remains in the catalog',()=>{
 const {api}=load();
 assert.equal(api.href(api.tools.find(tool=>tool.id==='writing')),'/writing');
 assert.equal(api.tools.find(tool=>tool.id==='review').name,'五步 SOP 文献综述');
 assert.equal(api.tools.find(tool=>tool.id==='review').name,'五步 SOP 文献综述');
});


test('the five-step review contains separated citation evidence and writing actions',()=>{
 const html=fs.readFileSync(__dirname+'/../workspace.html','utf8');
 const js=fs.readFileSync(__dirname+'/../assets/workspace.js','utf8');
 assert.match(html,/id="saveLiteratureReviewNote"/);
 assert.match(html,/id="planOutline"/);
 assert.match(html,/id="draftOutline"/);
 assert.match(html,/不必先生成综述/);
 assert.match(js,/真实引用关系/);
 assert.match(js,/AI 推断的技术关系/);
 assert.match(js,/两端原文依据/);
 assert.match(js,/literature-path-tree/);
 assert.ok(!home.includes('id="planOutline"'));
});

test('the old evidence-search navigation route returns to the paper library',()=>{
 let redirected='';load('?view=research',value=>{redirected=value;});assert.equal(redirected,'/?view=library');
});

test('sidebar can collapse and expand, restores the preference, and works when storage is unavailable',()=>{
 const code=source.slice(source.indexOf('  function initSidebar()'),source.indexOf('  function navigation()'))+'\ninitSidebar';
 for(const blocked of [false,true]){
  const classes=new Set(),attributes={},saved={};
  const button={setAttribute:(key,value)=>{attributes[key]=value;}};
  const storage={getItem(){if(blocked)throw Error('blocked');return 'true';},setItem(key,value){if(blocked)throw Error('blocked');saved[key]=value;}};
  const init=vm.runInNewContext(code,{document:{querySelector:()=>button,body:{classList:{toggle:(name,on)=>on?classes.add(name):classes.delete(name),contains:name=>classes.has(name)}}},localStorage:storage});
  init();
  assert.equal(classes.has('sidebar-is-collapsed'),!blocked);
  button.onclick();assert.equal(attributes['aria-expanded'],blocked?'false':'true');
  button.onclick();assert.equal(attributes['aria-label'],blocked?'收起侧边栏':'展开侧边栏');
  if(!blocked)assert.equal(saved['tracescholar-sidebar-collapsed'],'true');
 }
});

test('old translation URLs resolve to the dedicated multiple-paper batch tool',()=>{
 const h=load('?tab=translation&paper=sample&page=3');
 assert.equal(h.api.current().id,'translation');
 assert.equal(h.api.current().name,'批量翻译');
 assert.equal(h.api.current().selection,'multi');
});
