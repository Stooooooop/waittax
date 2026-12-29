'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {parse} = require('../lib/parser');
const {prepare, audit} = require('../lib/audit');
for(const [name,count,same,amount] of [['codex',18,15,900360],['claude',103,0,1812800]]) {
  test(name+' demo, privacy and threshold parity', () => {
    const parsed = parse(fs.readFileSync('examples/'+name+'.jsonl','utf8'));
    const local = prepare(parsed);
    assert.doesNotMatch(JSON.stringify(local),/gh run view|write_stdin|date |in_progress|make test|tool_use/);
    const r = audit(local);
    assert.deepEqual(r,audit(parsed));
    assert.equal(r.repeated,count);
    assert.equal(r.same,same);
    assert.equal(r.flagged.tokens,amount);
    assert.equal(audit(local,200).repeated,0);
  });
}
test('single HTML document with no remote resources or network access', () => {
  const html=fs.readFileSync('docs/index.html','utf8');
  assert.match(html,/connect-src 'none'/);
  assert.doesNotMatch(html,/@@[A-Z]+@@|<script[^>]+src|src="https?:|fetch\(|XMLHttpRequest|sendBeacon|localStorage|indexedDB/i);
  new (require('node:vm').Script)(html.match(/<script>([\s\S]*)<\/script>/)[1]);
});
