const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../assets/writing-materials.js'), 'utf8');
function harness() {
  const store = new Map();
  const localStorage = { getItem:key=>store.get(key)||null, setItem:(key,value)=>store.set(key,String(value)) };
  const window = {};
  let nextId=0;
  vm.runInNewContext(source, {window,localStorage,globalThis:{crypto:{randomUUID:()=> 'material-test-id-'+(++nextId)}},Date,Math,JSON,String,Number,Array});
  return window.TraceWritingMaterials;
}

test('writing materials preserve quote, source page, paper and optional note locally',()=>{
  const api = harness();
  const result = api.add({paperId:'paper-1',paperTitle:'A study',page:4,quote:'A verified sentence.',note:'Use in background'});
  assert.equal(result.duplicate,false);
  assert.deepEqual(JSON.parse(JSON.stringify(api.read()[0])),{
    id:'material-test-id-1',paperId:'paper-1',paperTitle:'A study',page:4,quote:'A verified sentence.',note:'Use in background',createdAt:api.read()[0].createdAt
  });
});

test('duplicate excerpts are not added twice and removal is scoped to one item',()=>{
  const api = harness();
  const first=api.add({paperId:'paper-1',page:2,quote:'Same quote'});
  const duplicate=api.add({paperId:'paper-1',page:2,quote:'Same quote'});
  const other=api.add({paperId:'paper-2',page:2,quote:'Same quote'});
  assert.equal(duplicate.duplicate,true);
  assert.equal(api.read().length,2);
  api.remove(first.item.id);
  assert.deepEqual(api.read().map(item=>item.paperId),['paper-2']);
  assert.equal(other.item.paperId,'paper-2');
});

test('empty quotes are rejected and saved quote length is capped',()=>{
  const api=harness();
  assert.throws(()=>api.add({paperId:'paper-1',quote:'  '}),/请先选中一段原文/);
  const result=api.add({paperId:'paper-1',quote:'x'.repeat(5000)});
  assert.equal(result.item.quote.length,api.maxQuoteLength);
});
