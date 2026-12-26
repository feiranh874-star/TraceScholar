(() => {
  'use strict';
  const legacy = new URLSearchParams(location.search).get('tool');
  if (legacy === 'online') {
    const query = new URLSearchParams(location.search).get('query');
    location.replace('/discover?mode=exact' + (query ? '&query=' + encodeURIComponent(query) : ''));
    return;
  }
  if (legacy === 'recommend') { location.replace('/?view=library'); return; }
  if (legacy === 'tracking') { location.replace('/discover'); return; }
  if (legacy === 'outline') { location.replace('/workspace?tab=review'); return; }
  if (legacy === 'graph') { location.replace('/workspace?tab=review&tool=review'); return; }
  if (legacy === 'versions' || legacy === 'metadata' || legacy === 'archives') { location.replace('/?view=library'); return; }
  if (legacy === 'batch') { location.replace('/?view=import'); return; }
  if (legacy === 'diagram') { location.replace('/?view=overview'); return; }
  if (legacy === 'code' || legacy === 'references') {
    const params = new URLSearchParams(location.search);
    const paper = params.get('paper');
    if (paper) {
      const tool = legacy === 'code' ? 'code' : 'citations';
      location.replace('/reader/' + encodeURIComponent(paper) + '?page=' + encodeURIComponent(params.get('page') || '1') + '&tool=' + tool);
    } else location.replace('/?view=library');
    return;
  }
  const routeParams = new URLSearchParams(location.search);
  if (location.pathname === '/' && routeParams.get('view') === 'tools' && !routeParams.get('tool')) {
    location.replace('/?view=overview');
    return;
  }
  if ((location.pathname.replace(/\/$/,'')||'/') === '/workspace' && (routeParams.get('tab') === 'jobs' || routeParams.get('tool') === 'jobs')) {
    location.replace('/?view=overview');
    return;
  }
  const tools = [
    {id:'layout', name:'图表与公式识别', group:'阅读与核对', kind:'workspace', panel:'layout', control:'analyzePage', selection:'page', description:'选择论文和原始页码，对照原图查看表格、图片和公式。'},
    {id:'translation', name:'批量翻译', group:'阅读与核对', kind:'workspace', panel:'translation', control:'translateDocument', selection:'multi', description:'勾选多篇论文，核对各自总页数后，批量翻译指定页面或全文。'},
    {id:'writing', name:'论文写作', group:'研究与写作', kind:'page', control:'paperEditor', selection:'none', description:'在独立写作区撰写论文，从论文库插入引用并自动维护文中编号和文末参考文献。'},
    {id:'agent', name:'分步研究助手', group:'研究与写作', kind:'workspace', panel:'agent', control:'runAgent', extra:['loadRuns'], selection:'multi', description:'勾选论文并提出问题，让助手分步查资料，查看执行记录与来源。'},
    {id:'review', name:'五步 SOP 文献综述', group:'研究与写作', kind:'workspace', panel:'review', control:'generateLiteratureReview', extra:['planOutline','draftOutline'], selection:'multi', description:'最多选择 10 篇或一个收藏夹。每篇单独生成完整五步 SOP，全部完成后再整理跨论文关系与总结合段。'},
    {id:'claim', name:'研究方向核对', group:'研究与写作', kind:'workspace', panel:'review', control:'collectClaim', selection:'multi', description:'用所选论文的原文证据核对研究方向，查看已有成果和不足。'},
    {id:'chart', name:'CSV 图表与图注', group:'图表与数据', kind:'home', control:'buildChart', selection:'none', description:'上传自己的实验 CSV，生成图表、图注与可复现绘图脚本。'},
  ];
  const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const href = tool => tool.kind === 'home' ? '/?view=tools&tool='+tool.id : tool.kind === 'page' ? '/'+tool.id : '/workspace?tab='+tool.panel+'&tool='+tool.id;
  function current() { const q=new URLSearchParams(location.search);return tools.find(t => t.id === (q.get('tool')|| (q.get('tab')==='translation'?'translation':null))); }
  function initSidebar() {
    const button=document.querySelector('[data-sidebar-collapse]');
    if(button) {
      const storageKey='tracescholar-sidebar-collapsed';
      const setCollapsed=(collapsed,save=false)=>{
        document.body.classList.toggle('sidebar-is-collapsed',collapsed);
        const label=collapsed?'展开侧边栏':'收起侧边栏';
        button.setAttribute('aria-label',label);
        button.setAttribute('title',label);
        button.setAttribute('aria-expanded',String(!collapsed));
        if(save)try{localStorage.setItem(storageKey,String(collapsed));}catch{}
      };
      let collapsed=false;
      try{collapsed=localStorage.getItem(storageKey)==='true';}catch{}
      setCollapsed(collapsed);
      button.onclick=()=>setCollapsed(!document.body.classList.contains('sidebar-is-collapsed'),true);
    }

    const mobileButtons=Array.from(typeof document.querySelectorAll==='function'?document.querySelectorAll('[data-sidebar-mobile]'):[]);
    if(!mobileButtons.length)return;
    const sidebar=document.querySelector('.sidebar');
    const closeMobileSidebar=()=>{
      sidebar.classList.remove('is-open');
      document.body.classList.remove('nav-open');
      mobileButtons.forEach(item=>{
        item.setAttribute('aria-expanded','false');
        item.setAttribute('aria-label','打开导航');
      });
    };
    mobileButtons.forEach(item=>item.addEventListener('click',()=>{
      const open=!sidebar.classList.contains('is-open');
      sidebar.classList.toggle('is-open',open);
      document.body.classList.toggle('nav-open',open);
      mobileButtons.forEach(button=>{
        button.setAttribute('aria-expanded',String(open));
        button.setAttribute('aria-label',open?'关闭导航':'打开导航');
      });
    }));
    document.addEventListener('click',event=>{
      if(document.body.classList.contains('nav-open')&&!event.target.closest('.sidebar,[data-sidebar-mobile]'))closeMobileSidebar();
    });
    document.addEventListener('keydown',event=>{
      if(event.key==='Escape')closeMobileSidebar();
    });
  }
  function navigation() {
    const params=new URLSearchParams(location.search);
    const path=location.pathname.replace(/\/$/,'')||'/';
    const homePage=path==='/' && !document.body.classList.contains('has-tool-sidebar');
    const entries=[
      {id:'research',label:'证据检索',icon:'◉',href:'/?view=research',active:homePage&&params.get('view')==='research'},
      {id:'compare',label:'论文对比分析',icon:'⇄',href:'/compare',active:path==='/compare'},
      {id:'review',label:'文献综述',icon:'◫',href:'/workspace?tab=review&tool=review',active:path==='/workspace'&&params.get('tool')==='review'},
      {id:'writing',label:'论文写作',icon:'✍︎',href:'/writing',active:path==='/writing'},
      {id:'translation',label:'批量翻译',icon:'文',href:'/workspace?tab=translation&tool=translation',active:path==='/workspace'&&params.get('tool')==='translation'},
      {id:'chart',label:'实验数据绘图',icon:'▥',href:'/?view=tools&tool=chart',active:homePage&&params.get('tool')==='chart',optional:true},
    ];
    const link=item=>'<a class="nav-item'+(item.active?' is-active':'')+'" href="'+item.href+'"'+(item.active?' aria-current="page"':'')+'><span class="nav-icon" aria-hidden="true">'+item.icon+'</span>'+item.label+(item.optional?'<span class="nav-optional">可选</span>':'')+'</a>';
    return '<nav class="tools-navigation" aria-label="科研应用">'+entries.map(link).join('')+'</nav>';
  }
  function mount() {
    document.querySelectorAll('[data-tools-navigation]').forEach(host => {
      host.innerHTML=navigation();
    });
    document.querySelectorAll('[data-tools-catalog]').forEach(host => {
      host.innerHTML=[...new Set(tools.map(t=>t.group))].map(group=>'<section class="tool-catalog-group"><h3>'+group+'</h3><div class="tool-catalog-grid">'+tools.filter(t=>t.group===group).map(t=>'<a class="tool-catalog-card" href="'+href(t)+'" target="_blank" rel="noopener"><strong>'+t.name+'<span aria-hidden="true">↗</span></strong><p>'+esc(t.description)+'</p></a>').join('')+'</div></section>').join('');
    });
    if(typeof fetch==='function' && document.querySelector('[data-sidebar-api-state]')) {
      fetch('/health',{headers:{Accept:'application/json'}}).then(response=>{
        if(!response.ok)throw new Error('服务未连接');
        return response.json();
      }).then(()=>{
        document.querySelectorAll('[data-sidebar-api-state]').forEach(host=>{
          host.innerHTML='<span class="status-dot is-online"></span><div><strong>服务已连接</strong><small>演示账号共享资料库</small></div>';
        });
      }).catch(()=>{
        document.querySelectorAll('[data-sidebar-api-state]').forEach(host=>{
          host.innerHTML='<span class="status-dot is-offline"></span><div><strong>服务未连接</strong><small>请检查后端服务</small></div>';
        });
      });
    }
    if(typeof fetch==='function' && document.querySelector('[data-sidebar-paper-count]')) {
      fetch('/api/papers?limit=1',{cache:'no-store'}).then(response=>response.ok?response.json():null).then(data=>{
        if(!data)return;
        document.querySelectorAll('[data-sidebar-paper-count]').forEach(count=>{count.textContent=String(data.total??0);});
      }).catch(()=>{});
    }
  }
  function applyHome() {
    const tool=current(), focused=tool?.kind==='home';
    const host=document.getElementById('view-tools');
    if(!host)return;
    host.classList.toggle('is-focused-tool',focused);
    const catalog=host.querySelector('[data-tools-catalog]');
    if(catalog)catalog.hidden=true;
    host.querySelector('.tools-selection').hidden=!focused || tool.selection==='none';
    host.querySelector('.tool-grid').hidden=!focused;
    host.querySelectorAll('.tool-panel').forEach(card=>{card.hidden=!focused || !card.querySelector('#'+tool.control);});
    document.getElementById('toolPageTitle').textContent=focused?tool.name:'实验数据绘图';
    document.getElementById('toolPageDescription').textContent=focused?tool.description:'上传实验 CSV，生成图表、图注和可复现脚本。';
    if(focused){
      document.getElementById('pageTitle').textContent=tool.name;
      document.title=tool.name+' · TraceScholar';
      const hint=host.querySelector('.tools-selection .tool-hint');
      hint.textContent='请按当前工具说明选择论文并开始操作。';
    }
  }
  function applyWorkspace(tool=current()) {
    if(tool?.kind!=='workspace')return false;
    document.body.classList.add('is-focused-workspace');
    document.querySelector('.workspace-header h1').textContent=tool.name;
    document.querySelector('.workspace-header p').textContent=tool.description;
    document.title=tool.name+' · TraceScholar';
    document.querySelectorAll('[data-panel]').forEach(panel=>panel.classList.toggle('is-active',panel.dataset.panel===tool.panel));
    const cards=[tool.control,...(tool.extra||[])].map(id=>document.getElementById(id)?.closest('.workspace-card'));
    document.querySelectorAll('[data-panel] .workspace-card').forEach(card=>{card.hidden=!cards.includes(card);});
    document.querySelectorAll('.workspace-task-guide').forEach(guide=>{guide.hidden=true;});
    document.querySelector('.workspace-selection').hidden=tool.selection==='none';
    document.getElementById('paperChoices').hidden=tool.selection!=='multi';
    document.getElementById('workspacePaperSearch').hidden=tool.selection!=='multi';
    document.querySelector('.workspace-target-row').hidden=!['single','page'].includes(tool.selection);
    document.getElementById('activePage').closest('label').hidden=tool.selection!=='page';
    const intro=document.querySelector('.workspace-selection>div');
    intro.querySelector('h2').textContent=tool.selection==='multi'?'选择研究论文':'选择目标论文';
    intro.querySelector('p').textContent=tool.selection==='multi'?'勾选本次任务需要使用的已入库论文。':'从论文库选择需要处理的论文。';
    document.querySelector('.workspace-beginner').hidden=true;
    document.querySelector('.workspace-tabs').hidden=true;
    document.getElementById('reloadLibrary').hidden=tool.selection==='none';
    return true;
  }
  window.TraceTools={tools,href,current,mount,applyHome,applyWorkspace};
  mount();
  initSidebar();
})();
