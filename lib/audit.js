// Only the allowlisted labels and numeric observations below cross the report boundary.
(function (root) {
  'use strict';

  function probe(tool) {
    const name = tool.name.replace(/^(?:functions|tools|collaboration)\./,'');
    const a = tool.args || {};
    let kind, target;
    if (name === 'write_stdin' && (a.chars === '' || a.chars === undefined) && a.session_id != null) {
      kind = 'terminal'; target = a.session_id;
    } else if (['wait_agent','wait','wait_for_agent','wait_for_task'].includes(name)) {
      if (a.terminate) return null;
      const id = a.ids ?? a.agent_ids ?? a.targets ?? a.target ?? a.id ?? a.cell_id ?? a.task_id ?? a.agent_id;
      if (id == null && name !== 'wait_agent') return null;
      kind = 'agent'; target = [name,id];
    } else if (name === 'list_agents') {
      kind = 'agents'; target = a.path_prefix ?? '';
    } else if (name === 'TaskOutput' && a.task_id != null) {
      kind = 'task'; target = a.task_id;
    } else if (name === 'Sleep' || name === 'sleep') {
      kind = 'sleep'; target = a.duration ?? a.seconds ?? '';
    } else if (['exec_command','shell_command','Bash','shell'].includes(name)) {
      let cmd = a.cmd ?? a.command;
      if (Array.isArray(cmd) && cmd.length === 3 && /^(?:\/bin\/)?(?:ba|z)?sh$/.test(cmd[0]) &&
          /^-l?c$/.test(cmd[1])) cmd = cmd[2];
      if (typeof cmd !== 'string' || cmd.length > 2048) return null;
      cmd = cmd.trim();
      // Deliberately reject compound commands, pipes, redirections and expansions.
      if (/[;&|<>\n\r$\\\x60()]/.test(cmd)) return null;
      if (/^(?:\/bin\/)?date(?:\s+-u)?(?:\s+['"]?\+[%a-zA-Z0-9 :./_-]+['"]?)?$/.test(cmd)) kind = 'clock';
      else if (/^(?:\/bin\/)?sleep\s+\d+(?:\.\d+)?[smh]?$/.test(cmd)) kind = 'sleep';
      else if (/^(?:true|:|echo\s+['"]?(?:w|wait|waiting|\.)['"]?)$/.test(cmd)) kind = 'noop';
      else if (/^gh\s+run\s+view\s+\d+(?:\s+--json\s+(?:status|conclusion|updatedAt)(?:,(?:status|conclusion|updatedAt))*)?$/.test(cmd) ||
               /^gh\s+pr\s+checks(?:\s+\d+)?$/.test(cmd)) kind = 'ci';
      else if (/^nvidia-smi(?:\s+(?:--query-gpu=[\w.,-]+|--format=csv(?:,noheader|,nounits)*|-L|-q|-i\s+\d+))*$/.test(cmd)) kind = 'gpu';
      else if (/^ps\s+-p\s+\d+(?:\s+-o\s+[\w=,]+)?$/.test(cmd)) kind = 'process';
      else return null;
      target = [a.workdir ?? a.cwd ?? '',cmd];
    } else return null;
    return {kind, key:JSON.stringify([kind,target]), result:tool.result};
  }

  // Only compare complete, directly logged text for the exact same probe.
  function observe(row) {
    const matches = row.tools.map(probe);
    const probes = matches.filter(Boolean);
    if (!probes.length) return {kind:'work'};
    if (probes.length !== matches.length) return {kind:'mixed'};
    const sorted = probes.map(p => p.key).sort();
    const kinds = new Set(probes.map(p => p.kind));
    const result = probes.length === 1 && typeof probes[0].result === 'string' ?
      probes[0].result : null;
    return {kind:kinds.size === 1 ? probes[0].kind : 'multiple', key:JSON.stringify(sorted), result};
  }

  // Intern local values so re-running the thresholds needs no transcript content.
  function prepare(parsed) {
    const classes = new Map();
    function intern(value) {
      if (!classes.has(value)) classes.set(value,classes.size+1);
      return classes.get(value);
    }
    const rows = parsed.rows.map(({line,at,usage,breakBefore,tools})=>{
      const check = observe({tools});
      if (check.key) check.key = intern(check.key);
      if (check.result != null) check.result = intern(check.result);
      return {line,at,usage,breakBefore,check};
    });
    return {source:parsed.source,duplicates:parsed.duplicates,invalid:parsed.invalid,rows};
  }

  const sums = () => ({measured:0, cached:0, otherInput:0, output:0, tokens:0});
  function add(a, u) {
    if (!u) return;
    a.measured++;
    a.cached += u.cached;
    a.otherInput += u.input - u.cached;
    a.output += u.output;
    a.tokens += u.input + u.output;
  }

  function audit(parsed, min = 3, gap = 90) {
    if (!Number.isInteger(min) || min < 2 || min > 1000 ||
        !Number.isInteger(gap) || gap < 1 || gap > 86400) throw new Error('Invalid thresholds');
    const report = {
      source:parsed.source, min, gap, responses:parsed.rows.length, invalid:parsed.invalid,
      duplicates:parsed.duplicates, all:sums(), flagged:sums(), mixed:0, probes:0,
      missingTime:0, repeated:0, comparable:0, same:0, groups:[], timeline:[]
    };
    let streak = null, previous = null;
    function finish() {
      if (!streak || streak.count < min) return;
      const g = streak;
      g.span = (g.end - g.start) / 1000;
      delete g.start;
      delete g.end;
      report.groups.push(g);
      for (const k of Object.keys(report.flagged)) report.flagged[k] += g.usage[k];
      report.repeated += g.count;
      report.comparable += g.comparable;
      report.same += g.same;
      for (let j = g.first - 1; j < g.last; j++) report.timeline[j] = 'repeat';
    }
    parsed.rows.forEach((row, i) => {
      const p = row.check ?? observe(row);
      const candidate = !!p.key;
      report.timeline.push(candidate ? 'single' : p.kind);
      if (p.kind === 'mixed') report.mixed++;
      add(report.all,row.usage);
      if (candidate) report.probes++;
      if (candidate && row.at == null) report.missingTime++;
      const continuous = !row.breakBefore && streak && candidate && p.key === previous.key && row.at != null &&
        row.at >= streak.end && row.at - streak.end <= gap * 1000;
      if (!continuous) {
        finish();
        streak = null;
        if (candidate && row.at != null) {
          streak = {kind:p.kind, first:i+1, from:row.line, start:row.at, count:0,
            same:0, comparable:0, usage:sums()};
        }
      }
      if (streak) {
        if (continuous && p.result != null && previous.result != null) {
          streak.comparable++;
          if (p.result === previous.result) streak.same++;
        }
        streak.last = i+1;
        streak.to = row.line;
        streak.count++;
        streak.end = row.at;
        add(streak.usage,row.usage);
      }
      previous = p;
    });
    finish();
    return report;
  }

  const names = {clock:'Clock check',sleep:'Sleep',noop:'No-op',terminal:'Terminal poll',
    agent:'Agent wait',agents:'Agent list',task:'Task output',ci:'CI status',
    gpu:'GPU status',process:'Process status',multiple:'Multiple probes'};
  const tips = {
    ci:'Run gh run watch RUN_ID --exit-status once in a terminal. Ask the agent to resume on completion.',
    terminal:'Use one bounded, longer terminal wait or a completion notification. Avoid repeated short reads.',
    task:'Wait for the background task notification. Recheck only on a deadline or state change.',
    agent:'Use one bounded agent wait. Resume when a worker finishes or needs input.',
    agents:'Use a worker completion signal instead of repeatedly listing the same agents.',
    gpu:'Use an external scheduler or a bounded local monitor and notify the agent when the GPU is ready.',
    process:'Have the parent process wait for its child and emit one completion event.',
    default:'Have the task signal completion. Avoid issuing clock checks or sleeps on each model response.'
  };
  const tip = kind => tips[kind] || tips.default;
  function markdown(r) {
    const u = r.flagged;
    const lines = ['# WaitTax · ' + (r.source === 'claude' ? 'Claude Code' : 'Codex'),
      '',r.repeated+' of '+r.responses+' responses in '+r.groups.length+' repeated polling sequence'+(r.groups.length === 1 ? '.' : 's.'),
      'Rule — at least '+r.min+' consecutive matching responses, gaps up to '+r.gap+'s.',
      'Mixed responses excluded — '+r.mixed+'. Missing probe timestamps — '+r.missingTime+'.',
      'Merged records — '+r.duplicates+'. Invalid lines skipped — '+r.invalid+'.',
      '', '## Logged token counts',
      '', '| Scope | Measured responses | Cache read | Other input | Output | Total |',
      '| --- | ---: | ---: | ---: | ---: | ---: |',
      ...[['Repeated',u,r.repeated],['All',r.all,r.responses]].map(([label,s,n]) =>
        '| '+[label,s.measured+'/'+n,...['cached','otherInput','output','tokens'].map(k=>s.measured?s[k]:'n/a')].join(' | ')+' |'),
      '', 'These are associated tokens. They do not establish cost, quota impact or avoidable work.'];
    if (r.groups.length) {
      lines.push('', '## Evidence', '', '| Check | Lines | Responses | Span (s) | Equal / compared replies | Tokens |',
        '| --- | --- | ---: | ---: | --- | ---: |');
      for (const g of r.groups) lines.push('| '+[names[g.kind],g.from+'–'+g.to,g.count,g.span,
        g.comparable?g.same+'/'+g.comparable:'n/a',g.usage.measured?g.usage.tokens:'n/a'].join(' | ')+' |');
      lines.push('', '## Try next', '', ...[...new Set(r.groups.map(g=>tip(g.kind)))].map(t=>'- '+t));
    }
    return lines.join('\n')+'\n';
  }
  root.WaitTax = {audit, markdown, names, tip, prepare};
  if (typeof module !== 'undefined' && module.exports) module.exports = root.WaitTax;
})(globalThis);
