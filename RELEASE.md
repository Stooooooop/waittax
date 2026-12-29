Spot repeated checks in a Codex or Claude Code session, inspect associated token counts and download a redacted report. The examples are synthetic. Token counts cannot establish subscription charges.

- **[Try the web demo](https://stooooooop.github.io/waittax/?lang=en)** or [打开中文示例](https://stooooooop.github.io/waittax/?lang=zh).
- **WaitTax.html** — save this file and open it offline. Drag in one JSONL or gzip file.
- **waittax.js** — try `node waittax.js --demo` with Node.js 22.15+. Use this for Zstandard logs.
- **waittax-skill.zip** — unzip into your Codex or Claude Code skills folder. Includes both the instructions and CLI.
- **SHA256SUMS.txt** — checksums for those three files.

Please keep raw session logs private. [Detection rules and limits](https://github.com/Stooooooop/waittax#what-counts) · [中文使用说明](https://github.com/Stooooooop/waittax/blob/main/README.zh-CN.md)

### Changes in 1.0.2

- Demo thresholds stay separate from local logs. Your first import starts at 3 checks with a maximum gap of 90 seconds.
- The browser and CLI label unmodified sample files as synthetic, even when imported by hand.
- Both quick starts now include standalone CLI commands, expected results and the exact skill directory layout.

### Changes in 1.0.1

- Keep responses that also use built-in tools such as web search out of polling totals. Stop a sequence at a session change or a termination request.
- Preserve partial Claude Code usage updates and merge matching Codex usage records when one omits the cache count.
- Disable report export while loading a file and after an import fails. Select a tab or open another log to resume.
- Mark CLI demo reports as synthetic in both Markdown and JSON.
