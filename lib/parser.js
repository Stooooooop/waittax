// Local JSONL only. Never evaluate tool arguments or include arguments/results in a report.
(function (root) {
  'use strict';

  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const id = value => typeof value === 'string' && value.length ? value : null;
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
  const same = (a, b) => !!a && !!b && a.input === b.input && a.cached === b.cached && a.output === b.output;
  const claudeFields = ['input_tokens','cache_read_input_tokens','cache_creation_input_tokens','output_tokens'];

  function timestamp(raw) {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Date.parse(raw) : NaN;
    return Number.isFinite(n) && Math.abs(n) <= 8.64e15 ? n : null;
  }

  function usageOf(u, claude = false) {
    if (!object(u) || ![u.input_tokens, u.output_tokens, u.cached_input_tokens,
      u.cache_read_input_tokens, u.cache_creation_input_tokens].some(Number.isSafeInteger)) return null;
    const cached = count(claude ? u.cache_read_input_tokens :
      u.cached_input_tokens ?? u.input_tokens_details?.cached_tokens);
    // Anthropic reports reads and writes separately. Codex includes cache hits in input.
    const input = count(u.input_tokens) + (claude ? cached + count(u.cache_creation_input_tokens) : 0);
    return { input, cached: Math.min(cached, input), output: count(u.output_tokens) };
  }

  // An omitted cache counter differs from an explicit zero. Never infer it from
  // cumulative deltas, malformed counters, or a record with missing totals.
  function cacheState(raw) {
    if (!Number.isSafeInteger(raw?.input_tokens) || raw.input_tokens <= 0 ||
        !Number.isSafeInteger(raw.output_tokens) || raw.output_tokens <= 0) return null;
    const n = raw.cached_input_tokens ?? raw.input_tokens_details?.cached_tokens;
    if (n == null) return 'missing';
    return Number.isSafeInteger(n) && n >= 0 && n <= raw.input_tokens ? 'known' : null;
  }

  function delta(current, previous) {
    if (!current || !previous || current.input < previous.input ||
        current.cached < previous.cached || current.output < previous.output) return current;
    const input = current.input - previous.input;
    return {input, cached: Math.min(input, current.cached - previous.cached), output: current.output - previous.output};
  }

  function argsOf(raw) {
    if (object(raw)) return raw;
    if (typeof raw !== 'string') return {};
    try {
      const parsed = JSON.parse(raw);
      if (object(parsed)) return parsed;
    } catch { /* custom tools can contain plain code instead of JSON */ }
    return { input: raw };
  }

  function attachResult(tool, raw) {
    if (!tool || tool.result !== undefined) return;
    if (typeof raw === 'string') tool.result = raw;
    if (Array.isArray(raw) && raw.length && raw.every(item =>
      ['text','input_text','output_text'].includes(item?.type) && typeof item.text === 'string')) {
      tool.result = raw.map(item => item.text).join('\n');
    }
  }

  function parse(text) {
    const result = {source:'unknown', rows:[], invalid:0, duplicates:0};
    const responses = new Map();
    const calls = new Map();
    const claudeCalls = new Map();
    const messages = new Map();
    let pending = null;
    let prior = null;
    let total = null;
    let turn = null;
    let claudeSession = null;
    let interrupted = false;

    function newRow(line, at) {
      const row = {line, at, tools:[], usage:null};
      if (interrupted && result.rows.length) row.breakBefore = true;
      interrupted = false;
      result.rows.push(row);
      return row;
    }

    function claude(entry, line, at) {
      const m = entry.message;
      if (!object(m)) return;
      const key = id(m.id) || id(entry.requestId) || id(entry.uuid);
      const hasUsage = claudeFields.some(field => Number.isSafeInteger(m.usage?.[field]));
      const tools = Array.isArray(m.content)
        ? m.content.filter(item => ['tool_use','server_tool_use','mcp_tool_use'].includes(item?.type)) : [];
      let group = messages.get(key);
      const hasText = typeof m.content === 'string' ||
        (Array.isArray(m.content) && m.content.some(item => item?.type === 'text'));
      if (!group && !hasUsage && !tools.length && !hasText) return;
      if (!group) {
        group = {row:newRow(line, at), seen:new Set()};
        if (key) messages.set(key, group);
      } else {
        result.duplicates++;
      }
      const row = group.row;
      row.at ??= at;
      // Stream fragments can contain just the output update or repeat an earlier prompt.
      if (hasUsage) {
        group.counters ??= {};
        for (const field of claudeFields) {
          const value = m.usage[field];
          if (Number.isSafeInteger(value) && value >= 0) {
            group.counters[field] = Math.max(group.counters[field] ?? 0, value);
          }
        }
        row.usage = usageOf(group.counters, true);
      }
      for (const item of tools) {
        const key = id(item.id) || JSON.stringify([item.type, item.name, item.input]);
        if (group.seen.has(key)) continue;
        group.seen.add(key);
        if (item.type !== 'tool_use' || !id(item.name)) {
          row.tools.push({name:'native_tool',args:{}});
          continue;
        }
        const tool = {name:item.name, args:argsOf(item.input)};
        if (id(item.id)) claudeCalls.set(item.id, tool);
        row.tools.push(tool);
      }
    }

    function boundary() {
      pending = prior = null;
      interrupted = true;
    }

    function codex(entry, line, at) {
      const p = object(entry.payload) ? entry.payload : {};
      const type = entry.type === 'event_msg' || entry.type === 'response_item' ? p.type : entry.type;
      const turnId = id(p.turn_id) || id(entry.turn_id);
      if (turnId && turnId !== turn) {
        if (turn) boundary();
        turn = turnId;
      }
      if (type === 'session_meta') {
        boundary();
        turn = total = null;
        responses.clear();
        calls.clear();
        return;
      }
      if (['task_started','task_complete','turn_started','turn_complete','turn_aborted',
        'user_message','compacted'].includes(type) || (type === 'message' && p.role === 'user')) {
        boundary();
        return;
      }

      const responseId = id(p.response_id) || id(p.info?.response_id) || id(entry.response_id);
      const known = responses.get(responseId);
      if (type === 'function_call_output' || type === 'custom_tool_call_output') {
        const call = calls.get(p.call_id);
        if (call) {
          attachResult(call.tool, p.output);
          call.group.answered = true;
        } else if (pending && !id(p.call_id)) pending.answered = true;
        return;
      }
      const message = type === 'message' && p.role === 'assistant';
      const namedCall = type === 'function_call' || type === 'custom_tool_call';
      const toolCall = namedCall || (entry.type === 'response_item' && typeof type === 'string' && type.endsWith('_call'));
      if (toolCall || message) {
        const callId = toolCall && (id(p.call_id) || id(p.id));
        if (callId && calls.has(callId)) {
          result.duplicates++;
          return;
        }
        // An explicit ID links commentary and tools. Without IDs an unlabeled
        // assistant reply is its own response, including when usage is absent.
        if (known) pending = known;
        else if (!pending || pending.answered || pending.row.usage || pending.standalone ||
                 (message && p.phase !== 'commentary') ||
                 (responseId && pending.id && pending.id !== responseId)) {
          pending = {row:newRow(line, at)};
        }
        if (responseId) {
          pending.id = responseId;
          responses.set(responseId, pending);
        }
        if (message) {
          pending.standalone = p.phase !== 'commentary';
          return;
        }
        if (!pending.row.tools.length) {
          pending.row.line = line;
          pending.row.at = at;
        }
        // Built-in search, image generation, etc. are work even without a tool name.
        const tool = namedCall && id(p.name)
          ? {name:p.name, args:argsOf(p.arguments ?? p.input)}
          : {name:'native_tool',args:{}};
        if (callId) calls.set(callId, {tool,group:pending});
        pending.row.tools.push(tool);
        return;
      }

      let usage, rawUsage;
      const snapshot = type === 'token_count';
      if (snapshot) {
        if (!object(p.info)) return; // Rate-limit-only event.
        const raw = p.info.total_token_usage;
        const current = usageOf(raw);
        const amount = Number.isSafeInteger(raw?.total_tokens) ? raw.total_tokens : null;
        const repeated = total && (current ? same(current, total.current) :
          amount !== null && amount === total.amount);
        rawUsage = p.info.last_token_usage;
        usage = usageOf(rawUsage) || delta(current, total?.current);
        if (current || amount !== null) total = {current, amount};
        if (repeated && (!responseId || known?.row.usage)) {
          result.duplicates++;
          return;
        }
      } else if (type === 'token_usage_record' || type === 'raw_response_completed') {
        if (p.guardian) return; // Independent review, not the pending tool request.
        rawUsage = p.usage ?? p.token_usage;
        usage = usageOf(rawUsage);
      } else return;

      if (!usage) return;
      // Newer Codex versions persist exact IDs as well as legacy cumulative telemetry.
      // Match a mirror only across sources; two distinct responses may cost the same.
      let group = known;
      const cache = cacheState(rawUsage);
      if (!group && !pending && prior && prior.snapshot !== snapshot && (!responseId || !prior.id)) {
        const prev = prior.row.usage;
        // Relax equality only for adjacent tool telemetry with one explicit ID
        // and exactly one omitted cache field. Never infer across another event.
        const partial = prior.usageLine === line - 1 && prior.row.tools.length && (responseId || prior.id) &&
          cache && prior.cache && cache !== prior.cache && prev.input === usage.input && prev.output === usage.output;
        if (same(usage,prev) || partial) group = prior;
      }
      if (!group && pending && (!responseId || !pending.id || responseId === pending.id)) group = pending;
      if (!group) group = {row:newRow(line, at)};
      const previous = group.row.usage;
      if (previous) result.duplicates++;
      const matching = previous && previous.input === usage.input && previous.output === usage.output;
      // A more complete counter wins over source precedence for matching totals.
      const preserveCache = matching && group.cache === 'known' && cache === 'missing';
      const supplyCache = matching && group.cache === 'missing' && cache === 'known';
      if (!previous || supplyCache || (!snapshot && !preserveCache)) {
        group.row.usage = usage;
        group.cache = cache;
      }
      group.usageLine = line;
      group.row.at ??= at;
      if (responseId) {
        group.id = responseId;
        responses.set(responseId, group);
      }
      if (group === pending) pending = null;
      group.snapshot = snapshot;
      prior = group;
    }

    let line = 0;
    for (const raw of text.split('\n')) {
      line++;
      const value = raw.trim();
      if (!value) continue;
      let entry;
      try { entry = JSON.parse(value); }
      catch { result.invalid++; boundary(); continue; }
      if (!object(entry)) { result.invalid++; boundary(); continue; }
      const at = timestamp(entry.timestamp);
      if (['assistant','user','system'].includes(entry.type) && id(entry.sessionId)) {
        if (claudeSession && claudeSession !== entry.sessionId) {
          boundary();
          claudeCalls.clear();
          messages.clear();
        }
        claudeSession = entry.sessionId;
      }
      if (entry.type === 'system' && entry.subtype === 'compact_boundary') boundary();
      if (entry.type === 'assistant' && object(entry.message)) {
        if (result.source === 'unknown') result.source = 'claude';
        claude(entry, line, at);
      } else if (entry.type === 'user') {
        const content = entry.message?.content;
        if (!Array.isArray(content)) boundary();
        else for (const block of content) {
          if (block?.type === 'tool_result') attachResult(claudeCalls.get(block.tool_use_id), block.content);
          else boundary();
        }
      } else if (['session_meta','event_msg','response_item','token_usage_record',
        'turn_context','compacted'].includes(entry.type)) {
        if (result.source === 'unknown') result.source = 'codex';
        codex(entry, line, at);
      }
    }
    return result;
  }

  root.WaitParser = {parse};
  if (typeof module !== 'undefined' && module.exports) module.exports = root.WaitParser;
})(globalThis);
