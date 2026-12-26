(() => {
  'use strict';
  const el=id=>document.getElementById(id), esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const params=new URLSearchParams(location.search);let papers=[],reviewCollections=[],currentAnalysis=null,lastLiteratureReview=null;
  const selected=()=>Array.from(el('paperChoices').querySelectorAll('input:checked'),i=>i.value);
  const pid=()=>{if(!el('activePaper').value)throw new Error('请先导入论文。');return el('activePaper').value;};
  const page=()=>Math.max(1,Math.trunc(Number(el('activePage').value))||1);
  async function request(url,body,method='POST',timeoutMs=420000){
    let response;
    try {response=await fetch(url,{...(body===undefined?{cache:'no-store'}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),signal:AbortSignal.timeout(timeoutMs)});}
    catch(error){
      if(error?.name==='TimeoutError'||error?.name==='AbortError')throw new Error('等待后端响应超时。多篇综述需要逐篇处理，请稍后重试，或减少本次论文数量。');
      throw new Error('没有连上后端服务。请确认本地服务正在运行；如果使用线上网站，请检查线上服务和部署日志。');
    }
    const data=response.status===204?{}:await response.json();
    if(!response.ok){const e=new Error(typeof data.detail==='string'?data.detail:response.status===422?'输入内容不符合要求，请检查必填项和字数。':'请求失败（'+response.status+'）');e.data=data;e.status=response.status;throw e;}
    return data;
  }
  async function action(button,output,fn){const b=el(button),o=el(output);b.disabled=true;o.textContent='正在处理…';try{await fn(o);}catch(e){o.textContent=e.message;}finally{b.disabled=false;}}
  function requiredText(id){const input=el(id),error=el(id+'Error'),value=input.value.trim();if(error){error.hidden=Boolean(value);error.textContent=value?'':'输入不能为空';}input.setAttribute('aria-invalid',String(!value));if(!value){input.focus();throw new Error('输入不能为空');}return value;}
  function text(value){return '<pre class="workspace-pre">'+esc(value)+'</pre>';}
  function link(id,p=1,label='查看原文',bbox){let q='page='+encodeURIComponent(p)+'&from=tools';if(bbox)q+='&bbox='+bbox.join(',');return '<a target="_blank" rel="noopener" href="/reader/'+encodeURIComponent(id)+'?'+q+'">'+esc(label)+'</a>';}
  function table(headers,rows){return '<div class="answer-table-wrap"><table class="answer-table"><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+headers.map((_,i)=>'<td>'+esc(r[i]??'')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';}
  function sourceCards(items){return (items||[]).map((e,i)=>'<details class="workspace-result"><summary>'+esc(e.citation_id||'E'+(i+1))+' · '+esc(e.paper_title||e.filename||'原文')+' · 第 '+e.source.page_start+' 页</summary>'+text(e.text)+link(e.source.paper_id,e.source.page_start,'打开来源',e.source.bbox)+'</details>').join('');}
  function formatAnswer(value){const lines=String(value||'').split(/\r?\n/),blocks=[];for(let i=0;i<lines.length;){const cells=l=>String(l||'').trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(s=>s.trim());const headers=cells(lines[i]),divider=cells(lines[i+1]);if(headers.length>1&&headers.length===divider.length&&divider.every(c=>/^:?-{3,}:?$/.test(c.replaceAll(' ','')))){i+=2;const rows=[];while(i<lines.length&&lines[i].includes('|'))rows.push(cells(lines[i++]));blocks.push(table(headers,rows));}else{if(lines[i].trim())blocks.push('<p class="workspace-answer">'+esc(lines[i])+'</p>');i++;}}return blocks.join('');}
  function answer(data){return data.answer?formatAnswer(data.answer)+sourceCards(data.citations):'<p class="notice">当前资料不足，未生成无依据结论。</p>'+sourceCards(data.items);}
  function download(value,name,type='text/plain'){const url=URL.createObjectURL(new Blob([value],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  function updatePaper(){const p=papers.find(p=>p.paper_id===el('activePaper').value);if(!p)return;el('activePage').max=p.page_count;el('activePageHint').textContent='共 '+p.page_count+' 页，可填写 1–'+p.page_count;el('activePage').value=Math.min(p.page_count,page());updateLinks();}
  function updateLinks(){const id=el('activePaper').value;if(!id)return;el('openReader').href='/reader/'+id+'?page='+page()+'&from=tools';updateTaskLinks();}
  async function library(){
    const data=await request('/api/papers?limit=500');papers=data.items;
    try{reviewCollections=(await request('/api/library/collections',undefined,'GET')).items||[];}catch{reviewCollections=[];}
    const collectionSelect=el('literatureReviewCollection');
    if(collectionSelect){
      const previousCollection=collectionSelect.value;
      collectionSelect.innerHTML='<option value="">改为使用上方勾选论文</option>'+reviewCollections.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+'（'+(c.paper_ids||[]).length+' 篇）</option>').join('');
      if(reviewCollections.some(c=>c.id===previousCollection))collectionSelect.value=previousCollection;
    }
    const checked=new Set(selected()),previous=el('activePaper').value||params.get('paper');
    el('paperChoices').innerHTML=papers.map(p=>'<label><input type="checkbox" value="'+esc(p.paper_id)+'"'+(checked.has(p.paper_id)||p.paper_id===params.get('paper')?' checked':'')+'><span>'+esc(p.title||p.filename)+' · '+esc(p.version_label||'')+' · 共 '+p.page_count+' 页'+(p.notes?'<small>备注：'+esc(p.notes)+'</small>':'')+'</span></label>').join('')||'<p>请先在工作台导入论文。</p>';
    const active=el('activePaper');
    active.innerHTML=papers.map(p=>'<option value="'+esc(p.paper_id)+'">'+esc(p.title||p.filename)+' · '+esc(p.version_label||'')+'</option>').join('');
    if(papers.some(p=>p.paper_id===previous))active.value=previous;
    window.TracePaperUI.mountPicker(active,papers);updatePaper();window.TraceTranslation.refresh();
  }
  function cropUrl(item,data){const b=item.bbox;return '/api/papers/'+data.paper_id+'/crop/'+data.page+'?'+new URLSearchParams({x0:b[0],y0:b[1],x1:b[2],y1:b[3]});}
  el('analyzePage').onclick=()=>action('analyzePage','analysisResult',async host=>{const id=pid(),number=page(),vision=document.createElement('div'),o=document.createElement('div');host.replaceChildren(vision,o);window.TraceVision.mount(vision,id,number);let data;try{data=await request('/api/papers/'+id+'/analysis/'+number);}catch(e){o.textContent=e.message;return;}currentAnalysis=data;o.innerHTML='<p class="notice">'+esc(data.notice)+'</p>'+(!data.tables.length&&!data.figures.length?'<p>本页没有自动定位到图表。'+link(pid(),page(),'查看完整原页')+'</p>':'')+'<div class="analysis-grid">'+[...data.tables,...data.figures].map(a=>'<article class="analysis-item"><h3>'+esc(a.label)+'</h3><img loading="lazy" src="'+esc(cropUrl(a,data))+'" alt="'+esc(a.label)+'原版截图"><p>'+esc(a.caption)+'</p><small>'+esc(a.method)+'</small>'+(a.rows?table(a.rows[0],a.rows.slice(1))+'<p>'+esc(a.notice)+'</p>'+((a.merged_cells||[]).length?'<details><summary>核对合并单元格</summary>'+a.merged_cells.map(m=>'<p>第 '+m.row+' 个数据行 · 第 '+m.columns.map(c=>c+1).join('、')+' 列合并：'+esc(m.text)+'</p>').join('')+'</details>':'')+'<a href="/api/papers/'+pid()+'/tables/'+page()+'/'+esc(a.id)+'.csv">下载 CSV</a>':'')+'<div class="workspace-links">'+link(pid(),page(),'核对整页',a.bbox)+'</div></article>').join('')+'</div><details><summary>公式候选（'+data.equations.length+'）</summary>'+data.equations.map(e=>'<div class="analysis-item"><img loading="lazy" src="'+esc(cropUrl(e,data))+'" alt="公式原文">'+text(e.text)+'<small>'+esc(e.notice)+'</small></div>').join('')+'</details><details><summary>机构原文候选（需核对作者归属）</summary>'+data.institution_candidates.map(i=>text(i.text)).join('')+'</details>';});
  el('askPage').onclick=()=>action('askPage','pageAnswer',async o=>{const r=await request('/api/research/page-answer',{paper_id:pid(),page:page(),question:requiredText('pageQuestion').trim()});o.innerHTML=answer(r);});
  el('runAgent').onclick=()=>action('runAgent','agentResult',async o=>{const ids=selected();if(!ids.length)throw new Error('请先勾选论文。');const r=await request('/api/research/run',{question:requiredText('agentQuestion'),paper_ids:ids,max_steps:Number(el('agentSteps').value),public_search:el('agentPublic').checked});o.innerHTML=trace(r)+answer(r.answer);});
  function trace(r){return '<div class="workspace-result"><strong>执行 '+esc(r.status)+' · '+esc(r.id)+'</strong><ol>'+r.steps.map(s=>'<li>'+esc(s.tool)+' · '+esc(s.status)+(s.error?'：'+esc(s.error):'')+'</li>').join('')+'</ol></div>';}
  el('loadRuns').onclick=()=>action('loadRuns','runHistory',async o=>{const r=await request('/api/research/runs');o.innerHTML=r.items.map(r=>'<details><summary>'+esc(r.question)+' · '+esc(r.status)+'</summary>'+trace(r)+(r.answer?answer(r.answer):text(r.error||''))+'</details>').join('')||'<p>尚无运行记录。</p>';});
  function literatureReviewHtml(report){
    const titleMap=new Map((report.papers||[]).map(p=>[p.paper_id,p.title]));
    const steps=[['framework','第一步 · 全文框架'],['evidence_chain','第二步 · Figure 证据链'],['methods','第三步 · Methods 技术逻辑'],['discussion','第四步 · Discussion 批判性思考'],['defects','第五步 · 本文有待改进的缺陷']];
    let html='<h1>文献综述'+(report.topic?'：'+esc(report.topic):'')+'</h1><p>本综述按五步 SOP 梳理所选论文。原文依据请点击链接核对。</p>';
    for(const paper of report.papers||[]){html+='<h2>'+esc(paper.title)+'</h2>';for(const [key,heading] of steps){const step=paper.steps?.[key]||{};html+='<h3>'+esc(heading)+'</h3><p>'+esc(step.explanation||'未找到足够证据。')+'</p>';if(step.source)html+='<blockquote>'+esc(step.source.quote)+'</blockquote><p><a href="/reader/'+encodeURIComponent(step.source.paper_id)+'?page='+step.source.page+'">核对第 '+step.source.page+' 页</a></p>';}}
    html+='<h2>真实引用关系</h2>';if(report.citation_relations?.length){for(const relation of report.citation_relations){html+='<h3>'+esc(relation.from_title)+' → '+esc(relation.to_title)+'</h3><p>参考文献［'+esc(relation.reference_number)+'］，原文第 '+esc(relation.page)+' 页，匹配依据：'+esc(relation.match_basis)+'。'+link(relation.from_paper_id,relation.page,'核对真实引用原文')+'</p><blockquote>'+esc(relation.quote)+'</blockquote>';}}else html+='<p>未匹配到所选论文之间的真实引用关系。</p>';
    html+='<h2>论文关系与递进路径</h2>';if(report.relationships?.length){for(const relation of report.relationships){html+='<h3>'+esc(titleMap.get(relation.from_paper_id)||relation.from_paper_id)+' → '+esc(titleMap.get(relation.to_paper_id)||relation.to_paper_id)+'</h3><p>AI 推断的技术关系。'+esc(relation.relation)+'：'+esc(relation.summary)+'</p>';for(const evidence of relation.evidence||[])html+='<p>'+esc(evidence.paper_title)+' · '+esc(evidence.step_title)+' · 第 '+esc(evidence.page)+' 页 '+link(evidence.paper_id,evidence.page,'核对原文')+'</p><blockquote>'+esc(evidence.quote)+'</blockquote>';for(const branch of relation.branches||[])html+='<p>路径：'+esc(branch.path)+'；条件：'+esc(branch.condition)+'；局限：'+esc(branch.limitation)+'</p>';}}else html+='<p>未形成同时具备两端原文依据的候选技术关系。</p>';html+='<h2>总结</h2><p>'+esc(report.synthesis||'')+'</p>';return html;
  }
  function openLiteratureReviewNote(report){
    const transferId=crypto.randomUUID();
    localStorage.setItem('tracescholar.noteImport.'+transferId,JSON.stringify({title:'文献综述'+(report.topic?' · '+report.topic:''),html:literatureReviewHtml(report)}));
    const opened=window.open('/notes?noteImport='+encodeURIComponent(transferId),'_blank');
    if(opened)opened.opener=null;else location.assign('/notes?noteImport='+encodeURIComponent(transferId));
  }
  function renderLiteratureReview(report){
    const titleMap=new Map((report.papers||[]).map(p=>[p.paper_id,p.title]));
    const stepOrder=[['framework','第一步 · 全文框架'],['evidence_chain','第二步 · Figure 证据链'],['methods','第三步 · Methods 技术逻辑'],['discussion','第四步 · Discussion 批判性思考'],['defects','第五步 · 本文有待改进的缺陷']];
    const papersHtml=(report.papers||[]).map(p=>'<article class="literature-paper-card"><h3>'+esc(p.title)+'</h3>'+stepOrder.map(([key,title])=>{const step=p.steps?.[key]||{};return '<section class="literature-step"><strong>'+esc(title)+'</strong><p>'+esc(step.explanation||'未找到足够证据。')+'</p>'+(step.source?'<div class="workspace-links"><span class="workspace-badge">原文第 '+step.source.page+' 页</span>'+link(step.source.paper_id,step.source.page,'核对原文')+'</div>':'<small>本次核对片段未找到可验证原文。</small>')+'</section>';}).join('')+'</article>').join('');
    const citationRelations=(report.citation_relations||[]).map((r,index)=>'<article class="literature-citation-relation"><strong>'+(index+1)+'、'+esc(r.from_title)+' → '+esc(r.to_title)+'</strong><p><span class="workspace-badge">真实引用关系</span> '+esc(r.from_title)+' 的参考文献［'+esc(r.reference_number)+'］与库内论文题名或标识符匹配。</p><div class="workspace-links">'+link(r.from_paper_id,r.page,'核对引用页')+'</div><blockquote>'+esc(r.quote)+'</blockquote></article>').join('')||'<p>当前所选论文之间没有匹配到可核对的真实引用关系。</p>';
    const relationships=(report.relationships||[]).map((r,index)=>'<article class="literature-relation"><strong>'+(index+1)+'、'+esc(titleMap.get(r.from_paper_id)||r.from_paper_id)+' → '+esc(titleMap.get(r.to_paper_id)||r.to_paper_id)+'</strong><p><span class="workspace-badge">AI 推断的技术关系</span> '+esc(r.relation)+'：'+esc(r.summary)+'</p>'+((r.evidence||[]).length?'<div class="literature-relation-evidence"><small>两端原文依据</small>'+r.evidence.map(e=>'<div><span>'+esc(e.paper_title)+' · '+esc(e.step_title)+' · 第 '+esc(e.page)+' 页</span>'+link(e.paper_id,e.page,'核对原文')+'<blockquote>'+esc(e.quote)+'</blockquote></div>').join('')+'</div>':'<p class="notice">缺少两端逐字核对引文，已隐藏该关系。</p>')+((r.branches||[]).length?'<ol class="literature-branch-tree">'+r.branches.map(b=>'<li>'+esc(b.path)+'<small>条件：'+esc(b.condition)+'；局限：'+esc(b.limitation)+'</small></li>').join('')+'</ol>':'')+'</article>').join('')||'<p>暂未形成同时具备两端原文依据的候选技术关系。</p>';
    const relations=report.relationships||[],outgoing=new Map(),incoming=new Set();
    for(const relation of relations){if(!outgoing.has(relation.from_paper_id))outgoing.set(relation.from_paper_id,[]);outgoing.get(relation.from_paper_id).push(relation);incoming.add(relation.to_paper_id);}
    const treeLines=[],roots=[...outgoing.keys()].filter(id=>!incoming.has(id));
    const renderPath=(id,prefix,visited)=>{
      const edges=outgoing.get(id)||[];
      edges.forEach((relation,index)=>{
        const last=index===edges.length-1,branch=last?'└── ':'├── ',childPrefix=prefix+(last?'    ':'│   ');
        treeLines.push(prefix+branch+(titleMap.get(relation.to_paper_id)||relation.to_paper_id)+'：'+relation.summary);
        for(const item of relation.branches||[])treeLines.push(childPrefix+'└── '+item.path+'（条件：'+item.condition+'；局限：'+item.limitation+'）');
        if(!visited.has(relation.to_paper_id)){const next=new Set(visited);next.add(relation.to_paper_id);renderPath(relation.to_paper_id,childPrefix,next);}
      });
    };
    roots.forEach((id,index)=>{if(index)treeLines.push('');treeLines.push((titleMap.get(id)||id)+'：提出基础研究问题');renderPath(id,'',new Set([id]));});
    const pathTree=treeLines.join('\n')||'暂无同时具备两端原文依据的候选路径。';
    return '<p class="notice">'+esc(report.notice)+'</p><p>已整理 '+(report.papers||[]).length+' 篇论文。真实引用关系与 AI 推断的技术关系分开显示，递进关系只保留有两端原文依据的候选关系。</p><div class="literature-paper-list">'+papersHtml+'</div><h3>真实引用关系</h3><p class="notice">'+esc(report.citation_notice||'仅展示已从参考文献中匹配到的库内论文。')+'</p><div class="literature-citation-list">'+citationRelations+'</div><h3>研究路径与分支</h3><p class="notice">以下是 AI 根据各篇 SOP 归纳的候选技术关系，不等同于论文原文的引用关系。</p><pre class="literature-path-tree">'+esc(pathTree)+'</pre><div class="literature-relation-list">'+relationships+'</div><h3>总结合段</h3><div class="literature-synthesis">'+esc(report.synthesis||'')+'</div><p class="notice">'+(report.limits||[]).map(esc).join('；')+'</p>';
  }
  function renderResearchOutline(data){
    const evidence=data.draft?.citations||data.evidence||[];
    const sections=(data.sections||[]).map(section=>'<article><h4>'+esc(section.title)+'</h4><p>'+esc(section.guidance)+'</p></article>').join('');
    const refs=(data.references||[]).map(ref=>'<li>['+esc(ref.label)+'] '+esc((ref.authors||[]).join(', '))+(ref.authors?.length?'. ':'')+esc(ref.title)+'. '+esc(ref.arxiv_id||ref.doi||'元数据未报告 DOI/arXiv')+'</li>').join('');
    return '<div class="outline-sections">'+sections+'</div>'+(data.draft?.answer?'<div class="translation-result">'+esc(data.draft.answer)+'</div>':'')+'<details open><summary>真实参考文献（仅所选库内记录）</summary><ol class="outline-reference-list">'+refs+'</ol></details><details><summary>查看提纲依据</summary>'+sourceCards(evidence)+'</details><div class="tool-actions"><button class="text-button" id="downloadWorkspaceOutline">下载 Markdown</button></div>';
  }
  async function createResearchOutline(generate){
    const idea=el('outlineIdea').value.trim();
    if(!idea){el('outlineError').hidden=false;el('outlineError').textContent='输入不能为空';el('outlineIdea').focus();return;}
    el('outlineError').hidden=true;
    const ids=selected();
    if(!ids.length){el('outlineResult').textContent='请先勾选至少一篇论文。';return;}
    if(ids.length>10){el('outlineResult').textContent='研究提纲和初稿一次最多使用 10 篇论文，请减少勾选后重试。';return;}
    const button=el(generate?'draftOutline':'planOutline');button.disabled=true;el('outlineResult').textContent='正在整理有来源的研究'+(generate?'初稿':'提纲')+'…';
    try{
      const data=await request('/api/library/outline',{paper_ids:ids,idea,generate});
      el('outlineResult').innerHTML=renderResearchOutline(data);
      el('downloadWorkspaceOutline').onclick=()=>download(JSON.stringify(data,null,2),'research-outline.json','application/json');
    }catch(error){el('outlineResult').textContent=error.message;}finally{button.disabled=false;}
  }
  el('literatureReviewCollection').onchange=()=>{const id=el('literatureReviewCollection').value;if(!id)return;const collection=reviewCollections.find(c=>c.id===id);const ids=new Set(collection?.paper_ids||[]);el('paperChoices').querySelectorAll('input').forEach(input=>{input.checked=ids.has(input.value);});el('literatureReviewStatus').textContent='已按收藏夹选择 '+ids.size+' 篇论文，最多可生成 10 篇。';};
  el('paperChoices').addEventListener('change',event=>{if(event.target.matches('input[type=checkbox]')&&el('literatureReviewCollection').value){el('literatureReviewCollection').value='';el('literatureReviewStatus').textContent='已切换为按上方勾选论文生成。';}});
  el('generateLiteratureReview').onclick=async()=>{const button=el('generateLiteratureReview'),status=el('literatureReviewStatus'),output=el('literatureReviewResult');button.disabled=true;el('saveLiteratureReviewNote').hidden=true;status.textContent='将逐篇生成五步综述，全部完成后再整理跨论文关系与总结…';output.replaceChildren();try{const collectionId=el('literatureReviewCollection').value,ids=selected();if(!collectionId&&(!ids.length||ids.length>10))throw new Error(ids.length?'一次最多选择 10 篇论文。':'请先勾选论文或选择一个收藏夹。');const report=await request('/api/library/literature-review',{paper_ids:collectionId?[]:ids,collection_id:collectionId||null,topic:el('literatureReviewTopic').value.trim()},'POST',900000);lastLiteratureReview=report;if(!el('outlineIdea').value.trim()&&report.topic)el('outlineIdea').value=report.topic;output.innerHTML=renderLiteratureReview(report);el('saveLiteratureReviewNote').hidden=false;status.textContent='逐篇综述与跨论文总结已完成，可核对原文并生成独立笔记。';}catch(error){status.textContent=error.message;}finally{button.disabled=false;}};
  el('saveLiteratureReviewNote').onclick=()=>{if(lastLiteratureReview)openLiteratureReviewNote(lastLiteratureReview);};
  el('planOutline').onclick=()=>createResearchOutline(false);
  el('draftOutline').onclick=()=>createResearchOutline(true);
  async function review(generate){return action(generate?'generateReview':'collectReview','reviewResult',async o=>{const r=await request('/api/library/review',{paper_ids:selected(),topic:requiredText('reviewTopic'),generate});o.innerHTML='<p class="notice">'+esc(r.notice)+'</p><p>已整理 '+r.timeline.length+' 篇论文的 Future Work 候选片段。</p>'+(r.draft?answer(r.draft):'')+'<h3>Future Work 原文时间线</h3>'+r.timeline.map(p=>'<details class="workspace-result"><summary>'+esc(p.arxiv_month||'时间未知')+' · '+esc(p.title)+'</summary>'+(p.future_work.length?p.future_work.map(e=>text(e.text)+link(p.paper_id,e.source.page_start)).join(''):'<p>未提取到明确片段。</p>')+'</details>').join('')+'<button id="saveReview" class="secondary-button">下载完整证据报告</button>';el('saveReview').onclick=()=>download(JSON.stringify(r,null,2),'research-review.json','application/json');});}
  async function checkClaim(generate){return action(generate?'assessClaim':'collectClaim','claimResult',async o=>{const r=await request('/api/library/claim-review',{paper_ids:selected(),claim:requiredText('claimText'),generate});o.innerHTML='<p class="notice">'+esc(r.scope)+'</p><ol>'+r.checklist.map(t=>'<li>'+esc(t)+'</li>').join('')+'</ol>'+(r.assessment?answer(r.assessment):sourceCards(r.evidence));});}
  el('collectClaim').onclick=()=>checkClaim(false);el('assessClaim').onclick=()=>checkClaim(true);
  el('collectReview').onclick=()=>review(false);el('generateReview').onclick=()=>review(true);
  document.addEventListener('click',async event=>{const b=event.target.closest('button');if(!b||!b.dataset.import)return;b.disabled=true;try{let data;try{data=await request('/api/library/import',{arxiv_id:b.dataset.import,conflict_action:'ask'});}catch(e){if(e.status!==409||!e.data.conflict)throw e;const keep=confirm('已有相关论文。是否保留现有记录，同时导入本次版本？取消将不导入。');if(!keep)return;data=await request('/api/library/import',{arxiv_id:b.dataset.import,conflict_action:'keep_both'});}await library();el('workspaceStatus').textContent=data.duplicate?'同一文件已在库中。':'论文导入成功。';}catch(e){el('workspaceStatus').textContent=e.message;}finally{b.disabled=false;}});
  function taskUrl(tab){const q=new URLSearchParams({tab});if(el('activePaper').value)q.set('paper',el('activePaper').value);q.set('page',String(page()));return '/workspace?'+q;}
  function updateTaskLinks(){document.querySelectorAll('[data-tab],[data-open-task]').forEach(a=>a.href=taskUrl(a.dataset.tab||a.dataset.openTask));}
  function activateTab(tab,push=false){if(window.TraceTools.applyWorkspace())return;const button=document.querySelector('[data-tab="'+tab+'"]');if(!button)return;document.querySelectorAll('[data-tab]').forEach(x=>{x.classList.toggle('is-active',x===button);if(x===button)x.setAttribute('aria-current','page');else x.removeAttribute('aria-current');});document.querySelectorAll('[data-panel]').forEach(p=>p.classList.toggle('is-active',p.dataset.panel===tab));updateTaskLinks();if(push)history.pushState({},'',taskUrl(tab));document.title=button.textContent+' · TraceScholar';}
  document.querySelectorAll('[data-tab]').forEach(b=>{b.target='_blank';b.rel='noopener';});
  addEventListener('popstate',()=>{const q=new URLSearchParams(location.search);if(q.get('paper')&&papers.some(p=>p.paper_id===q.get('paper'))){el('activePaper').value=q.get('paper');el('activePaper').dispatchEvent(new Event('change'));}el('activePage').value=q.get('page')||1;updateLinks();activateTab(q.get('tab')||'layout');});

  el('workspacePaperSearch').oninput=()=>{for(const label of el('paperChoices').querySelectorAll('label')){const p=papers.find(p=>p.paper_id===label.querySelector('input').value);label.hidden=!window.TracePaperUI.matches(p,el('workspacePaperSearch').value);}};el('activePaper').onchange=updatePaper;el('activePage').onchange=updateLinks;el('reloadLibrary').onclick=()=>library().catch(e=>el('workspaceStatus').textContent=e.message);
  window.TraceTranslation.mount({request,papers:()=>papers,selected});
  window.TraceTools.applyWorkspace();document.documentElement.classList.remove("app-route-pending");
  addEventListener('pagehide',()=>window.TraceTranslation.stop());el('activePage').value=params.get('page')||1;library().then(()=>{const target=document.querySelector('[data-tab="'+(params.get('tab')||'layout').replace(/[^a-z]/g,'')+'"]');if(target)activateTab(target.dataset.tab);if(params.get('analyze')==='1')el('analyzePage').click();}).catch(e=>el('workspaceStatus').textContent=e.message);
})();
