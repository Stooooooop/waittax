'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../lib/parser.js');
const { audit, markdown } = require('../lib/audit.js');

const tool = (name, args = {}, result) => ({name, args, result});
const shell = (cmd, workdir, result) => tool('exec_command', {cmd, workdir}, result);
const poll = (session_id, result) => tool('functions.write_stdin', {session_id, chars:''}, result);
const checks = (count, check) => Array.from({length:count}, () => check);
const rows = (calls, times, usage = []) => ({
  source:'codex', invalid:0, duplicates:0,
  rows:calls.map((check, i) => ({
    line:10*i+4, at:times ? times[i] : i*1000, usage:usage[i] ?? null,
    tools:Array.isArray(check) ? check : [check],
  })),
});
const jsonl = records => records.map(entry => JSON.stringify(entry)).join('\n');
const clock = shell('date -u');

test('a qualifying run includes its first check, and reports physical lines separately from response positions', () => {
  const run = audit(rows([[],clock,clock,clock,[],clock,clock]));
  assert.equal(run.responses,7);
  assert.equal(run.probes,5);
  assert.equal(run.repeated,3);
  assert.deepEqual(run.timeline, ['work','repeat','repeat','repeat','work','single','single']);
  const group = run.groups[0];
  assert.deepEqual([group.kind,group.first,group.last,group.from,group.to,group.span],
    ['clock',2,4,14,34,2]);
  assert.equal(run.groups.length,1);
});

test('gap is inclusive and measured between neighboring responses, not from the start', () => {
  const run = audit(rows(checks(6, clock), [0,90000,180000,270001,270001,280001]));
  assert.deepEqual(run.groups.map(g => [g.first, g.last, g.span]), [[1,3,180],[4,6,10]]);
  assert.equal(audit(rows(checks(3,clock), [1,90001,180002])).repeated,0);
});

test('timestamps going backwards or missing split a streak, and are never imputed', () => {
  const r = audit(rows(checks(10,clock), [50,80,null,95,99,100,90,95,100,null]));
  assert.equal(r.missingTime,2);
  assert.deepEqual(r.groups.map(g => [g.first,g.last]), [[4,6],[7,9]]);
  assert.equal(r.repeated,6);
});

test('different command targets, wait handles, durations or working directories do not match', () => {
  for (const [a,b] of [
    [poll(11),poll(12)],
    [tool('functions.wait',{cell_id:'a'}),tool('functions.wait',{cell_id:'b'})],
    [tool('wait_for_task',{task_id:'a'}),tool('wait_for_task',{task_id:'b'})],
    [tool('TaskOutput',{task_id:'a'}),tool('TaskOutput',{task_id:'b'})],
    [tool('wait_for_agent',{agent_id:'a'}),tool('wait_for_agent',{agent_id:'b'})],
    [tool('list_agents',{path_prefix:'/a'}),tool('list_agents',{path_prefix:'/b'})],
    [shell('gh run view 123'),shell('gh run view 321')],
    [shell('gh pr checks 12','project-a'),shell('gh pr checks 12','project-b')],
    [shell('ps -p 1'),shell('ps -p 2')],
    [shell('sleep 2'),shell('sleep 3')],
  ]) {
    const r = audit(rows([a,b,a]));
    assert.equal(r.probes,3,a.name);
    assert.equal(r.repeated,0,a.name);
  }
});

test('only narrow, read-only forms count, including simple shell argv', () => {
  const okay = [
    [shell('nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits'),'gpu'],
    [shell('gh run view 8123 --json status,conclusion'),'ci'],
    [shell('ps -p 88 -o pid,stat'),'process'],
    [shell('sleep 0.5s'),'sleep'],
    [tool('Bash',{command:'true'}),'noop'],
    [tool('shell',{command:['/bin/zsh','-lc','date -u']}),'clock'],
    [tool('collaboration.wait_agent',{timeout_ms:120000}),'agent']
  ];
  for (const [call,kind] of okay) {
    assert.equal(audit(rows(checks(3, call))).groups[0]?.kind,kind);
  }
  const work = [
    tool('write_stdin',{session_id:1,chars:'x'}),
    tool('external.exec_command',{cmd:'date'}),
    tool('wait',{}),
    ...['sleep 5 && build','sleep 3; make','date | wc','date > out','date\necho ok',
      'sleep $TIME','echo $(date)','gh run view 888 --log','nvidia-smi -r',
      'nvidia-smi --gpu-reset','nvidia-smi -pl 200','nvidia-smi -l 2','nvidia-smi -ac 12,30',
      'nvidia-smi --help','sleep 6 ' + ' '.repeat(2050)].map(cmd => shell(cmd)),
  ];
  assert.equal(audit(rows(work)).probes,0);
});

test('work + poll excludes the entire mixed response, including tokens, and breaks continuity', () => {
  const r = audit(rows([clock,clock,[clock,tool('Read')],clock,clock], undefined,
    [null,null,{input:900,cached:700,output:22}]));
  assert.deepEqual(r.timeline,['single','single','mixed','single','single']);
  assert.equal(r.mixed,1);
  assert.equal(r.all.tokens,922);
  assert.equal(r.flagged.tokens,0);
  assert.equal(r.probes,4);
});

test('parallel checks use an unordered multiset, counting the completion once and not comparing replies', () => {
  const a = poll(1,'x'), b = shell('date',undefined,'x');
  const u = {input:100,cached:90,output:10};
  const r = audit(rows([[a,b],[b,a],[a,b],[a,b,b],[a,b]],undefined,[u,u,u,u,u]));
  assert.equal(r.groups[0].kind,'multiple');
  assert.equal(r.repeated,3);
  assert.equal(r.flagged.measured,3);
  assert.equal(r.flagged.tokens,330);
  assert.equal(r.comparable,0);
});

test('compare only adjacent known, single-tool replies, including empty strings and changed output', () => {
  const r = audit(rows(['','','A',undefined,'A','A','B'].map(reply => poll(7,reply))));
  assert.equal(r.repeated,7);
  assert.equal(r.comparable,4);
  assert.equal(r.same,2);
  assert.equal(r.groups[0].same,2);
  assert.equal(r.groups[0].comparable,4);
});

test('cache is a subset of input, missing usage is separate from a measured zero', () => {
  const r = audit(rows([clock,clock,clock,[],poll(2),poll(2),poll(2)],undefined,[
    {input:200,cached:173,output:9},null,{input:0,cached:0,output:0},
    {input:500,cached:456,output:11},{input:100,cached:34,output:2}
  ]));
  assert.deepEqual(r.flagged,{measured:3,cached:207,otherInput:93,output:11,tokens:311});
  assert.deepEqual(r.all,{measured:4,cached:663,otherInput:137,output:22,tokens:822});
  assert.match(markdown(r),/3\/6/);
  assert.match(markdown(audit(rows(checks(3,clock)))),/n\/a/);
});

test('thresholds reject fractions, strings, zero, infinity and unsupported bounds', () => {
  const empty = rows([]);
  for (const [min,gap] of [[1,1],[2,0],[3.5,5],[1001,10],[2,86401],['3',20],[2,NaN],[3,Infinity]]) {
    assert.throws(() => audit(empty,min,gap),/threshold/i);
  }
  assert.equal(audit(empty,1000,86400).repeated,0);
  assert.equal(audit(rows(checks(2,clock)),2,1).repeated,2);
});

test('reports never contain commands, paths, timestamps, task IDs, results or user messages', () => {
  const events = [{type:'user',message:{content:'sensitive-prompt'}}];
  for (let i = 0; i < 3; i++) {
    const block = {type:'tool_use', name:'TaskOutput', id:'sensitive-call-'+i,
      input:{task_id:'sensitive-task',command:'sensitive-shell',cwd:'/sensitive-folder'}};
    const entry = {type:'assistant', timestamp:'2026-12-19T10:01:0'+i+'Z',
      message:{id:'sensitive-request-'+i,content:[block],usage:{input_tokens:8,
        cache_read_input_tokens:20,cache_creation_input_tokens:2,output_tokens:5}}};
    events.push(entry,entry,{type:'user',message:{content:[{
      type:'tool_result',tool_use_id:block.id,content:'sensitive-result | <script>alert(1)</script>'
    }]}});
  }
  const r = audit(parse(jsonl(events)));
  assert.equal(r.duplicates,3);
  assert.equal(r.repeated,3);
  assert.equal(r.same,2);
  assert.equal(r.flagged.tokens,105);
  const md = markdown(r);
  assert.match(md,/Claude Code/);
  for (const out of [md,JSON.stringify(r)]) assert.doesNotMatch(out,/sensitive|script|2026-12-19|T10:01/);
});

test('real user turns and malformed log lines interrupt a streak, tool replies do not', () => {
  const records = Array.from({length:4}, (_,i) => ({
    type:'assistant',timestamp:1000*i,message:{id:'m'+i,
      content:[{type:'tool_use',id:'c'+i,name:'Bash',input:{command:'date'}}]}
  }));
  const before = jsonl(records.slice(0,2)), after = jsonl(records.slice(2));
  for (const separator of ['{broken',JSON.stringify({type:'user',message:{content:'check again'}})]) {
    assert.equal(audit(parse([before,separator,after].join('\n'))).repeated,0);
  }
  const reply = {type:'user',message:{content:[{type:'tool_result',tool_use_id:'c1',content:'ok'}]}};
  assert.equal(audit(parse([before,JSON.stringify(reply),after].join('\n'))).repeated,4);
});

test('terminating a wait is an action, and different wait targets interrupt a sequence', () => {
  const read = tool('functions.wait',{cell_id:'x',terminate:false});
  const stop = tool('functions.wait',{cell_id:'x',terminate:true});
  const r = audit(rows([read,read,stop,read,read]));
  assert.equal(r.repeated,0);
  assert.equal(r.probes,4);
  assert.equal(audit(rows(['a','b','a'].map(target=>tool('wait_agent',{target})))).repeated,0);
});

test('built-in Codex and Claude work excludes an otherwise matching polling sequence', () => {
  const codex = [], claude = [];
  const usage = {input_tokens:2000,output_tokens:10};
  for (let i=0; i<3; i++) {
    const item = payload => ({type:'response_item',timestamp:i*1000,payload});
    const poll = item({type:'function_call',call_id:'p'+i,name:'exec_command',arguments:'{"cmd":"date"}'});
    const work = item({type:['web_search_call','image_generation_call','local_shell_call'][i],
      id:'w'+i,action:{query:'private input'}});
    codex.push(...(i === 0 ? [work,poll] : [poll,work]),
      {type:'token_usage_record',payload:{response_id:'r'+i,usage}});
    claude.push({type:'assistant',timestamp:i*1000,message:{id:'m'+i,usage,content:[
      {type:'tool_use',id:'t'+i,name:'Bash',input:{command:'date'}},
      {type:'server_tool_use',id:'s'+i,name:'web_search',input:{query:'private input'}},
      {type:'web_search_tool_result',tool_use_id:'s'+i,content:[]}
    ]}});
  }
  for (const records of [codex,claude]) {
    const parsed = parse(jsonl(records));
    assert.ok(!JSON.stringify(parsed).includes('private input'));
    assert.deepEqual(parsed.rows.map(row=>row.tools.length),[2,2,2]);
    const r = audit(parsed);
    assert.equal(r.mixed,3);
    assert.equal(r.repeated,0);
    assert.equal(r.all.tokens,6030);
    assert.equal(r.flagged.tokens,0);
  }
});
