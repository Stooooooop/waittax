// Local JSONL only. Never evaluate tool arguments or include arguments/results in a report.
(function (root) {
  'use strict';

  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const id = value => typeof value === 'string' && value.length ? value : null;
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
  const same = (a, b) => !!a && !!b && a.input === b.input && a.cached === b.cached && a.output === b.output;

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
      const usage = usageOf(m.usage, true);
      const tools = Array.isArray(m.content)
        ? m.content.filter(item => item?.type === 'tool_use' && id(item.name)) : [];
      let group = messages.get(key);
      const hasText = typeof m.content === 'string' ||
        (Array.isArray(m.content) && m.content.some(item => item?.type === 'text'));
      if (!group && !usage && !tools.length && !hasText) return;
      if (!group) {
        group = {row:newRow(line, at), seen:new Set()};
        if (key) messages.set(key, group);
      } else {
        result.duplicates++;
      }
      const row = group.row;
      row.at ??= at;
      // A streaming fragment can repeat the prompt and replace a provisional output count.
      if (usage && (!row.usage || usage.output >= row.usage.output)) row.usage = usage;
      for (const item of tools) {
        const key = id(item.id) || JSON.stringify([item.name, item.input]);
        if (group.seen.has(key)) continue;
        group.seen.add(key);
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
      if ((type === 'function_call' || type === 'custom_tool_call') && id(p.name)) {
        const callId = id(p.call_id) || id(p.id);
        if (callId && calls.has(callId)) {
          result.duplicates++;
          return;
        }
        // Parallel calls share one completion. An intervening result starts a new round.
        if (known) pending = known;
        else if (!pending || pending.answered || pending.row.usage ||
                 (responseId && pending.id && pending.id !== responseId)) {
          pending = {row:newRow(line, at)};
        }
        if (responseId) {
          pending.id = responseId;
          responses.set(responseId, pending);
        }
        const tool = {name:p.name, args:argsOf(p.arguments ?? p.input)};
        if (callId) calls.set(callId, {tool,group:pending});
        pending.row.tools.push(tool);
        return;
      }

      let usage;
      const snapshot = type === 'token_count';
      if (snapshot) {
        if (!object(p.info)) return; // Rate-limit-only event.
        const raw = p.info.total_token_usage;
        const current = usageOf(raw);
        const amount = Number.isSafeInteger(raw?.total_tokens) ? raw.total_tokens : null;
        const repeated = total && (current ? same(current, total.current) :
          amount !== null && amount === total.amount);
        usage = usageOf(p.info.last_token_usage) || delta(current, total?.current);
        if (current || amount !== null) total = {current, amount};
        if (repeated && (!responseId || known?.row.usage)) {
          result.duplicates++;
          return;
        }
      } else if (type === 'token_usage_record' || type === 'raw_response_completed') {
        if (p.guardian) return; // Independent review, not the pending tool request.
        usage = usageOf(p.usage ?? p.token_usage);
      } else return;

      if (!usage) return;
      // Newer Codex versions persist exact IDs as well as legacy cumulative telemetry.
      // Match a mirror only across sources; two distinct responses may cost the same.
      let group = known;
      if (!group && !pending && prior && prior.snapshot !== snapshot && same(usage, prior.row.usage) &&
          (!responseId || !prior.id)) {
        group = prior;
      }
      if (!group && pending && (!responseId || !pending.id || responseId === pending.id)) group = pending;
      if (!group) group = {row:newRow(line, at)};
      if (group.row.usage) result.duplicates++;
      if (!group.row.usage || !snapshot) group.row.usage = usage;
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
