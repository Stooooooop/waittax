// Two fully synthetic sessions. Both the CLI and the page feed them through the real parser.
(function (root) {
  'use strict';
  root.WaitDemo = function demo(source = 'codex') {
    const records = [];
    const time = seconds => new Date(1700000000000 + seconds * 1000).toISOString();
    if (source === 'claude') {
      for (let i=0; i<107; i++) {
        const timestamp = time(i * 1.9);
        const check = i >= 2 && i < 105;
        const id = 'c' + i;
        records.push({timestamp, type:'assistant',message:{id:'m'+i, role:'assistant',
          content:[{type:'tool_use',id,name:'Bash',input:{command:check ? "date '+%H:%M:%S'" : 'make test'}}],
          usage:{input_tokens:check?90:1400,cache_creation_input_tokens:200,cache_read_input_tokens:12000+i*100,output_tokens:check?10:400}}});
        records.push({timestamp,type:'user',message:{role:'user',content:[{
          type:'tool_result',tool_use_id:id,content:check?timestamp:'ok'}]}});
      }
    } else {
      for (let i=0; i<36; i++) {
        const timestamp = time(i * 6);
        const ci = i >= 5 && i <= 16;
        const tty = i >= 24 && i <= 29;
        const mixed = i === 18;
        function call(name, args, suffix='') {
          records.push({timestamp,type:'response_item',payload:{type:'function_call',name,
            call_id:'call'+i+suffix,arguments:JSON.stringify(args)}});
        }
        if (tty) call('write_stdin',{session_id:123,chars:'',yield_time_ms:5000});
        else call('exec_command',{cmd:ci?'gh run view 42 --json status': mixed?'date':'make test'});
        if (mixed) call('exec_command',{cmd:'make check'},'b');
        const usage = {input_tokens:ci||tty?50000:60000,cached_input_tokens:ci||tty?49500:38000,
          output_tokens:ci||tty?20:1000};
        records.push({timestamp,type:'token_usage_record',payload:{response_id:'r'+i,usage}});
        records.push({timestamp,type:'response_item',payload:{type:'function_call_output',
          call_id:'call'+i,output:ci?(i===16?'completed':'in_progress'):tty?'':'ok'}});
      }
    }
    return records.map(entry=>JSON.stringify(entry)).join('\n')+'\n';
  };
  // Only label an imported file as synthetic if its entire content matches a
  // shipped fixture. File names alone cannot distinguish a demo from a real log.
  root.WaitDemo.matches = (text,source) => text.length < 128 * 1024 &&
    (source === 'claude' || source === 'codex') &&
    text.trim().replace(/\r\n/g,'\n') === root.WaitDemo(source).trim();
})(globalThis);
