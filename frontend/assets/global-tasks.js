(() => {
  'use strict';
  if (window.self !== window.top) return;
  if (document.querySelector('.global-task-widget')) return;
  const appTopbar = document.querySelector('.topbar');
  const appTopActions = appTopbar?.querySelector('.top-actions');
  const host = appTopbar ? appTopActions : [
    '.workspace-header', '.compare-heading', '.discover-header',
    '.notes-header', '.reader-header-actions', '.wb-header', '.writing-header'
  ].map(selector => document.querySelector(selector)).find(Boolean);
  if (!host) return;

  const widget = document.createElement('div');
  widget.className = 'global-task-widget';
  widget.innerHTML = '<button type="button" class="global-task-trigger" data-global-task-trigger aria-expanded="false" aria-haspopup="dialog" aria-label="打开全局任务中心" title="全局任务中心"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5"/><path d="M8 2v4M16 2v4"/></svg><span>任务</span><span class="global-task-count" data-global-task-count hidden></span></button><section class="global-task-popover" data-global-task-popover role="dialog" aria-label="全局任务中心" hidden><header><div class="global-task-heading"><strong>全局任务中心</strong><small>导入、翻译、解析等任务</small></div><button class="global-task-refresh" type="button" data-global-task-refresh>刷新</button></header><div class="global-task-list" data-global-task-list aria-live="polite"><p class="global-task-empty">正在读取任务…</p></div></section>';
  host.append(widget);
  if (appTopbar && appTopActions) {
    const syncAppPlacement = () => {
      const compact = appTopbar.classList.contains('is-compact');
      if (compact) {
        if (widget.parentNode !== document.body) document.body.append(widget);
        widget.classList.add('global-task-widget-floating');
      } else {
        if (widget.parentNode !== appTopActions) appTopActions.append(widget);
        widget.classList.remove('global-task-widget-floating');
      }
    };
    syncAppPlacement();
    if (typeof MutationObserver === 'function') {
      new MutationObserver(syncAppPlacement).observe(appTopbar, {attributes:true,attributeFilter:['class']});
    }
  }

  const trigger = widget.querySelector('[data-global-task-trigger]');
  const popover = widget.querySelector('[data-global-task-popover]');
  const list = widget.querySelector('[data-global-task-list]');
  const count = widget.querySelector('[data-global-task-count]');
  const refreshButton = widget.querySelector('[data-global-task-refresh]');
  let timer = null;
  let items = [];
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const typeLabel = {translate:'分页翻译',translate_batch:'批量翻译',parse:'重新解析',batch:'批量导入',vision:'视觉图表与公式识别'};
  const statusLabel = {queued:'等待中',running:'进行中',done:'已完成',completed:'已完成',succeeded:'已完成',failed:'失败',interrupted:'已中断',cancelled:'已取消'};
  const active = () => items.some(item => ['queued','running'].includes(item.status));
  function updateCount() {
    const number = items.filter(item => ['queued','running','failed','interrupted'].includes(item.status)).length;
    count.hidden = number === 0;
    count.textContent = number > 99 ? '99+' : String(number);
    trigger.title = number ? `全局任务中心，有 ${number} 项待关注任务` : '全局任务中心';
  }
  function fileRows(item) {
    const files = item.result?.files || item.file_results || [];
    return files.map(file => '<p class="global-task-file">'+escape(file.filename)+' · '+escape(file.status)+(file.status===409?' · 版本冲突':'')+(file.error?' · '+escape(file.error):'')+'</p>'+(
      file.status===409?'<div class="global-task-actions"><button type="button" data-task-action="resolve" data-task-id="'+escape(item.id)+'" data-task-index="'+escape(file.index)+'" data-task-resolution="keep_both">保留两个版本</button><button type="button" data-task-action="resolve" data-task-id="'+escape(item.id)+'" data-task-index="'+escape(file.index)+'" data-task-resolution="cancel">取消这篇</button></div>':''
    )).join('');
  }
  function render() {
    updateCount();
    if (!items.length) { list.innerHTML='<p class="global-task-empty">当前没有任务。导入论文、翻译或重新解析后，任务进度会显示在这里。</p>'; return; }
    list.innerHTML=items.slice(0,30).map(item=>{
      const progress=Math.max(0,Number(item.progress)||0),total=Math.max(1,Number(item.total)||1);
      const resume=['failed','interrupted'].includes(item.status)?'<button type="button" data-task-action="resume" data-task-id="'+escape(item.id)+'">继续未完成步骤</button>':'';
      const discard=['running','queued'].includes(item.status)?'':'<button type="button" data-task-action="discard" data-task-id="'+escape(item.id)+'">清除记录</button>';
      return '<article class="global-task-card"><div class="global-task-card-head"><strong>'+escape(typeLabel[item.kind]||item.kind||'后台任务')+'</strong><span>'+escape(statusLabel[item.status]||item.status||'未知')+'</span></div><small>'+escape(item.id)+'</small><progress value="'+Math.min(progress,total)+'" max="'+total+'"></progress><p>'+escape(item.message||'')+' · '+progress+'/'+(item.total||'?')+'</p>'+fileRows(item)+(resume||discard?'<div class="global-task-actions">'+resume+discard+'</div>':'')+'</article>';
    }).join('');
  }
  function schedule() {
    clearTimeout(timer);
    if (active() || !popover.hidden) timer=setTimeout(()=>load().catch(()=>{}),popover.hidden?12000:3000);
  }
  async function load() {
    try {
      const response=await fetch('/api/jobs',{cache:'no-store',headers:{Accept:'application/json'}});
      if(!response.ok)throw new Error('任务暂时无法读取，请稍后重试。');
      const data=await response.json();items=Array.isArray(data.items)?data.items:[];render();schedule();
    } catch(error) {
      if(!popover.hidden)list.innerHTML='<p class="global-task-error">'+escape(error.message||'任务暂时无法读取。')+'</p>';
      schedule();
    }
  }
  async function act(button) {
    const action=button.dataset.taskAction,id=encodeURIComponent(button.dataset.taskId||'');
    button.disabled=true;
    try {
      let response;
      if(action==='resume') response=await fetch('/api/jobs/'+id+'/resume',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      else if(action==='discard') response=await fetch('/api/jobs/'+id,{method:'DELETE'});
      else response=await fetch('/api/jobs/'+id+'/files/'+encodeURIComponent(button.dataset.taskIndex||'')+'/resolve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:button.dataset.taskResolution})});
      if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(typeof data.detail==='string'?data.detail:'操作未完成，请刷新后重试。');}
      await load();
    } catch(error) {
      list.insertAdjacentHTML('afterbegin','<p class="global-task-error" role="alert">'+escape(error.message||'操作失败。')+'</p>');
    } finally {button.disabled=false;}
  }
  refreshButton.addEventListener('click',()=>load());
  trigger.addEventListener('click',()=>{
    const open=popover.hidden;popover.hidden=!open;trigger.setAttribute('aria-expanded',String(open));
    if(open)load();else schedule();
  });
  widget.addEventListener('click',event=>{const button=event.target.closest('[data-task-action]');if(button)act(button);});
  document.addEventListener('click',event=>{
    if(!widget.contains(event.target)&&!popover.hidden){popover.hidden=true;trigger.setAttribute('aria-expanded','false');schedule();}
  });
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!popover.hidden){popover.hidden=true;trigger.setAttribute('aria-expanded','false');trigger.focus();schedule();}
  });
  refreshButton.disabled=true;
  load().finally(()=>{refreshButton.disabled=false;});
  window.addEventListener('pagehide',()=>clearTimeout(timer));
})();
