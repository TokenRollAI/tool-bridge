# 启动管理 Agent

## 先用本地样例演练

需要 Node.js 22+。用已安装的 `tb` 创建新目录。已复制模板的用户直接进入模板根目录。

```sh
tb workspace init manager && cd manager
```

确认模板来源和脚本可信后运行这一条。全程不需要网关、密钥或模型额度。

```sh
node scripts/brief.mjs --demo
```

应看到「离线演练」和 2 个运行、1 个等待、1 个结束。只有 1 个运行窗口超过 30 分钟无更新。先核实它的进度，再检查谁需要输入。样例内置，不读写真实活动。

## 可选 · 启动已有 Agent

宿主可能联网或计费，纯离线时到上一步即可。确认使用宿主后，在模板根目录启动。例如使用 Codex 时运行

```sh
codex '读 AGENTS.md，按 tb-manager 担任管理者。先说明你能做什么，等待我指定任务。'
```

也可在这里打开 Claude Code 或 Gemini CLI。若使用离线宿主，可以让它模拟分工

> 读 AGENTS.md，按 tb-manager 做一次离线演练。只用本地样例，模拟 worker 和独立复核员，告诉我最先要核实什么。

### 按宿主接入

先核对 `command -v tb` 是受信任的 CLI 0.46.0 或以上，PATH 不含项目或可被他人写入的目录。以下配置均按需启用。需要真正隔离权限时，给 worker 单独的执行环境和低权限身份。子代理的角色说明本身无法限制宿主的权限。

- **Codex**　在受信任的项目根启动，模板已提供 [项目子代理](https://developers.openai.com/codex/subagents/) `tb_worker` 和 `tb_reviewer`。例如「请让 tb_worker 列出这份清单的共享范围，tb_reviewer 独立核对遗漏，只读 .tbconfig」。如需接入已绑定的资料，手动运行一次 `codex mcp add tb_workspace -- tb workspace mcp`。撤销用 `codex mcp remove tb_workspace`。
- **Claude Code**　普通启动只读入管理者指引。想同时启用本机活动、两个角色和只读 MCP 时，先检查 [插件内容](adapters/claude)，在本目录运行 `claude --plugin-dir ./adapters/claude`。下次省略参数即停用这次的临时加载。Hook 使用固定标签 `team`，改名时逐项同步。不要重复配置相同的 Hook 或 MCP。参见 [本地插件加载](https://code.claude.com/docs/en/plugins)。
- **其他宿主**　让 Agent 读取 `AGENTS.md`，使用 CLI，或把 `tb workspace mcp` 配成 stdio 服务，工作目录保持为项目根。宿主没有子代理时可直接完成单人核对，注明未做独立复核。

MCP 仅使用保存的个人登录。不要在项目内写入密钥。Hook 可能收到含任务正文的输入，`tb activity record` 只保留会话与标签的散列、状态及本地接收时间，不上传。超过 64 KiB 的事件会被拒绝，后续巡检可能缺少更新。多个子代理可能共用同一会话标识，不能由此统计实际工作人数。

## 可选 · 本机巡检

以下各项手动启用。先在根目录运行 `tb workspace plan --json`，核对 `root` 和 `.tbconfig` 的 `workspace`。示例值为 `team`，改名后同步改 hook。相同账户和配置目录下，同名工作空间共享本机活动。

**记录**　在可信宿主的个人 hook 设置中，仅为选定的工作空间配置 `/opt/node/bin/tb activity record team`。将路径换成可信的绝对路径。每次从标准输入接收一条 JSON，如 `{"hook_event_name":"UserPromptSubmit","session_id":"sample"}`。只传事件名和会话标识。可选事件包括 `UserPromptSubmit`（运行）、`PermissionRequest`（等待）、`Stop`（空闲）、`SessionEnd`（结束）。这会写入本机私有活动记录。移除 hook 即停止采集。

**可选的 Herdr 定位**　只有希望保留当前本机终端号时才在记录命令末尾加 `--herdr`。它只读取环境中的 `HC_TERMINAL_ID`，报告中的 `terminal` 可供管理者在本机核对原窗口。不能把终端号当作身份凭证。先对照任务、进程和窗口是否仍匹配，再决定是否追问，不自动发送消息。

**查看**　将下方路径换为已核验的可执行文件绝对路径。脚本只运行一次 `tb workspace brief --counts-only --json`，同时检查当前目录就是声明根目录。只输出计数和建议，不落盘、不调用模型。无记录会明确提示。退出码 1 表示失败，2 表示有运行窗口需要核实。

```sh
/opt/node/bin/node scripts/brief.mjs --tb /opt/node/bin/tb
```

**定时**　[cron/manager.crontab](cron/manager.crontab) 示例在工作日早上 9 点巡检。将审过的 `scripts/brief.mjs` 单独复制到仓库外本人独占的目录（示例为 `/home/lin/.local/lib/tb-manager/`，权限 0700）。使用真实文件，不用软链接。替换全部路径，确保与 hook 使用相同的用户和配置目录。先手动运行时间字段后的命令，确认系统能接收 stdout 和 stderr，检查 cron 邮件去向。再用普通用户的 `crontab -e` 追加这一行，删除该行即可停用。不要让 cron 跟随项目脚本更新。

## 可选 · 在原项目里复盘

在信任的 Git 项目里检查 `gh auth status --hostname github.com` 与 `git remote get-url origin`。只有在已获准使用该仓库和对应来源时，才运行以下步骤。模板不会自动连接账号或扫描会话。

```sh
tb work discover --github owner/repo --days 14
```

把 `owner/repo` 换成实际仓库。默认只查 GitHub PR 元数据。可按需加 `--codex` 或 `--agy` 匹配本机索引，另加 `--pr-titles` 可显示 GitHub 标题。用 `--out ~/tb-work.json` 在当前仓库外创建私有文件，可在工作台「按目标跟进 → 查看本机线索」核对。勿分享或提交快照。缺少某个索引时先确认范围，再省略对应选项。

逐项核实后，使用建议的保存命令，手工加 `--goal '设备重连'` 把相关 PR 归到同一目标。用 `tb work journal` 离线查看，用 `tb work forget 记录ID` 撤销。项目里有 `.tbconfig` 时还可用 `tb workspace brief --journal`。离线记录保存在当前用户的本机配置里，切换登录仍然可见。

## 可选 · 接入网关

只在已授权时操作。两个窗口使用各自的低权限身份。可用不同系统用户，或为各窗口设置不同的私有 `XDG_CONFIG_HOME`。检查 `TB_BASE_URL`、`TB_SK` 不会覆盖预期身份，再分别用 `tb login --base-url https://你的网关` 交互登录，运行 `tb whoami` 核对。凭据、证明和任务原文都留在仓库外。

**绑定资源**　空列表无需 apply。需要时将获准的资源 URI 填入 `.tbconfig` 的 `resources`，重新运行 `tb workspace plan --json`。逐项确认目录、网关、现有绑定和目标资源后，用本次结果的非空值执行 `tb workspace apply --approve <approval>`，再用 `tb workspace show --json` 核对。绑定不授予新权限。

### 在一个窗口看两类进展

在工作空间内按需执行。第一条离线。第二条会读取当前登录的收发委托，包含其他项目，需要先核对身份和范围。

```sh
tb workspace brief
tb workspace brief --tasks --pages 2
```

第一段是当前标签下的本机等待和超时，第二段是这个登录能看到的网关委托。每段最多展示 8 条需要关注的记录。用 `--json` 取回已加载的全部待处理项。每箱每页最多 100 条，默认 1 页。看到部分结果时可以增加页数，最多 10 页。两箱未读完整时，有的工作还不能确定是否需要本人处理。读取失败会停止，不会把缺失的一箱算作空。

可以请管理者「先看哪些事需要我确认，再按交付物复盘这周。只用我授权的材料，列出一件值得减少的重复劳动」。[管理者技能](.agents/skills/tb-manager/SKILL.md) 要求按实际交付归并子会话，保留结论、依据和分歧。

### 把同一目标的多份委托放在一起

发出两项委托后，打开「工作台 → 按目标跟进 → 从已发出添加跟进」。勾选这两项，输入一个简短的非敏感目标名。指令和报告留在原任务，跟进记录只保存关联、提醒和个人判断。同一网关密钥能跨设备查看，换用另一把密钥会看到独立的一份。

也可以在终端操作。把两个变量设成刚才核实的委托 ID。第一条会保存关联，不会通知对方。

```sh
tb work track "移动端工作台" "$DEV_TASK" "$REVIEW_TASK"
tb workspace brief --work
tb work ls --attention
```

同名目标计一次。先看最需要判断的一项，点「核对报告」或用 `tb task get` 查证。分别决定验收、待修改或撤销。有人已交付、另一人还在等待时，报告需先验收。标为待修改不会自动向 worker 发送返工请求。可运行 `tb work --help` 查看命令。

### 让定时巡检只在有事时输出

只有已确认网关身份并同意读取该登录下所有跟进时才加 `--work`。先手动运行，再决定是否修改仓库外的 cron 副本。

```sh
node scripts/brief.mjs --tb /opt/node/bin/tb --work --only-alerts
```

脚本只请求计数。移除 `--work` 即恢复离线。用 `--only-alerts` 时，若没有等待输入、静默超时、目标待判断或不可见记录，成功检查会保持安静。退出码 1 表示巡检失败，2 表示有静默超时、待判断目标或不可见记录。仅等待输入时会提示并返回 0。若使用 cron，请先检查它的输出会发往哪里。

### 可选 · 给另一台机器一份计数

默认不上传。以下示例会在指定 Context 创建或覆盖一个条目。只在核对目标网关、命名空间读者、写权限和覆盖范围后使用。每台设备用单独的路径。先检查第一条命令的输出。

```sh
summary=$(tb workspace brief --counts-only --json) && printf '%s\n' "$summary"
```

确认要共享后，在同一个终端执行。将示例的命名空间和条目路径换成自己的。

```sh
test -n "$summary" && tb ctx put reviews/notes laptop.json --content "$summary" --content-type application/json
```

接收方可在自己的已授权工作空间绑定 `context://notes/laptop.json`，用 `tb workspace get context://notes/laptop.json` 检查时间和计数。只是一份快照，过期或没有更新时进度未知。不要把来自多台机器的账号委托计数相加。

### 跨窗口委托

接收方 B 在 `system/agent/reviewer` 有 `register`，管理者 A 在同一路径有 `read,call`。下列命令会改变真实状态，请在相应窗口逐步执行。登记和委托不会启动模型。

**B · 登记一次，每个接收窗口单独开会话。** 家目录须在共享项目外。

```sh
tb agent register reviewer &&
session_dir=$(mktemp -d "$HOME/.tb-review.XXXXXXXX") &&
  export TB_AGENT_SESSION_FILE="$session_dir/session.json" &&
  tb agent open reviewer
```

**A · 核对接收方后发出委托。** 指定窗口时将登记名 URI 换成列出的 `session://reviewer/…`。不要传会话文件。

```sh
tb agent ls --name reviewer
tb delegate agent://reviewer '独立复核这条判断：等待输入 45 分钟是否算运行超时？请说明依据。'
tb task ls --box sent
```

**B · 同一窗口领取并回报。** 将 `TASK_ID` 设为已核实的任务 ID。先核对发起方、内容、范围与状态，再领取。只有领取成功才开始复核。

```sh
tb task ls --box inbox
tb task get "$TASK_ID"
tb task claim "$TASK_ID"
```

核实后按实际结果回报，例如 `tb task complete "$TASK_ID" '不计入。只有 running 超过阈值才标记 stale。'`。无法完成时改用 `tb task decline "$TASK_ID" '说明具体原因'`。会话到期前用 `tb agent heartbeat` 续期，全部交付后用 `tb agent close` 关闭。

**A · 验收。** 在 A 设置同一个 `TASK_ID`，用 `tb task get "$TASK_ID"` 核对状态和报告。发出后回执不明，先查 `tb task ls --box sent --json`，必要时以原身份、原输入和原 `--request-id` 恢复。出现 `needs_review` 先核实原窗口已做的事，禁止自动重派。
