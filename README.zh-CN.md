[![WaitTax · 跑步机上的秒表](docs/assets/cover.jpg)](https://stooooooop.github.io/waittax/?lang=zh)

# 智能体花了多少轮等结果？

WaitTax 在本机分析 Codex 和 Claude Code 会话，找出连续查时间、读终端、等子任务、查 CI 状态的片段，列出关联的缓存读取、其他输入和输出。可以导出不含命令、路径和对话原文的 Markdown 报告。

[**在线体验**](https://stooooooop.github.io/waittax/?lang=zh) · [英文说明](README.md) · [下载离线网页](https://github.com/Stooooooop/waittax/releases/latest/download/WaitTax.html) · [下载命令行](https://github.com/Stooooooop/waittax/releases/latest/download/waittax.js) · [下载 Skill](https://github.com/Stooooooop/waittax/releases/latest/download/waittax-skill.zip) · [完整发布包](https://github.com/Stooooooop/waittax/releases/latest)

## 先看两个例子

1. 打开 [Codex 示例](https://stooooooop.github.io/waittax/?lang=zh)。36 次响应中，12 次连续查 CI，6 次连续读终端。有一次查时间的同时跑了测试，单独列为混合操作。将最大间隔改到 5 秒，两段检查都会消失，因为相邻检查间隔为 6 秒。
2. 打开 [Claude Code 示例](https://stooooooop.github.io/waittax/?lang=zh&case=clock)。103 次查时间的结果都不同，但操作始终重复。

两组数据都是[合成样本](examples)。Codex 示例中，关联的 900,360 个 token 包括 891,000 个缓存读取、9,000 个其他输入和 360 个输出。无法据此推算付费金额、额度扣减或可节省比例。

[![WaitTax 桌面示例](https://github.com/Stooooooop/waittax/releases/latest/download/WaitTax.png)](https://stooooooop.github.io/waittax/?lang=zh)

## 查自己的日志

在访达中按 ⌘⇧G 打开目录，选择一份已经结束的会话。Windows 用户可把 ~ 换成个人目录。

- Codex 通常在 `~/.codex/sessions/年/月/日/`，选择一份 rollout 文件。若是 `.jsonl.zst`，使用下方命令行。
- Claude Code 通常在 `~/.claude/projects/`，进入项目目录选择 `.jsonl`。子智能体可能单独存档。

打开网页，点“打开会话日志”或拖入单个 JSONL、gzip 文件。默认连续 3 次、相邻间隔不超过 90 秒。点击片段查看起止行号、时间跨度、相邻结果相同的次数和建议。下载或复制的 Markdown 为英文，适合提交工单。

**原始日志可能包含密钥和源代码，请勿公开。** 下载离线网页后，可在断网环境中直接打开。网页不上传日志，无持久化记录。访问在线页面时托管方仍会收到普通网页请求。报告包含客户端类型、类别、计数、行号和时长，分享前请检查。

## 命令行和 Skill

使用 Node.js 22.15 及以上版本，无需安装依赖。单独下载命令行后可在文件所在目录执行 `node waittax.js --demo`，如果当前项目配置了 `"type": "module"`，将下载的文件改名为 `waittax.cjs`，再执行 `node waittax.cjs --demo`。也可克隆仓库运行下方命令。

```sh
git clone https://github.com/Stooooooop/waittax.git
cd waittax
node skills/waittax/waittax.js --demo
node skills/waittax/waittax.js examples/claude.jsonl --json
node skills/waittax/waittax.js examples/codex.jsonl --min 3 --gap 90 > report.md
```

将示例路径替换为自己的文件。支持单个 JSONL、gzip、Zstandard 文件和标准输入 `-`。最大 64 MiB，解压后同样受限，最多 25 万行。加 `--fail-on-loop` 后命中返回 3，正常为 0，输入错误为 2。

将 [skills/waittax](skills/waittax) 整个文件夹复制到 Codex 的 `~/.agents/skills/` 或 Claude Code 的 `~/.claude/skills/` 下。重启客户端，要求使用 WaitTax 分析你指定的文件。此方式会让智能体看到摘要，如希望摘要也留在本机，请直接使用离线网页。

安装后可以先问智能体“请运行 WaitTax 示例，解释为什么有一次查时间没计入重复检查。”正常结果是 36 次响应中有 18 次重复检查，另有 1 次同时运行了测试，归为混合操作。这一步不需要访问你的真实日志。

## 识别边界

只统计工具全部属于受支持检查、且目标相同的连续响应。正常工作、混合调用、用户新请求、损坏行、缺失时间会中断连续计数。时间跨度取首末检查的时间差。只有相邻单工具响应的返回文本均可读时，才比较文本是否完全相同。

Codex 优先按响应 ID 去重，旧日志依赖事件顺序和累积用量判断。Claude Code 合并同一消息的分片。缺失用量单列覆盖率。不同版本、交错事件、任意脚本、嵌套工具和跨文件任务都可能影响结果。重复检查也可能合理，工具不会自动停止任务或更改设置。

修改源码后执行 `node scripts/build.js`，再执行 `npm test`。欢迎用虚构样本提交[漏报或误报](https://github.com/Stooooooop/waittax/issues/new?template=detection.md)。
