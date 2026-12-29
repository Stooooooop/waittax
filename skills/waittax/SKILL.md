---
name: waittax
description: Audit a user-selected Codex or Claude Code session locally for repeated status checks and idle polling. Use when asked to diagnose waiting loops or investigate quota spent checking long-running jobs.
---

# WaitTax

Use Node.js 22.15 or later. Resolve the skill folder to the directory containing this file. Run only the bundled read-only analyzer.

- For a demo, run `node "<skill folder>/waittax.js" --demo` and label the findings as synthetic.
- For a real audit, use only the exact session path the user authorized. If no path was provided, ask for one. Never search for sessions or broaden the scan.

```sh
node "<skill folder>/waittax.js" "<explicit-session-path>" --json
```

Pass paths as literal arguments. Only the analyzer may read the log. Never open, print, copy, upload, or request raw session contents. Inspect only the aggregate summary. If analysis fails, report the failure without echoing sensitive paths or log data.

Summarize the strongest pattern and the evidence for it. Distinguish repeated checks from a single slow command. Flag missing coverage. Treat counts as diagnostic clues and avoid inferring a bill or guaranteed savings. Suggest one concrete change, such as waiting for a completion event before checking again. Leave files, running jobs, and agent settings unchanged.
