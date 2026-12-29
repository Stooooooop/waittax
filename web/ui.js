(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const put = (id, value) => { $(id).textContent = value; };
  const params = new URLSearchParams(location.search);
  let zh = params.get('lang') === 'zh' || (!params.has('lang') && navigator.language.startsWith('zh'));
  let mode = params.get('case') === 'clock' ? 'claude' : 'codex';
  let local = null, report, limit = 10, loadId = 0, importState = 'ready';
  // Experiments in the demos should never change how a local session is scored.
  const defaults = () => ({min:'3', gap:'90'});
  const thresholds = {demo:defaults(), local:defaults()};
  const scope = () => mode === 'local' ? 'local' : 'demo';
  const isDemo = () => mode !== 'local' || local?.synthetic;
  const t = (en,cn)=>zh?cn:en;
  const fmt = n => n.toLocaleString('en-US');
  const categories = {clock:'查询时间',sleep:'休眠',noop:'占位命令',terminal:'终端轮询',
    agent:'等待智能体',agents:'查看智能体',task:'查看后台任务',ci:'检查 CI 状态',
    gpu:'查询 GPU',process:'查询进程',multiple:'多项检查'};
  const suggestions = {
    ci:'在终端运行一次 gh run watch RUN_ID --exit-status，等 CI 结束再让智能体继续。',
    terminal:'可尝试一次有时限的长等待，或在进程完成后通知智能体，减少短间隔空读。',
    task:'让后台任务在结束时通知智能体，超时或状态变化后再检查。',
    agent:'用一次有时限的等待，让子智能体在完成时或需要干预时通知主线程。',
    agents:'等子智能体报告完成状态，减少反复查询列表。',
    gpu:'让调度器或有时限的本地监控脚本检查 GPU，就绪时再通知智能体。',
    process:'让父进程等待子进程退出，结束时再发出一次通知。',
    default:'让任务在结束时发出通知，避免模型每轮都查时间或执行休眠命令。'
  };
  function labels() {
    document.documentElement.lang = zh ? 'zh-CN':'en';
    put('language',t('中文','English'));
    $('headline').innerHTML = t('Did your agent get stuck <em>waiting?</em>','你的智能体，<em>在反复等待吗？</em>');
    put('deck',t('Find repeated checks in Codex and Claude Code logs. See the tokens behind each loop.','从 Codex 和 Claude Code 日志找出反复检查的片段，查看每段关联的 token 用量。'));
    showImportState(importState);
    put('drop',t('Local only · JSONL or gzip · 64 MiB','仅在本机处理 · JSONL 或 gzip · 上限 64 MiB'));
    put('codex',t('Codex demo','Codex 示例')); put('claude',t('Claude Code demo','Claude Code 示例'));
    put('local',t('My session','我的会话'));
    put('minimum',t('Min. repeats','最少连续次数'));put('interval',t('Max. gap','最大间隔'));
    put('label',t('Response timeline','响应时间线'));put('findings',t('Polling sequences','重复检查片段'));
    put('receipt',t('Token receipt','用量清单'));put('units',t('tokens in repeated checks','重复检查关联的 token'));
    put('save',t('Download report ↓','下载报告 ↓'));put('copy',t('Copy Markdown','复制 Markdown'));
    put('how',t('How detection works and where to find a log','识别规则和日志文件位置'));
    put('rules',t('A sequence needs consecutive responses with the same supported checks and target. Other tools, broken lines and missing timestamps interrupt it. The span runs from the first check to the last. Equal replies compare exact logged text on adjacent single-tool checks. A match can be useful work.','连续响应须只含相同的受支持检查，且目标一致。其他工具、损坏行或缺失时间会中断计数。跨度为首次和末次检查的时间差。只对相邻、单工具且结果可读的响应做文本精确比较。命中并不代表没有价值。'));
    put('locate',t('Choose one completed session under ~/.codex/sessions/ or ~/.claude/projects/. Use the CLI for .jsonl.zst. Logs can contain secrets. Never post them.','从 ~/.codex/sessions/ 或 ~/.claude/projects/ 选择单个已结束会话。.jsonl.zst 请使用命令行分析。原始日志可能包含敏感信息，请勿公开。'));
    put('privacy',t('Local processing · No log uploads · No tracking','仅在本机处理 · 日志不上传 · 无跟踪'));
    put('reset',t('Clear session & reset','清除会话并重置'));
    put('more',t('Show more ↓','查看更多 ↓'));
  }
  function render() {
    labels();
    const r = report = WaitTax.audit(mode === 'local' ? local : WaitParser.parse(WaitDemo(mode)),+$('min').value,+$('gap').value);
    for (const id of ['codex','claude','local']) $(id).setAttribute('aria-pressed',mode===id);
    $('local').hidden = !local;
    put('tag',(r.source === 'codex'?'Codex':'Claude Code')+' / '+(isDemo()?t('Synthetic','合成数据'):t('Local','本地')));
    $('metric').innerHTML = '<b>'+fmt(r.repeated)+'</b> '+t('of '+fmt(r.responses)+' responses',' / '+fmt(r.responses)+' 次响应命中');
    const ratio = r.all.tokens && r.flagged.measured ? (100*r.flagged.tokens/r.all.tokens).toFixed(1)+'%' : null;
    put('caption',r.repeated ? t(r.groups.length+' polling sequence'+(r.groups.length===1?'':'s')+'. '+(ratio?ratio+' of logged tokens.':'Token data incomplete.'),'共 '+r.groups.length+' 段连续检查。'+(ratio?'占已记录 token 的 '+ratio+'。':'用量数据不完整。')) :
      t('No repeated checks matched this rule.','当前规则未发现反复检查。'));
    const colors = ['repeat','mixed','single','work'];
    const legends = zh ? ['连续检查','混合操作','其他检查','其他响应'] : ['Repeated','Mixed','Other checks','Other responses'];
    const chart = $('timeline');
    chart.replaceChildren();
    const bins = Math.min(r.responses,120);
    for (let i=0; i<bins; i++) {
      const a = Math.floor(i*r.responses/bins), b = Math.floor((i+1)*r.responses/bins);
      const states = r.timeline.slice(a,b);
      const idx = colors.findIndex(c=>states.includes(c));
      const bar = document.createElement('i');
      bar.className = colors[idx]; bar.title = '#'+(a+1)+(b>a+1?'–'+b:'')+' · '+legends[idx];
      chart.append(bar);
    }
    chart.setAttribute('aria-label',$('metric').textContent);
    put('end',fmt(r.responses));
    $('legend').innerHTML = colors.map((c,i)=>'<span><i class="'+c+'"></i>'+legends[i]+'</span>').join('');
    put('counter',t('Mixed excluded','已排除混合响应')+' · '+r.mixed);
    put('stats',t('Merged records','合并记录')+' '+r.duplicates+' · '+t('Invalid lines','损坏行')+' '+r.invalid+' · '+
      t('Checks missing time','检查缺少时间')+' '+r.missingTime+' · '+t('Usage coverage','用量覆盖')+' '+r.all.measured+'/'+r.responses+
      (bins<r.responses?t('. Each bar groups several responses, with repeated checks shown first.','。每柱聚合多个响应，优先显示连续检查。'):''));
    put('status',r.invalid || r.missingTime || r.all.measured<r.responses ?
      t('Partial evidence. ','数据不完整。')+$('stats').textContent:'');
    const u = r.flagged;
    put('total',u.measured || !r.repeated ? fmt(u.tokens) : '—');
    const token = k => u.measured || !r.repeated ? fmt(u[k]) : '—';
    const pairs = [[t('Cache read','缓存读取'),token('cached')],[t('Other input','其他输入'),token('otherInput')],
      [t('Output','输出'),token('output')],[t('Measured checks','有用量记录的检查'),u.measured+' / '+r.repeated],
      [t('Same replies / pairs','相同结果 / 可比较对数'),r.comparable ? r.same+' / '+r.comparable:'—']];
    $('tokens').innerHTML = pairs.map(([label,value])=>'<div class="bar"><span>'+label+'</span><b>'+value+'</b></div>').join('');
    put('explain',t('Cache reads are counted once. These totals cannot tell you the bill, quota impact or potential savings.','缓存读取只统计一次。关联用量不能直接换算成账单、订阅额度或可节省金额。'));
    $('groups').replaceChildren();
    if (!r.groups.length) {
      $('groups').innerHTML = '<div class="empty">'+t('A single long wait is excluded. Check your thresholds or try another session.','单次长等待不会命中。可调整阈值或查看另一段会话。')+'</div>';
    }
    r.groups.slice(0,limit).forEach((g,i)=>{
      const item = document.createElement('details');
      item.className = 'group'; item.open = i===0;
      const equal = g.comparable? g.same+'/'+g.comparable+t(' equal reply pairs',' 对结果相同'):t('No comparable replies','无可比较的返回文本');
      const unit = g.usage.measured ? fmt(g.usage.tokens)+' tokens':'—';
      item.innerHTML = '<summary><b>'+t(WaitTax.names[g.kind],categories[g.kind])+' × '+g.count+
        '</b><span class="mono">'+g.span+'s · '+unit+'</span></summary><p>'+
        t('Lines ','日志行 ')+g.from+'–'+g.to+' · '+equal+' · '+t('Usage ','用量覆盖 ')+g.usage.measured+'/'+g.count+'</p><p>'+
        t(WaitTax.tip(g.kind),suggestions[g.kind]||suggestions.default)+'</p>';
      $('groups').append(item);
    });
    $('more').hidden = r.groups.length <= limit;
  }
  const importErrors = {
    count:['Choose one session at a time.','每次请选择一个会话。'],
    zstd:['Use the Node CLI on GitHub for Zstandard logs.','Zstandard 压缩日志请使用 GitHub 上的 Node 命令行工具。'],
    large:['Limit exceeded. Use a session up to 64 MiB and 250,000 lines.','超出上限。单个会话最多 64 MiB、25 万行。'],
    empty:['No supported responses found.','未识别到支持的响应。'],
    invalid:['Cannot read this log. Use UTF-8 JSONL or gzip.','读取失败，请选用 UTF-8 JSONL 或 gzip 文件。']
  };
  function showImportState(state) {
    importState = state;
    // Keep the old results visible, but never export them as the newly selected file.
    $('save').disabled = $('copy').disabled = state !== 'ready';
    const reason = importErrors[state];
    $('error').hidden = !reason;
    put('error',reason ? t(...reason)+t(' The previous results are still shown. Open another file or select a tab to enable export.',
      '当前仍显示上次结果。请重新选择文件或点击下方标签，再导出报告。') : '');
    put('pick',state === 'loading' ? t('Reading log…','正在读取日志…') : t('↑  Open a session log','↑  打开会话日志'));
  }
  function activate(id) {
    loadId++; mode = id; limit=10; importState='ready';
    const values = thresholds[scope()];
    $('min').value = values.min;
    $('gap').value = values.gap;
    render();
  }
  async function openLog(files) {
    const id = ++loadId, file=files[0], max=64*1024*1024;
    if (files.length!==1) return showImportState('count');
    if (/\.zst(d)?$/i.test(file.name)) return showImportState('zstd');
    if (file.size>max) return showImportState('large');
    showImportState('loading');
    try {
      let stream = file.stream();
      if (/\.gz$/i.test(file.name)) stream = stream.pipeThrough(new DecompressionStream('gzip'));
      const reader = stream.getReader(), decoder = new TextDecoder('utf-8',{fatal:true});
      let size=0, lines=0, text='';
      while (true) {
        const {value,done}=await reader.read();
        if (id!==loadId) { await reader.cancel(); return; }
        if (done) break;
        size+=value.length;
        const chunk=decoder.decode(value,{stream:true});
        lines+=chunk.split('\n').length-1;
        if (size>max || lines>250000) { showImportState('large'); await reader.cancel(); return; }
        text+=chunk;
      }
      text+=decoder.decode();
      if (lines===250000 && !text.endsWith('\n')) return showImportState('large');
      const parsed = WaitParser.parse(text);
      if (!parsed.rows.length) return showImportState('empty');
      // Replace every command, handle and reply with an ephemeral equality class.
      // Keep no raw strings while the user adjusts the thresholds.
      local = WaitTax.prepare(parsed);
      local.synthetic = WaitDemo.matches(text,parsed.source);
      activate('local');
    } catch { if (id===loadId) showImportState('invalid'); }
  }
  function summary() {
    return (isDemo()?'**Synthetic demo. No real user data.**\n\n':'')+WaitTax.markdown(report);
  }
  $('pick').onclick = ()=>$('file').click();
  $('file').onchange = event=>{openLog(Array.from(event.target.files)); event.target.value='';};
  document.addEventListener('dragover', e=>{e.preventDefault(); document.body.classList.add('drag');});
  document.addEventListener('dragleave', e=>{if (!e.relatedTarget) document.body.classList.remove('drag');});
  document.addEventListener('drop', e=>{e.preventDefault(); document.body.classList.remove('drag');openLog(e.dataTransfer.files);});
  $('language').onclick = ()=>{zh=!zh; render();};
  $('min').onchange = $('gap').onchange = ()=>{
    thresholds[scope()] = {min:$('min').value,gap:$('gap').value};
    limit=10; render();
  };
  $('more').onclick = ()=>{limit+=50;render();};
  for (const id of ['codex','claude','local']) $(id).onclick=()=>activate(id);
  $('reset').onclick=()=>{local=null; thresholds.demo=defaults(); thresholds.local=defaults(); activate('codex');};
  $('save').onclick=()=>{
    const a=document.createElement('a');
    a.download=isDemo()?'WaitTax-demo.md':'WaitTax.md';
    a.href=URL.createObjectURL(new Blob([summary()],{type:'text/markdown;charset=utf-8'}));
    a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),5000);
  };
  $('copy').onclick=async()=>{
    try {await navigator.clipboard.writeText(summary());put('copy',t('Copied ✓','已复制 ✓'));}
    catch {put('copy',t('Use Download above','请使用上方的下载按钮'));}
  };
  render();
})();
