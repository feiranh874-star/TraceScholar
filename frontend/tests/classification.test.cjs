const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(__dirname + '/../assets/classification.js', 'utf8');
function loadMessage() {
  const window = {};
  const document = {addEventListener() {}};
  const fetch = async () => ({ok:true, json:async()=>({enabled:false})});
  vm.runInNewContext(source, {window, document, fetch});
  return window.TraceClassification.message;
}

test('automatic classification summary omits the basis explanation', () => {
  const message = loadMessage();
  assert.equal(message({categories:['自然语言处理','强化学习'],basis:'keywords'}), '自动收纳：自然语言处理、强化学习');
  assert.equal(message({categories:['自然语言处理'],basis:'title_abstract_body'}), '自动收纳：自然语言处理');
  assert.doesNotMatch(message({categories:['自然语言处理'],basis:'title_abstract_body'}), /依据/);
});

test('insufficient automatic classification still shows its manual-review notice', () => {
  const message = loadMessage();
  assert.equal(message({categories:['自然语言处理'],basis:'insufficient'}), '自动收纳：自然语言处理（信息不足，待人工整理）');
});
