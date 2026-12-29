// Node-only entry point. Never echo file paths, commands, or native error messages.
(function (root) {
  'use strict';
  const fs = require('node:fs');
  const zlib = require('node:zlib');
  const LIMIT = 64 * 1024 * 1024;
  const MAX_LINES = 250000;
  const HELP = `WaitTax — spot repeated status checks in a single session

Usage: node skills/waittax/waittax.js [options] FILE
       node skills/waittax/waittax.js [options] -
       node skills/waittax/waittax.js [options] --demo | --demo-claude

  FILE            Codex or Claude Code JSONL, optionally gzip or Zstandard
  -               Read one session from stdin
  --demo          Analyze the synthetic Codex session
  --demo-claude   Analyze the synthetic Claude Code session
  --json          Emit an anonymous JSON summary instead of Markdown
  --min N         Minimum consecutive matching responses (2–1000, default 3)
  --gap N         Maximum seconds between responses (1–86400, default 90)
  --fail-on-loop  Exit 3 if any sequence matches the rule
  -h, --help      Show help

Use Node.js 22.15+. Limits: 64 MiB before and after decoding, 250,000 lines.
No directories are scanned. Exit 0 on success, 2 on usage or input errors.
`;
  class InputError extends Error {}
  const tooLarge = () => new InputError('Session exceeds the 64 MiB limit.');
  const badData = () => new InputError('Unable to decode the session. Check compression and UTF-8 encoding.');

  function options(args) {
    const opt = { min: 3, gap: 90 };
    const setInput = (mode, path) => {
      if (opt.mode) throw new InputError('Choose exactly one file, stdin, or demo.');
      opt.mode = mode;
      opt.path = path;
    };
    let literal = false;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (literal) setInput('file', arg);
      else if (arg === '--') literal = true;
      else if (arg === '--json') opt.json = true;
      else if (arg === '--fail-on-loop') opt.fail = true;
      else if (arg === '--demo') setInput('codex');
      else if (arg === '--demo-claude') setInput('claude');
      else if (arg === '-') setInput('stdin');
      else if (arg === '--min' || arg === '--gap') {
        const raw = args[++i];
        const [lo, hi] = arg === '--min' ? [2, 1000] : [1, 86400];
        if (!/^\d+$/.test(raw) || +raw < lo || +raw > hi) {
          throw new InputError(`${arg} requires an integer from ${lo} to ${hi}.`);
        }
        opt[arg.slice(2)] = +raw;
      } else if (arg === '-h' || arg === '--help') return { help: true };
      else if (arg.startsWith('-')) throw new InputError('Unknown option. Use --help for usage.');
      else setInput('file', arg);
    }
    if (!opt.mode) throw new InputError('Choose a session file, stdin (-), or --demo. See --help.');
    return opt;
  }

  // Node 22 can return after the first Zstandard frame, even for concatenated
  // logs. Determine complete frame boundaries (RFC 8878 §3) before decoding.
  function zstd(data) {
    if (!zlib.zstdDecompressSync) throw new InputError('Zstandard needs Node.js 22.15 or later.');
    const chunks = [];
    let offset = 0, size = 0, frames = 0;
    while (offset < data.length) {
      // Tiny or empty frames can otherwise trigger millions of native decoder calls.
      if (++frames > MAX_LINES) throw new InputError('Session exceeds 250,000 Zstandard frames.');
      const start = offset;
      const magic = data.readUInt32LE(offset);
      if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) {
        offset += 8 + data.readUInt32LE(offset + 4);
        if (offset > data.length) throw badData();
        continue;
      }
      if (magic !== 0xfd2fb528) throw badData();
      const flags = data.readUInt8(offset + 4);
      const single = (flags >> 5) & 1;
      offset += 5 + (1 - single) + [0, 1, 2, 4][flags & 3] + [single, 2, 4, 8][flags >> 6];
      let block;
      do {
        block = data.readUIntLE(offset, 3);
        const rle = ((block >> 1) & 3) === 1;
        offset += 3 + (rle ? 1 : block >> 3);
      } while (!(block & 1));
      if (flags & 4) offset += 4;
      if (offset > data.length) throw badData();
      const decoded = zlib.zstdDecompressSync(data.subarray(start, offset), {
        maxOutputLength: Math.max(1, LIMIT - size),
        params: { [zlib.constants.ZSTD_d_windowLogMax]: 26 }
      });
      size += decoded.length;
      if (size > LIMIT) throw tooLarge();
      if (decoded.length) chunks.push(Buffer.from(decoded));
    }
    return Buffer.concat(chunks, size);
  }

  function decode(bytes, path = '') {
    try {
      const magic = bytes.length >= 4 ? bytes.readUInt32LE(0) : 0;
      if (/\.gz$/i.test(path) || (magic & 0xffff) === 0x8b1f) {
        bytes = zlib.gunzipSync(bytes, { maxOutputLength: LIMIT });
      } else if (/\.zst$/i.test(path) || magic === 0xfd2fb528 ||
                 (magic >= 0x184d2a50 && magic <= 0x184d2a5f)) {
        bytes = zstd(bytes);
      }
      let lines = bytes.length && bytes[bytes.length - 1] !== 10 ? 1 : 0;
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] === 10 && ++lines > MAX_LINES) throw new InputError('Session exceeds 250,000 lines.');
      }
      return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    } catch (err) {
      if (err instanceof InputError) throw err;
      if (err.code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge();
      throw badData();
    }
  }

  async function read(opt) {
    if (opt.mode === 'codex' || opt.mode === 'claude') return root.WaitDemo(opt.mode);
    let input = process.stdin;
    try {
      if (opt.mode === 'file') {
        const stat = fs.statSync(opt.path);
        if (!stat.isFile()) throw new InputError('Expected one regular session file.');
        if (stat.size > LIMIT) throw tooLarge();
        input = fs.createReadStream(opt.path);
      }
      let size = 0;
      const chunks = [];
      for await (const chunk of input) {
        size += chunk.length;
        if (size > LIMIT) throw tooLarge();
        chunks.push(chunk);
      }
      return decode(Buffer.concat(chunks, size), opt.path);
    } catch (err) {
      if (err instanceof InputError) throw err;
      throw new InputError('Unable to read the session. Check file access or stdin.');
    }
  }

  async function run() {
    const opt = options(process.argv.slice(2));
    if (opt.help) return process.stdout.write(HELP);
    const text = await read(opt);
    const parsed = root.WaitParser.parse(text);
    if (!parsed.rows.length) throw new InputError('No supported Codex or Claude Code responses found.');
    const result = root.WaitTax.audit(parsed, opt.min, opt.gap);
    const demo = opt.mode === 'codex' || opt.mode === 'claude' || root.WaitDemo.matches(text,parsed.source);
    if (opt.json) {
      const {timeline, ...summary} = result;
      if (demo) summary.synthetic = true;
      process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
    } else {
      if (demo) process.stdout.write('**Synthetic demo. No real user data.**\n\n');
      process.stdout.write(root.WaitTax.markdown(result));
    }
    if (opt.fail && result.groups.length) process.exitCode = 3;
  }

  process.stdout.on('error', err => {
    if (err.code !== 'EPIPE') process.exitCode = 2;
  });
  run().catch(err => {
    const reason = err instanceof InputError ? err.message : 'Could not analyze this session.';
    process.stderr.write('WaitTax: ' + reason + '\n');
    process.exitCode = 2;
  });
})(globalThis);
