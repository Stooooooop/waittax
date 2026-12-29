'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const cli = path.resolve(__dirname, '../skills/waittax/waittax.js');
const secret = 'PRIVATE-session-data';
const session = [0, 30, 60].map(seconds => JSON.stringify({
  timestamp: 1700000000000 + 1000 * seconds, type: 'assistant',
  message: {
    id: secret + seconds, usage: { input_tokens: 40, output_tokens: 2 },
    content: [
      { type: 'text', text: secret },
      { type: 'tool_use', id: secret + seconds, name: 'Bash', input: { command: 'sleep 26', cwd: secret } }
    ]
  }
})).join('\n');

function run(args, input = '', status = 0) {
  const r = spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', timeout: 8000 });
  assert.ifError(r.error);
  assert.equal(r.status, status, r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE-session-data|sleep 26|node:internal/);
  if (status === 2) {
    assert.match(r.stderr, /^WaitTax: .+\n$/);
    assert.equal(r.stdout, '');
  } else {
    assert.equal(r.stderr, '');
  }
  return r.stdout;
}

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waittax-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('bundled CLI documents usage and labels both demos as synthetic', () => {
  assert.match(run(['--help']), /--fail-on-loop/);
  for (const [flag, source] of [['--demo','codex'], ['--demo-claude','claude']]) {
    const markdown = run([flag]);
    assert.match(markdown, /^\*\*Synthetic demo\./);
    assert.match(markdown, /# WaitTax · (Codex|Claude Code)/);
    const demo = JSON.parse(run([flag, '--fail-on-loop', '--json'], '', 3));
    assert.equal(demo.source, source);
    assert.equal(demo.synthetic, true);
    assert.ok(demo.repeated > 0);
    assert.equal(demo.timeline, undefined);
  }
});

test('imported samples stay labeled, while a modified log with the same name does not', t => {
  const dir = temp(t);
  for (const source of ['codex','claude']) {
    const fixture = path.resolve(__dirname,'../examples',source+'.jsonl');
    const log = fs.readFileSync(fixture,'utf8');
    assert.match(run([fixture]), /^\*\*Synthetic demo/);
    assert.equal(JSON.parse(run(['-','--json'],log.replaceAll('\n','\r\n'))).synthetic,true);
    const other = path.join(dir,source+'.jsonl');
    fs.writeFileSync(other,log.replace('make test','make all'));
    assert.doesNotMatch(run([other]),/Synthetic demo/);
  }
});

test('stdin, configurable thresholds, and CI exit code preserve anonymous output', () => {
  const summary = JSON.parse(run(['-', '--min', '3', '--gap', '30', '--fail-on-loop', '--json'], session, 3));
  assert.equal(summary.synthetic, undefined);
  assert.doesNotMatch(run(['-'], session), /Synthetic demo/);
  assert.equal(summary.repeated, 3);
  assert.equal(summary.flagged.tokens, 126);
  assert.equal(summary.groups[0].kind, 'sleep');
  assert.equal(summary.groups[0].span, 60);
  const changed = JSON.parse(run(['--min', '4', '--fail-on-loop', '-', '--json'], session));
  assert.equal(changed.repeated, 0);
  assert.match(run(['--gap', '29', '--fail-on-loop', '-'], session), /0 of 3 responses/);
  assert.match(run(['-'], secret + '\n' + session), /Invalid lines skipped — 1/);
});

test('plain files, gzip, and concatenated Zstandard frames yield identical summaries', t => {
  const dir = temp(t);
  const split = session.indexOf('\n') + 1;
  const zst = Buffer.concat([session.slice(0, split), session.slice(split)].map(s => zlib.zstdCompressSync(s)));
  const expected = run(['-', '--json'], session);
  for (const [ext, data] of [['', session], ['.gz', zlib.gzipSync(session)], ['.zst', zst]]) {
    const file = path.join(dir, secret + ' test.jsonl' + ext);
    fs.writeFileSync(file, data);
    assert.equal(run(['--json', '--', file]), expected);
    assert.deepEqual(fs.readFileSync(file), Buffer.from(data));
  }
  assert.equal(run(['-', '--json'], zst), expected);
  run(['-'], zst.subarray(0, -1), 2);
  run(['-'], zlib.gzipSync(session).subarray(0, -1), 2);
});

test('invalid input, limits, and incorrect options report a safe error', t => {
  const dir = temp(t);
  const file = path.join(dir, secret);
  run([dir], '', 2);
  run([file], '', 2);
  fs.writeFileSync(file, '');
  fs.truncateSync(file, 64 * 1024 * 1024 + 1);
  run([file], '', 2);
  run(['-'], '\n'.repeat(250000) + session, 2);
  run(['-'], Buffer.concat([Buffer.from(session), Buffer.from([0xff])]), 2);
  run(['-'], secret, 2);
  for (const args of [[], ['--' + secret], ['--demo', '-'], ['--demo', '--min', '1'],
    ['--gap', '1.5', '-'], ['--demo', '--gap', '86401'], ['-', '--min']]) {
    run(args, session, 2);
  }
});
