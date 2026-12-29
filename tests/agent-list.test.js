'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {parse} = require('../lib/parser');
const {audit} = require('../lib/audit');

// Public timing offsets and counts from https://github.com/openai/codex/issues/67121
// Each row is [elapsed ms, cached input, other input, output]. The event shapes,
// scope and IDs are synthetic. This tests attribution, not the server ledger.
const observations = [
  [0,     443520, 613, 52],
  [3650,  444160,  41, 30],
  [7599,  444160, 109, 30],
  [12424, 444288,  49, 30]
];

function replay({batch = false, mixed = false} = {}) {
  const records = [];
  for (const [i,[timestamp,cached,other,output]] of observations.entries()) {
    const response_id = batch ? 'one' : 'response-' + i;
    const call = name => records.push({type:'response_item',timestamp,
      payload:{type:'function_call',response_id,call_id:name+i,name,arguments:'{}'}});
    call('list_agents');
    if (mixed && i === 2) call('followup_task');
    if (!batch || i === 3) {
      // In the batched control a single inference owns all four tool calls.
      records.push({type:'token_usage_record',timestamp,payload:{response_id,usage:{
        input_tokens:cached+other,cached_input_tokens:cached,output_tokens:output
      }}});
    }
  }
  return parse(records.map(x=>JSON.stringify(x)).join('\n'));
}

test('four list-only responses form one sequence with a five-second per-gap limit', () => {
  const parsed = replay();
  const r = audit(parsed,4,5);
  assert.equal(r.groups.length,1);
  assert.equal(r.groups[0].span,12.424);
  assert.equal(r.repeated,4);
  assert.deepEqual(r.flagged,{measured:4,cached:1776128,otherInput:812,output:142,tokens:1777082});
  assert.equal(audit(parsed,4,4).repeated,0);
});

test('batching the same four calls or mixing in followup_task breaks the match', () => {
  const batch = replay({batch:true});
  assert.equal(batch.rows.length,1);
  assert.equal(batch.rows[0].tools.length,4);
  assert.equal(audit(batch,4,5).repeated,0);
  const mixed = audit(replay({mixed:true}),4,5);
  assert.equal(mixed.mixed,1);
  assert.equal(mixed.repeated,0);
});
