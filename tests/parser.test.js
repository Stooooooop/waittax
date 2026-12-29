'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parse } = require('../lib/parser.js');

const jsonl = (...records) => records.map(r => JSON.stringify(r)).join('\n');
const time = '2026-12-19T18:00:00.000Z';
const call = (id, cmd, extra = {}) => ({
  timestamp: time, type: 'response_item',
  payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({cmd}), call_id: id, ...extra }
});
const event = (type, fields) => ({ type: 'event_msg', payload: {type, ...fields} });
const tokens = (input, cached, output) => ({
  input_tokens: input, cached_input_tokens: cached, output_tokens: output,
  reasoning_output_tokens: 1, total_tokens: input + output,
});
const count = (last, total) => event('token_count', { info: {
  last_token_usage: last, total_token_usage: total
}});
const exact = (id, usage, extra) => ({
  type: 'token_usage_record', payload: {response_id: id, usage, ...extra}
});

test('script works in a browser context with no module loader', () => {
  const ctx = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../lib/parser.js'), 'utf8'), ctx);
  assert.equal(ctx.WaitParser.parse('{}').source, 'unknown');
});

test('Codex legacy groups parallel calls, ignores repeated cumulative snapshots, and respects physical lines', () => {
  const usage = tokens(500, 430, 20);
  const result = parse('\uFEFF' + jsonl(
    {type: 'session_meta', payload: {}}, call('a', 'sleep 5'), call('b', 'make'),
    count(usage, usage), call('c', 'date'), count(usage, usage),
    count(usage, tokens(1000, 860, 40))
  ));
  assert.equal(result.source, 'codex');
  assert.equal(result.duplicates, 1);
  assert.equal(result.invalid, 0);
  assert.deepEqual(result.rows[0], {
    line: 2, at: Date.parse(time),
    tools: [{name:'exec_command', args:{cmd:'sleep 5'}}, {name:'exec_command', args:{cmd:'make'}}],
    usage: {input:500, cached:430, output:20}
  });
  assert.equal(result.rows[1].line, 5);
  assert.deepEqual(result.rows[1].usage, result.rows[0].usage);
});

test('exact records, raw completion, and legacy token_count count one response once', () => {
  const usage = tokens(300, 200, 7);
  const r = parse(jsonl(
    call('a', 'date'),
    event('raw_response_completed', {response_id:'r1', token_usage:usage}),
    exact('r1', usage),
    count(usage, usage),
    exact('r1', usage),
    call('b', 'date'), exact('r2', usage), count(usage, tokens(600,400,14))
  ));
  assert.equal(r.rows.length, 2);
  assert.equal(r.duplicates, 4);
  for (const row of r.rows) {
    assert.equal(row.tools.length, 1);
    assert.deepEqual(row.usage, {input:300, cached:200, output:7});
  }
});

test('explicit response IDs take precedence over order and duplicate call IDs are ignored', () => {
  const a = call('x', 'sleep 1', {response_id:'ra'});
  const b = call('y', 'git status', {response_id:'rb'});
  const r = parse(jsonl(a, b, a, exact('rb', tokens(22, 3, 5)), exact('ra', tokens(12, 3, 1))));
  assert.deepEqual(r.rows.map(row => [row.tools.length, row.usage.input]), [[1,12],[1,22]]);
  assert.equal(r.duplicates, 1);
});

test('legacy cumulative-only records derive deltas, allowing a reset', () => {
  const r = parse(jsonl(count(null,tokens(10,3,2)), count(null,tokens(38,21,8)), count(null,tokens(2,0,1))));
  assert.deepEqual(r.rows.map(row => row.usage), [
    {input:10, cached:3, output:2}, {input:28, cached:18, output:6}, {input:2, cached:0, output:1}
  ]);
});

test('a missing usage record cannot steal usage from a later turn or follow-up call', () => {
  const r = parse(jsonl(call('a','sleep 42'), event('task_complete'), event('task_started'),
    exact('b',tokens(9,0,4)), call('c','sleep 1'),
    {type:'response_item', payload:{type:'function_call_output', call_id:'c', output:'ok'}},
    call('d','date'), count(tokens(15,3,2)),
    {type:'response_item',payload:{type:'custom_tool_call', name:'exec',input:'await poll()'}}
  ));
  assert.deepEqual(r.rows.map(row => [row.tools.length, row.usage?.input]), [
    [1,undefined],[0,9],[1,undefined],[1,15],[1,undefined]
  ]);
  assert.deepEqual(r.rows.at(-1).tools[0], {name:'exec', args:{input:'await poll()'}});
});

test('Claude streaming fragments preserve mixed tools and count prompt cache reads and writes once', () => {
  const assistant = (content, output_tokens) => ({type:'assistant', timestamp:time, message:{
    id:'m1', role:'assistant', content, usage:{input_tokens:7, cache_read_input_tokens:90,
      cache_creation_input_tokens:3, output_tokens}
  }});
  const wait = {type:'tool_use', id:'t1', name:'Bash', input:{command:'sleep 9'}};
  const work = {type:'tool_use', id:'t2', name:'Read', input:{file_path:'example.txt'}};
  const r = parse(jsonl(assistant([wait],1),assistant([wait,work],15),
    assistant([{type:'text',text:'done'}],15),
    {type:'assistant', message:{id:'m2', content:[{...wait,id:'t3'}]}}
  ));
  assert.equal(r.source,'claude');
  assert.equal(r.duplicates,2);
  assert.deepEqual(r.rows[0].usage,{input:100,cached:90,output:15});
  assert.deepEqual(r.rows[0].tools,[{name:'Bash',args:{command:'sleep 9'}},
    {name:'Read',args:{file_path:'example.txt'}}]);
  assert.equal(r.rows[1].usage,null);
  assert.equal(r.rows[1].at,null);
});

test('malformed and unrelated input is skipped safely, even in the middle of a file', () => {
  assert.deepEqual(parse('  \nnull\n[]\n{\n{}'),{source:'unknown',rows:[],invalid:3,duplicates:0});
  const r = parse('bad\r\n\r\n' + jsonl(
    {type:'user', message:{content:'sleep 2'}},
    {type:'assistant',timestamp:'bad',message:{content:[null,{type:'tool_use',name:'Bash',input:42}]}},
    {type:'assistant',message:{content:[{type:'text',text:'private'}],usage:{input_tokens:2,output_tokens:4}}}
  ));
  assert.equal(r.invalid,1);
  assert.deepEqual(r.rows[0],{line:4,at:null,tools:[{name:'Bash',args:{}}],usage:null});
  assert.deepEqual(r.rows[1].usage,{input:2,cached:0,output:4});
  assert.ok(!JSON.stringify(r).includes('private'));
});

test('Codex links parallel outputs by call_id even after token usage, preserving empty output', () => {
  const r = parse(jsonl(call('a','sleep 1'),call('b','date'),exact('r',tokens(20,4,1)),
    {type:'response_item',payload:{type:'function_call_output',call_id:'b',output:[
      {type:'input_text',text:'first'},{type:'input_text',text:'second'}]}},
    {type:'response_item',payload:{type:'function_call_output',call_id:'a',output:''}},
    {type:'response_item',payload:{type:'function_call_output',call_id:'not-a-call',output:'ignore'}}
  ));
  assert.deepEqual(r.rows[0].tools.map(t => t.result), ['', 'first\nsecond']);
});

test('Claude tool_result uses tool_use_id, ignores non-text data and never treats a prompt as output', () => {
  const r = parse(jsonl(
    {type:'assistant',message:{id:'a',content:['1','2','3'].map(id => ({type:'tool_use',name:'Bash',input:{},id}))}},
    {type:'user',message:{content:[
      {type:'text',text:'unrelated prompt'},
      {type:'tool_result',tool_use_id:'2',content:'second'},
      {type:'tool_result',tool_use_id:'1',content:[{type:'text',text:'first'}]},
      {type:'tool_result',tool_use_id:'3',content:[{type:'image',data:'binary'}]}
    ]}}
  ));
  assert.deepEqual(r.rows[0].tools.map(t => t.result), ['first','second',undefined]);
});

test('only subsequent Codex rows after a new turn, damaged line or new session request a streak break', () => {
  const r = parse([
    jsonl(event('task_started',{turn_id:'a'}), call('a','date'), exact('r1',tokens(10,3,2))),
    jsonl(event('task_complete'),event('user_message'),event('task_started',{turn_id:'b'}),
      call('b','date'), exact('r2',tokens(10,3,2))),
    '{bad',
    jsonl(call('c','date'), exact('r3',tokens(10,3,2))),
    jsonl({type:'session_meta',payload:{}},call('d','date'))
  ].join('\n'));
  assert.deepEqual(r.rows.map(row => row.breakBefore),[undefined,true,true,true]);
});

test('Claude text requests break streaks while tool results and streaming fragments do not', () => {
  const row = m => ({type:'assistant',message:{id:m,content:[{type:'tool_use',id:m,name:'Bash',input:{command:'date'}}]}});
  const user = content => ({type:'user',message:{content}});
  const r = parse(jsonl(user('start'),row('a'),user([{type:'tool_result',tool_use_id:'a',content:'unchanged'}]),
    row('b'),user([{type:'text',text:'change task'}]),row('c'),row('c'),row('d'),user('again'),row('e')));
  assert.deepEqual(r.rows.map(row => row.breakBefore),[undefined,undefined,true,undefined,true]);
});

test('a new tool call separates legacy and exact responses even with identical token counts', () => {
  const usage = tokens(10,2,1);
  const r = parse(jsonl(call('a','date'), count(usage,usage), call('b','date'), exact('rb',usage)));
  assert.deepEqual(r.rows.map(row => row.usage?.input),[10,10]);
  assert.equal(r.duplicates,0);
});

test('text-only Claude responses without usage interrupt otherwise consecutive probes', () => {
  const r = parse(jsonl(
    {type:'assistant',message:{id:'m1',content:[{type:'tool_use',id:'a',name:'Bash',input:{command:'date'}}]}},
    {type:'assistant',message:{id:'m2',content:[{type:'text',text:'private response'}]}},
    {type:'assistant',message:{id:'m3',content:[{type:'tool_use',id:'b',name:'Bash',input:{command:'date'}}]}}
  ));
  assert.deepEqual(r.rows.map(row => row.tools.length),[1,0,1]);
  assert.ok(!JSON.stringify(r).includes('private response'));
});

test('Claude streaming updates preserve missing input fields without counting them twice', () => {
  const fragment = usage => ({type:'assistant', message:{id:'m',content:[],usage}});
  const prompt = fragment({input_tokens:100,cache_read_input_tokens:1800,output_tokens:1});
  const output = fragment({output_tokens:10});
  const creation = fragment({cache_creation_input_tokens:100});
  for (const parts of [[prompt,creation,output],[output,creation,prompt,prompt]]) {
    const r = parse(jsonl(...parts));
    assert.equal(r.rows.length,1);
    assert.deepEqual(r.rows[0].usage,{input:2000,cached:1800,output:10});
  }
});

test('Codex adjacent exact and legacy mirrors retain cache hits when one side omits cache', () => {
  const partial = {input_tokens:2000,output_tokens:10};
  const full = tokens(2000,1800,10);
  for (const [a,b] of [[partial,full],[full,partial]]) {
    const first = exact('r',a), second = count(b,full);
    for (const order of [[first,second],[second,first]]) {
      const r = parse(jsonl(call('a','date'), ...order));
      assert.equal(r.rows.length,1);
      assert.equal(r.duplicates,1);
      assert.deepEqual(r.rows[0].usage,{input:2000,cached:1800,output:10});
    }
  }
});

test('missing-cache inference refuses ambiguous, separated or conflicting telemetry', () => {
  const partial = {input_tokens:2000,output_tokens:10};
  const full = tokens(2000,1800,10);
  const withId = count(full,full);
  withId.payload.response_id = 'other';
  for (const pair of [
    [exact('r',{...partial,cached_input_tokens:0}), count(full,full)],
    [exact('r',partial), withId],
    [exact('r',partial), event('unrelated'), count(full,full)],
    [exact('r',partial), exact('other',full)],
    [exact('r',partial), count({...full,output_tokens:11},full)],
    [exact('r',partial), count(null,full)],
    [exact('r',partial), call('b','date'), count(full,full)],
  ]) {
    assert.equal(parse(jsonl(call('a','date'),...pair)).rows.length,2);
  }
  assert.equal(parse(jsonl(exact('r',partial),count(full,full))).rows.length,2);
});

test('new sessions isolate reused Codex call and response IDs and Claude message IDs', () => {
  const session = id => ({type:'session_meta',payload:{id}});
  const r = parse(jsonl(session('a'),call('c','date'),exact('r',tokens(10,2,1)),
    session('b'),call('c','make'),exact('r',tokens(20,3,2))));
  assert.deepEqual(r.rows.map(row=>[row.tools[0].args.cmd,row.usage.input,row.breakBefore]),
    [['date',10,undefined],['make',20,true]]);
  const message = (sessionId,id) => ({type:'assistant',sessionId,message:{id,content:'private'}});
  const c = parse(jsonl(message('a','m'),message('b','m'),
    {type:'system',subtype:'compact_boundary',sessionId:'b'},message('b','n')));
  assert.deepEqual(c.rows.map(row=>row.breakBefore),[undefined,true,true]);
});

test('Codex standalone replies without usage split probes and cannot donate usage to the previous call', () => {
  const reply = {type:'response_item',timestamp:time,payload:{type:'message',role:'assistant',
    content:[{type:'output_text',text:'private response'}]}};
  const done = {type:'response_item',payload:{type:'function_call_output',call_id:'a',output:'done'}};
  const r = parse(jsonl(call('a','date'),done,reply,call('b','date'),exact('b',tokens(10,2,1))));
  assert.deepEqual(r.rows.map(row=>[row.tools.length,row.usage?.input]),[[1,undefined],[0,undefined],[1,10]]);
  assert.ok(!JSON.stringify(r).includes('private response'));
  const s = parse(jsonl(call('a','date'),done,reply,exact('text',tokens(20,4,2))));
  assert.deepEqual(s.rows.map(row=>row.usage?.input),[undefined,20]);
  for (const fields of [{phase:'commentary'},{response_id:'r'}]) {
    const note = {...reply,payload:{...reply.payload,...fields}};
    const t = parse(jsonl(note,call('a','date',{response_id:'r'}),exact('r',tokens(10,2,1))));
    assert.equal(t.rows.length,1);
    assert.equal(t.rows[0].tools.length,1);
    assert.equal(t.rows[0].line,2);
  }
});
