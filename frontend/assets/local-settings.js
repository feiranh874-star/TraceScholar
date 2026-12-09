(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const endpoints = {deepseek:'https://api.deepseek.com',openai:'https://api.openai.com/v1',qwen:'https://dashscope.aliyuncs.com/compatible-mode/v1',doubao:'https://ark.cn-beijing.volces.com/api/v3'};
  let state;
  async function api(url, options={}) {
    const response = await fetch(url, {cache:'no-store',...options});
    const body = await response.json();
    if (!response.ok) throw new Error(typeof body.detail === 'string' ? body.detail : '配置未应用，请检查输入。');
    return body;
  }
  function show(data) {
    state = data;
    el('textProvider').value = endpoints[data.text.provider] ? data.text.provider : 'deepseek';
    el('textUrl').value = endpoints[el('textProvider').value];
    el('textModel').value = data.text.model;
    el('visionModel').value = data.vision.model;
    el('textKey').value = el('visionKey').value = '';
    for (const kind of ['text','vision']) el(kind+'Configured').textContent = data[kind].configured ? '已有 Key（不会回显）；留空可继续使用。' : '尚未配置 Key；不使用此类功能时可以留空。';
    el('rememberModels').checked = data.persisted;
  }
  function payload(only) {
    const data = {persist:el('rememberModels').checked};
    for (const kind of ['text','vision']) {
      if (only && only !== kind) continue;
      const key = el(kind+'Key').value.trim();
      if (!key && !state[kind].configured) continue;
      data[kind] = {provider:el(kind+'Provider').value,base_url:el(kind+'Url').value,model:el(kind+'Model').value.trim(),api_key:key || null};
    }
    return data;
  }
  async function action(target, work) {
    document.querySelectorAll('#modelSettings button').forEach(b=>b.disabled=true);
    el(target).textContent = '正在处理，请稍候…';
    try { el(target).textContent = await work(); } catch(error) { el(target).textContent = error.message; }
    finally { document.querySelectorAll('#modelSettings button').forEach(b=>b.disabled=false); }
  }
  el('textProvider').onchange = () => {
    el('textUrl').value = endpoints[el('textProvider').value];
    el('textModel').value = '';
    el('textKey').value = '';
    el('textConfigured').textContent = '更换服务商后，请填写对应模型和 Key。';
  };
  el('modelSettings').onsubmit = event => {
    event.preventDefault();
    action('settingsResult', async () => {
      const body = payload();
      if (!body.text && !body.vision) throw new Error('请至少填写一类模型；清空请使用“清除本机配置”。');
      const data = await api('/api/local/models',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      show(data);
      return data.persisted ? '已保存到这台电脑，重启后可继续使用。' : '已应用，仅后端运行期间有效；先前保存的配置文件已移除。';
    });
  };
  for (const kind of ['text','vision']) el(kind === 'text' ? 'testText' : 'testVision').onclick = () => action(kind+'Result',async()=> {
    const body = payload(kind);
    if (!body[kind]) throw new Error('请填写这一类模型的 Key 和模型名称。');
    return (await api('/api/local/models/test/'+kind,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).message;
  });
  el('clearModels').onclick = () => {
    if (!confirm('清除当前运行配置及本机保存的模型配置文件？已运行的任务可能继续，服务商的 Key 不会被撤销。')) return;
    action('settingsResult',async()=> { show(await api('/api/local/models',{method:'DELETE'}));return '已清除。若旧 .env 中仍有 Key，请另行移除，避免重启后重新加载。'; });
  };
  window.addEventListener('pagehide',()=>{el('textKey').value=el('visionKey').value='';});
  window.TraceRuntime.then(async runtime => {
    if (runtime.read_only) { el('settingsGate').textContent = '线上演示不接收密钥。请下载项目，在自己的电脑上运行后打开模型设置。';return; }
    try {
      show(await api('/api/local/models'));
      el('settingsGate').textContent = '仅允许从这台电脑的 127.0.0.1 或 localhost 访问设置。默认不保存 Key，停止后端服务后失效。';
      el('modelSettings').hidden=false;
    } catch(error) { el('settingsGate').textContent=error.message; }
  }).catch(()=>{el('settingsGate').textContent='无法连接本机服务，请检查启动窗口。';});
})();
