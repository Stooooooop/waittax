[![WaitTax · An anxious stopwatch runs on a treadmill as a receipt unrolls](docs/assets/cover.jpg)](https://stooooooop.github.io/waittax/?lang=en)

# Did your coding agent get stuck waiting?

**WaitTax finds repeated status checks in Codex and Claude Code session logs.** See which responses only checked on a task, how often the reply stayed the same, and how much context the model processed. Runs locally with no install, account or API key.

[**Try the live demo**](https://stooooooop.github.io/waittax/?lang=en) · [简体中文](README.zh-CN.md) · [Offline HTML](https://github.com/Stooooooop/waittax/releases/latest/download/WaitTax.html) · [CLI](#command-line) · [Skill ZIP](https://github.com/Stooooooop/waittax/releases/latest/download/waittax-skill.zip) · [Releases](https://github.com/Stooooooop/waittax/releases/latest) · [MIT](LICENSE)

## Try it in 20 seconds

1. Open the [Codex demo](https://stooooooop.github.io/waittax/?lang=en). Of 36 responses, 18 are repeated checks. One response ran both a clock check and a test, so it stays out of the count.
2. Look under **CI status × 12**. Ten of eleven adjacent reply pairs match. Set the maximum gap to **5s** and watch both sequences disappear. These checks were six seconds apart.
3. Switch to the [Claude Code clock demo](https://stooooooop.github.io/waittax/?case=clock&lang=en). The agent checks the time 103 times. Every reply changes. Comparing outputs alone would miss it.

[![The actual WaitTax report for a synthetic Codex session with 18 repeated checks](https://github.com/Stooooooop/waittax/releases/latest/download/WaitTax.png)](https://stooooooop.github.io/waittax/?lang=en)

Both examples use [synthetic JSONL files](examples). They illustrate reports of [repeated clock checks](https://www.reddit.com/r/ClaudeAI/comments/1ylj3iw/claude_code_checked_the_time_103_times_in_three/) and [expensive CI monitoring](https://github.com/openai/codex/issues/69054). No user transcripts are included.

| Codex demo | Responses | Cache read | Other input | Output |
| --- | ---: | ---: | ---: | ---: |
| Repeated checks | 18 | 891,000 | 9,000 | 360 |
| All responses | 36 | 1,575,000 | 405,000 | 18,360 |

**The 900,360 tokens include cached context.** Cache reads account for 891,000 of them. This count cannot tell you what you paid. Repeated checks can be necessary. Review a sequence before changing your workflow.

## Check your session

Pick **one completed session**. In Finder press ⌘⇧G and enter a folder below. On Windows replace ~ with your user profile folder. A subagent may have a separate file.

| Client | Typical location | What to choose |
| --- | --- | --- |
| Codex | `~/.codex/sessions/YYYY/MM/DD/` | A rollout ending in `.jsonl`, or use the CLI for `.jsonl.zst` |
| Claude Code | `~/.claude/projects/` | Open the project folder and choose a session `.jsonl` |

Open the web app, select **Open a session log** or drop one file. Set minimum repeats and maximum time between checks. Expand a sequence to see the first and last response lines, observed span and a suggested change. **Download report** saves a Markdown summary.

For sensitive projects, [download the single HTML file](https://github.com/Stooooooop/waittax/releases/latest/download/WaitTax.html) and open it offline. The app has no analytics, external assets or network requests for analysis. A page visit still reaches the hosting service. Logs may contain credentials. **Never post a raw log.** Review even the summary before sharing it. It contains counts, client type, durations, categories and line numbers, with no paths, IDs, commands, timestamps, prompts or outputs.

## Command line

Use Node.js 22.15+ with no package install. [Download waittax.js](https://github.com/Stooooooop/waittax/releases/latest/download/waittax.js) and run `node waittax.js --demo` from that directory. Or use Git to get both example sessions.

```sh
git clone https://github.com/Stooooooop/waittax.git
cd waittax
node skills/waittax/waittax.js --demo
node skills/waittax/waittax.js examples/claude.jsonl --json
```

Replace the example path below with your own session. Quote paths containing spaces.

```sh
node skills/waittax/waittax.js "examples/codex.jsonl" --min 3 --gap 90 > report.md
```

The [standalone CLI](skills/waittax/waittax.js) uses CommonJS. In a project with `"type": "module"`, rename the downloaded file to `waittax.cjs` and run `node waittax.cjs --demo`. It accepts one JSONL, gzip, Zstandard file or stdin (`-`). Use `--fail-on-loop` to return exit code 3 on a match. Success returns 0 and input errors return 2. Use `--help` for options. Limit per session is 64 MiB compressed and decoded, and 250,000 lines. The browser accepts JSONL and gzip.

## Agent skill

[Download the skill](https://github.com/Stooooooop/waittax/releases/latest/download/waittax-skill.zip) and unzip it, or copy the entire [skills/waittax](skills/waittax) directory including both files to `~/.agents/skills/waittax/` for Codex or `~/.claude/skills/waittax/` for Claude Code. Restart the client, then ask it to use WaitTax on a specific session file. The skill asks the agent to read just the CLI summary. If you prefer to keep even the summary out of your model context, use the offline app directly.

For a quick installation check, ask the agent to **“Run the WaitTax demo and explain why one response was excluded.”** The demo should report 18 of 36 repeated checks and one mixed response. It never opens a real log.

## What counts?

- At least **3 consecutive responses** issuing only matching supported probes, at most **90 seconds** apart. Includes the first check. The span is the time from first to last observation. It does not measure blocked time.
- Supported signals include clock checks, simple sleeps, selected no-ops, empty terminal reads, agent waits and lists, task output, and narrow forms of GitHub CLI, GPU and process status commands. See the [exact allowlist](lib/audit.js). Mixed-tool responses, changed targets, user turns, missing times and malformed lines interrupt a sequence.
- Output equality compares adjacent single-tool results as logged. Timestamps or wrapper text can make equivalent results compare differently. A missing result has no vote.
- Codex uses response IDs where present, otherwise event order and cumulative usage snapshots. Claude Code fragments merge by message ID. Cache reads count once, cache creation goes into other input and reasoning stays within output. Missing usage is excluded from token totals. See [parser](lib/parser.js).
- **Limits** include interleaved or partial logs, unrecognized client versions, arbitrary scripts, wrapped code-mode calls and work split over multiple files. A tool-only classification does not establish what the model reasoned about. WaitTax never stops a job or edits agent settings.

## Contributing

Run `node scripts/build.js` after changing source, then `npm test`. The build regenerates the offline page, skill CLI and two fixtures. Please [report missed checks or false positives](https://github.com/Stooooooop/waittax/issues/new?template=detection.md) with invented examples. If a report helped you fix a real loop, a star helps others find the tool.
