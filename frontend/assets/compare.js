(() => {
  'use strict';
  const byId = (id) => document.getElementById(id);
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const colors = ['#537b5b','#bd7b3f','#587fa5','#9a6f9f','#758247'];
  const chartLabels = {problem:'研究问题',method:'方法',experiment:'实验',results:'结果',limitations:'局限'};
  let papers = [];
  const selectedPaperIds = new Set();
  const selectedIds = () => Array.from(selectedPaperIds);
  const selectedDimensions = () => Array.from(document.querySelectorAll('#dimensionOptions input:checked'), (input) => input.value);
  async function request(url, body) {
    const response = await fetch(url, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(420000)});
    let data = {};
    try { data = await response.json(); } catch {}
    if (!response.ok) {
      const detail = typeof data.detail === 'string' ? data.detail : response.status === 503 ? '文字总结服务尚未配置。原文证据图仍可使用。' : '请求失败（'+response.status+'）。';
      const error = new Error(detail); error.status = response.status; throw error;
    }
    return data;
  }
  function updateControls() {
    const selected = selectedIds().length;
    byId('selectionCount').textContent = '已选 '+selected+' 篇';
    byId('runComparison').disabled = selected < 2 || selectedDimensions().length < 1;
    byId('paperError').hidden = true;
    byId('dimensionError').hidden = selectedDimensions().length > 0;
    if (!selectedDimensions().length) byId('dimensionError').textContent = '请至少选择一个对比角度。';
  }
  function renderPapers() {
    const query = byId('paperSearch').value.trim().toLocaleLowerCase('zh-CN');
    const visible = papers.filter((paper) => [paper.title,paper.filename,paper.notes].join(' ').toLocaleLowerCase('zh-CN').includes(query));
    byId('paperList').innerHTML = visible.length ? visible.map((paper) => {
      const title = paper.title || paper.filename || '未命名论文';
      const version = paper.version_label || '版本未知';
      return '<label class="compare-paper-option"><input type="checkbox" value="'+escapeHtml(paper.paper_id)+'"'+(selectedPaperIds.has(paper.paper_id)?' checked':'')+'><span class="compare-paper-copy"><strong title="'+escapeHtml(title)+'">'+escapeHtml(title)+'</strong><small>'+escapeHtml(version)+' · 共 '+Number(paper.page_count||0)+' 页</small>'+(paper.notes?'<em>备注：'+escapeHtml(paper.notes)+'</em>':'')+'</span></label>';
    }).join('') : '<p class="compare-empty">'+(papers.length?'没有匹配的论文。':'论文库暂时为空，请先导入论文。')+'</p>';
    updateControls();
  }
  async function loadPapers() {
    const response = await fetch('/api/papers?limit=500',{cache:'no-store'});
    if (!response.ok) throw new Error('暂时无法读取论文库，请刷新后重试。');
    const data = await response.json(); papers = data.items || []; renderPapers();
  }
  function evidenceLink(paperId, page, label) {
    return '<a class="evidence-source-link" href="/reader/'+encodeURIComponent(paperId)+'?page='+encodeURIComponent(page)+'&from=compare" target="_blank" rel="noopener">'+escapeHtml(label||'打开原文 · 第 '+page+' 页 ↗')+'</a>';
  }
  function radarSvg(data) {
    const dimensions = data.dimensions;
    const count = data.papers.length;
    const width=700,height=430,cx=350,cy=205,radius=142,max=Number(data.max_evidence_per_paper)||3;
    const angles=dimensions.map((_,index)=>-Math.PI/2+Math.PI*2*index/dimensions.length);
    const point=(angle,value)=>[cx+Math.cos(angle)*radius*value/max,cy+Math.sin(angle)*radius*value/max];
    const polygon=(level)=>angles.map((angle)=>point(angle,level).map((v)=>v.toFixed(2)).join(',')).join(' ');
    const grid=[1,2,3].map((level)=>'<polygon class="radar-grid" points="'+polygon(level)+'"/>').join('');
    const axes=angles.map((angle,index)=>{const [x,y]=point(angle,max);const [lx,ly]=point(angle,max+0.7);return '<line class="radar-axis" x1="'+cx+'" y1="'+cy+'" x2="'+x.toFixed(2)+'" y2="'+y.toFixed(2)+'"/><text class="radar-label" x="'+lx.toFixed(2)+'" y="'+ly.toFixed(2)+'" text-anchor="middle" dominant-baseline="middle">'+escapeHtml(chartLabels[dimensions[index].id]||dimensions[index].label)+'</text>';}).join('');
    const layers=data.papers.map((paper,paperIndex)=>{
      const values=dimensions.map((dimension)=>dimension.papers.find((item)=>item.paper_id===paper.paper_id)?.count||0);
      const points=angles.map((angle,index)=>point(angle,values[index]).map((v)=>v.toFixed(2)).join(',')).join(' ');
      const dots=angles.map((angle,index)=>{const [x,y]=point(angle,values[index]);return '<circle class="radar-point" cx="'+x.toFixed(2)+'" cy="'+y.toFixed(2)+'" r="4" fill="'+colors[paperIndex]+'"><title>'+escapeHtml(paper.title)+' · '+escapeHtml(dimensions[index].label)+' · '+values[index]+' 条</title></circle>';}).join('');
      return '<polygon class="radar-data" points="'+points+'" stroke="'+colors[paperIndex]+'" fill="'+colors[paperIndex]+'"/>'+dots;
    }).join('');
    const legend=data.papers.map((paper,index)=>'<span><i style="background:'+colors[index]+'"></i>'+escapeHtml(paper.title)+'</span>').join('');
    return '<svg viewBox="0 0 '+width+' '+height+'" role="img" aria-label="多维原文证据覆盖度雷达图，数值为各维度检索到的段落数">'+grid+axes+'<text class="radar-scale" x="'+(cx+7)+'" y="'+(cy-radius/3)+'">1</text><text class="radar-scale" x="'+(cx+7)+'" y="'+(cy-radius*2/3)+'">2</text><text class="radar-scale" x="'+(cx+7)+'" y="'+(cy-radius)+'">3</text>'+layers+'</svg><div class="radar-legend">'+legend+'</div>';
  }
  function renderCoverageTable(data) {
    const heads=data.papers.map((paper)=>'<th>'+escapeHtml(paper.title)+'</th>').join('');
    const rows=data.dimensions.map((dimension)=>'<tr><th scope="row">'+escapeHtml(dimension.label)+'</th>'+data.papers.map((paper)=>{const item=dimension.papers.find((entry)=>entry.paper_id===paper.paper_id);const count=item?.count||0;return '<td><span class="coverage-cell'+(!count?' is-empty':'')+'">'+count+' / '+data.max_evidence_per_paper+'</span></td>';}).join('')+'</tr>').join('');
    return '<table><thead><tr><th>对比维度</th>'+heads+'</tr></thead><tbody>'+rows+'</tbody></table>';
  }
  function renderEvidence(data) {
    return data.dimensions.map((dimension)=>'<details class="evidence-dimension" open><summary>'+escapeHtml(dimension.label)+'</summary><div class="evidence-dimension-body">'+data.papers.map((paper)=>{
      const entry=dimension.papers.find((item)=>item.paper_id===paper.paper_id);const evidence=entry?.evidence||[];
      return '<section class="evidence-paper"><h3>'+escapeHtml(paper.title)+' · '+evidence.length+' 条原文证据</h3>'+(evidence.length?evidence.map((item)=>'<article class="evidence-item"><p>'+escapeHtml(item.text)+'</p>'+evidenceLink(item.source.paper_id,item.source.page_start)+'</article>').join(''):'<p class="compare-empty">本次检索未找到足够相关的原文段落。可以打开论文核对，或先确认扫描页已完成 OCR。</p>')+'</section>';
    }).join('')+'</div></details>').join('');
  }
  function formatInline(value,citations) {
    let html=escapeHtml(value);
    html=html.replace(/\[(E\d+)\]/g,(match,id)=>{const citation=citations.get(id);return citation?'<a href="/reader/'+encodeURIComponent(citation.source.paper_id)+'?page='+encodeURIComponent(citation.source.page_start)+'&from=compare" target="_blank" rel="noopener" title="'+escapeHtml((citation.paper_title||citation.filename)+' · 第 '+citation.source.page_start+' 页')+'">['+id+']</a>':match;});
    html=html.replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>');
    return html;
  }
  function renderSummary(data) {
    if (data.insufficient || !data.answer) return '<p>至少有一篇所选论文没有找到足够原文证据，因此暂不生成跨论文结论。</p><p class="summary-notice">可先查看上方证据覆盖图，调整维度或检查论文 OCR，再重新运行。</p>';
    const citations=new Map((data.citations||[]).map((citation)=>[citation.citation_id,citation]));
    const lines=String(data.answer).split(/\r?\n/),blocks=[];
    for(let index=0;index<lines.length;){
      const cells=(line)=>String(line||'').trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map((cell)=>cell.trim());
      const headers=cells(lines[index]),divider=cells(lines[index+1]);
      if(headers.length>1&&headers.length===divider.length&&divider.every((cell)=>/^:?-{3,}:?$/.test(cell.replaceAll(' ','')))){
        index+=2;const rows=[];while(index<lines.length&&lines[index].includes('|'))rows.push(cells(lines[index++]));
        blocks.push('<div class="summary-table-wrap"><table><thead><tr>'+headers.map((cell)=>'<th>'+formatInline(cell,citations)+'</th>').join('')+'</tr></thead><tbody>'+rows.map((row)=>'<tr>'+headers.map((_,cellIndex)=>'<td>'+formatInline(row[cellIndex]||'',citations)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>');
      }else if(lines[index].trim()) blocks.push('<p>'+formatInline(lines[index++],citations)+'</p>'); else index++;
    }
    return blocks.join('')+'<p class="summary-notice">结论仅基于本次选中的论文与维度；引用编号可打开原文页核对。</p>';
  }
  async function runComparison() {
    const paperIds=selectedIds(),dimensionIds=selectedDimensions();
    if(paperIds.length<2||paperIds.length>5){byId('paperError').textContent='请选择 2–5 篇论文。';byId('paperError').hidden=false;return;}
    if(!dimensionIds.length){byId('dimensionError').textContent='请至少选择一个对比角度。';byId('dimensionError').hidden=false;return;}
    const button=byId('runComparison');button.disabled=true;button.textContent='正在检索各篇论文…';
    byId('comparisonResults').hidden=false;byId('mapStatus').textContent='逐篇检索中';byId('radarChart').innerHTML='<p class="compare-loading">正在按维度检索各篇论文的原文证据…</p>';byId('coverageTable').replaceChildren();byId('evidenceResults').replaceChildren();byId('summaryResult').innerHTML='<p class="compare-loading">证据图生成后将继续整理对比总结。</p>';
    byId('comparisonResults').scrollIntoView({block:'start',behavior:'smooth'});
    try {
      const map=await request('/api/research/comparison-map',{paper_ids:paperIds,dimension_ids:dimensionIds});
      byId('radarChart').innerHTML=radarSvg(map);byId('coverageTable').innerHTML=renderCoverageTable(map);byId('mapNotice').textContent=map.notice;byId('evidenceResults').innerHTML=renderEvidence(map);byId('mapStatus').textContent='原文证据图已完成';
      button.textContent='正在整理对比总结…';
      const labels=dimensionIds.map((id)=>map.dimensions.find((item)=>item.id===id)?.label).filter(Boolean);
      const question='请根据提供的原文证据，比较所选论文在以下维度的共同点与差异：'+labels.join('、')+'。按维度分别说明各篇论文实际写了什么，区分作者已报告的方法和实验结果、作者自述的局限与未来计划。每个事实都要引用相应论文的证据编号；证据不足或论文未报告时直说，不要推断。最后用一两句概括最重要的差异。';
      try {
        const answer=await request('/api/research/compare',{question,paper_ids:paperIds,limit:Math.min(30,paperIds.length*5)});
        byId('summaryResult').innerHTML=renderSummary(answer);
      } catch (error) {
        byId('summaryResult').innerHTML='<p>证据覆盖图已完成，但文字总结没有生成。</p><p class="summary-notice">'+escapeHtml(error.message)+' · 可以先查看下方原文证据，确认后再试。</p>';
      }
    } catch (error) {
      byId('mapStatus').textContent='证据检索失败';byId('radarChart').innerHTML='<p class="compare-error">'+escapeHtml(error.message)+'</p>';
    } finally {button.disabled=selectedIds().length<2||selectedDimensions().length===0;button.textContent='重新运行对比';}
  }
  byId('paperList').addEventListener('change',(event)=>{
    const input=event.target.closest('input[type="checkbox"]');if(!input)return;
    if(input.checked)selectedPaperIds.add(input.value);else selectedPaperIds.delete(input.value);
    if(selectedIds().length>5){selectedPaperIds.delete(input.value);input.checked=false;byId('paperError').textContent='目前一次最多对比 5 篇，便于逐篇保留完整证据。';byId('paperError').hidden=false;}
    updateControls();
  });
  byId('paperSearch').addEventListener('input',renderPapers);
  byId('dimensionOptions').addEventListener('change',updateControls);
  byId('resetDimensions').addEventListener('click',()=>{document.querySelectorAll('#dimensionOptions input').forEach((input)=>{input.checked=true;});updateControls();});
  byId('runComparison').addEventListener('click',runComparison);
  const mobileMenu=byId('compareMobileMenu');
  mobileMenu.addEventListener('click',()=>{
    const open=!byId('sidebar').classList.contains('is-open');
    byId('sidebar').classList.toggle('is-open',open);
    document.body.classList.toggle('nav-open',open);
    mobileMenu.setAttribute('aria-expanded',String(open));
    mobileMenu.setAttribute('aria-label',open?'关闭导航':'打开导航');
  });
  document.addEventListener('click',(event)=>{
    if(document.body.classList.contains('nav-open')&&!event.target.closest('#sidebar,#compareMobileMenu')){
      byId('sidebar').classList.remove('is-open');document.body.classList.remove('nav-open');mobileMenu.setAttribute('aria-expanded','false');mobileMenu.setAttribute('aria-label','打开导航');
    }
  });
  document.addEventListener('keydown',(event)=>{
    if(event.key==='Escape'){byId('sidebar').classList.remove('is-open');document.body.classList.remove('nav-open');mobileMenu.setAttribute('aria-expanded','false');mobileMenu.setAttribute('aria-label','打开导航');}
  });
  loadPapers().catch((error)=>{byId('paperList').innerHTML='<p class="compare-error">'+escapeHtml(error.message)+'</p>';});
})();
