const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/../assets/tools-nav.js','utf8');
const home=fs.readFileSync(__dirname+'/../index.html','utf8');
const workspace=fs.readFileSync(__dirname+'/../workspace.html','utf8');
function cell(){return {hidden:false,textContent:'',value:'',closest:()=>null,classList:{add(){},toggle(){}}};}
function load(query='', replace=()=>{}, pathname='/'){
 const cells={};
 const document={body:cell(),title:'',getElementById:id=>cells[id]||=(cell()),querySelectorAll:()=>[],querySelector:selector=>selector==='[data-sidebar-collapse]'?null:cell()};
 document.body.classList.contains=()=>false;
 const window={};vm.runInNewContext(source,{window,document,location:{search:query,pathname,replace},URLSearchParams,matchMedia:()=>({matches:false})});
 return {api:window.TraceTools,document,cells};
}
test('tool definitions retain their individual routes and real controls',()=>{
 const {api}=load();const ids=api.tools.map(t=>t.id);
 assert.equal(new Set(ids).size,7);
 for(const id of ['online','recommend','tracking','code','references','graph'])assert.ok(!ids.includes(id));
 for(const tool of api.tools){
  const html=tool.kind==='home'?home:tool.kind==='page'?fs.readFileSync(__dirname+'/../writing.html','utf8'):workspace;
  assert.ok(html.includes('id="'+tool.control+'"'),tool.id+' control exists');
  const url=new URL(api.href(tool),'https://example.test');
  if(tool.kind==='page')assert.equal(url.pathname,'/writing');else assert.equal(url.searchParams.get('tool'),tool.id);
  if(tool.kind==='workspace')assert.ok(html.includes('data-panel="'+tool.panel+'"'));
 }
});
test('sidebar exposes research tools directly without a generic catalog or task entry',()=>{
 for(const pathname of ['/','/compare','/discover','/workspace']){
  const h=load(pathname==='/'?'?view=research':'',()=>{},pathname),host=cell();
  h.document.querySelectorAll=selector=>selector==='[data-tools-navigation]'?[host]:[];
  h.api.mount();
  for(const label of ['证据检索','论文对比分析','文献综述','论文写作','批量翻译','实验数据绘图'])assert.ok(host.innerHTML.includes(label),label+' is present on '+pathname);
  assert.ok(host.innerHTML.includes('href="/?view=research"'));
  assert.ok(host.innerHTML.includes('href="/compare"'));
  assert.ok(host.innerHTML.includes('href="/workspace?tab=review&tool=review"'));
  assert.ok(host.innerHTML.includes('href="/workspace?tab=translation&tool=translation"'));
  assert.ok(host.innerHTML.includes('href="/writing"'));
  assert.ok(!host.innerHTML.includes('全局任务中心'));
  assert.equal((host.innerHTML.match(/研究工具/g)||[]).length,0);
  assert.ok(!host.innerHTML.includes('target="_blank"'));
 }
});
test('all shell pages use the direct navigation host and keep section order',()=>{
 for(const file of ['index.html','compare.html','discover.html','workspace.html']){
  const html=fs.readFileSync(__dirname+'/../'+file,'utf8');
  assert.ok(html.indexOf('效率工具')<html.indexOf('科研应用'),file);
  assert.ok(html.includes('data-tools-navigation'),file);
 }
});
test('the standalone tool catalog is removed and its old generic route returns home',()=>{
 assert.ok(!home.includes('data-tools-catalog'));
 let redirected='';load('?view=tools',value=>{redirected=value;});
 assert.equal(redirected,'/?view=overview');
});
test('focused workspace tools show only their own cards and paper controls',()=>{
 const base=load();
 const tools=base.api.tools.filter(t=>t.kind==='workspace');
 for(const tool of tools){
  const h=load('?tool='+tool.id,()=>{},'/workspace');
  const cards=tools.map(t=>({id:t.control,hidden:false}));
  const intro={querySelector:()=>cell()};
  h.document.querySelectorAll=selector=>selector==='[data-panel] .workspace-card'?cards:[];
  h.document.querySelector=selector=>selector==='.workspace-selection>div'?intro:(h.cells[selector]||=cell());
  for(const item of tools)h.document.getElementById(item.control).closest=()=>cards.find(c=>c.id===item.control);
  h.document.getElementById('activePage').closest=()=>h.cells.pageLabel||=cell();
  assert.equal(h.api.applyWorkspace(),true);
  assert.equal(cards.find(c=>c.id===tool.control).hidden,false,tool.id);
  assert.ok(cards.filter(c=>!c.hidden).every(c=>[tool.control,...(tool.extra||[])].includes(c.id)),tool.id);
  assert.equal(h.cells['.workspace-selection'].hidden,tool.selection==='none',tool.id);
  assert.equal(h.cells.paperChoices.hidden,tool.selection!=='multi',tool.id);
  assert.equal(h.cells['.workspace-tabs'].hidden,true,tool.id);
 }
});
test('evidence search remains on its native route and legacy task pages route to the global launcher',()=>{
 let redirected='';
 const h=load('?view=research',value=>{redirected=value;});
 assert.equal(redirected,'');
  let taskRedirect='';load('?tab=jobs',value=>{taskRedirect=value;},'/workspace');
  assert.equal(taskRedirect,'/?view=overview');
  assert.match(fs.readFileSync(__dirname+'/../assets/global-tasks.js','utf8'),/全局任务中心/);
  assert.match(fs.readFileSync(__dirname+'/../assets/global-tasks.js','utf8'),/继续未完成步骤/);
});
test('legacy removed-tool links still redirect to current destinations',()=>{
 for(const [query,destination] of [
  ['?tool=online&query=Graph+Neural+Networks','/discover?mode=exact&query=Graph%20Neural%20Networks'],
  ['?tool=recommend','/?view=library'],
  ['?tool=tracking','/discover'],
  ['?tool=outline','/workspace?tab=review'],
  ['?tool=code','/?view=library'],
  ['?tool=references','/?view=library'],
  ['?tool=graph','/workspace?tab=review&tool=review'],
  ['?tool=diagram','/?view=overview'],
  ['?tool=code&paper=paper-7&page=4','/reader/paper-7?page=4&tool=code'],
  ['?tool=references&paper=paper-8&page=2','/reader/paper-8?page=2&tool=citations']
 ]){
  let redirected='';load(query,value=>{redirected=value;});assert.equal(redirected,destination);
 }
});
test('writing and five-step review routes remain available',()=>{
 const {api}=load();
 assert.equal(api.href(api.tools.find(tool=>tool.id==='writing')),'/writing');
 assert.equal(api.tools.find(tool=>tool.id==='review').name,'五步 SOP 文献综述');
});

test('paper metadata, reparse, version comparison and archive restore live in the library row menu',()=>{
 const app=fs.readFileSync(__dirname+'/../assets/app.js','utf8');
 assert.match(app,/data-library-action="edit"/);
 assert.match(app,/data-library-action="reparse"/);
 assert.match(app,/data-library-action="versions"/);
 assert.match(app,/\/api\/library\/version-diff/);
 assert.match(app,/\/api\/library\/archives/);
 assert.match(app,/\/restore/);
 assert.doesNotMatch(workspace,/data-panel="versions"/);
 assert.doesNotMatch(workspace,/批量 PDF 导入/);
 assert.doesNotMatch(workspace,/可编辑研究架构图/);
});

test('global task manager is present in top-level headers across feature pages',()=>{
 for(const file of ['index.html','workspace.html','compare.html','discover.html','notes.html','reader.html','workbench.html','writing.html']){
  const html=fs.readFileSync(__dirname+'/../'+file,'utf8');
  assert.match(html,/global-tasks\.js\?v=/,file);
  assert.match(html,/global-tasks\.css\?v=/,file);
 }
 const tasks=fs.readFileSync(__dirname+'/../assets/global-tasks.js','utf8');
 assert.match(tasks,/\/api\/jobs/);
 assert.match(tasks,/\/resume/);
 assert.match(tasks,/files\/.*resolve/);
 assert.match(tasks,/global-task-widget-floating/);
 assert.match(tasks,/MutationObserver/);
});
