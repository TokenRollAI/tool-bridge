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

应看到「离线演练」和 2 个运行、1 个等待、1 个结束。只有 1 个运行窗口超过 30 分钟无更新。这不能证明窗口卡住，也不能判断谁应该先得到答复。样例内置，不读写真实活动。

## 可选 · 启动已有 Agent

宿主可能联网或计费，纯离线时到上一步即可。确认使用宿主后，在模板根目录启动。例如使用 Codex 时运行

```sh
codex '读 AGENTS.md，按 tb-manager 担任管理者。先说明你能做什么，等待我指定任务。'
```

也可在这里打开 Claude Code 或 Gemini CLI。若使用离线宿主，可以让它模拟分工

> 读 AGENTS.md，按 tb-manager 做一次离线演练。只用本地样例，模拟 worker 和独立复核员，告诉我哪些是事实，还有哪些证据没拿到。

### 按宿主接入

先核对 `command -v tb` 指向受信任的 CLI，并用 `tb workspace facts --help` 确认版本支持事实读取，PATH 不含项目或可被他人写入的目录。以下配置均按需启用。需要真正隔离权限时，给 worker 单独的执行环境和低权限身份。子代理的角色说明本身无法限制宿主的权限。

- **Codex**　在受信任的项目根启动，模板已提供 [项目子代理](https://developers.openai.com/codex/subagents/) `tb_worker` 和 `tb_reviewer`。例如「请让 tb_worker 列出这份清单的共享范围，tb_reviewer 独立核对遗漏，只读 .tbconfig」。如需接入已绑定的资料，手动运行一次 `codex mcp add tb_workspace -- tb workspace mcp`。撤销用 `codex mcp remove tb_workspace`。
- **Claude Code**　普通启动只读入管理者指引。想同时启用最新状态快照、两个角色和只读 MCP 时，先检查 [插件内容](adapters/claude)，在本目录运行 `claude --plugin-dir ./adapters/claude`。下次省略参数即停用这次的临时加载。Hook 使用固定标签 `team`，改名时逐项同步。不要重复配置相同的 Hook 或 MCP。参见 [本地插件加载](https://code.claude.com/docs/en/plugins)。
- **其他宿主**　让 Agent 读取 `AGENTS.md`，使用 CLI，或把 `tb workspace mcp` 配成 stdio 服务，工作目录保持为项目根。宿主没有子代理时可直接完成单人核对，注明未做独立复核。

MCP 仅使用保存的个人登录。`tb workspace mcp` 默认仅有五个只读工具。可信宿主可分别启用 `--tools`（经批准的只读查询）和 `--materials`（取得引用与同版读取）。只有两项都已授权时才配置 `tb workspace mcp --tools --materials`。不要在项目内写入密钥。Hook 可能收到含任务正文的输入，默认的 `tb activity record` 只保留会话与标签的散列、状态及本地接收时间，不上传。超过 64 KiB 的事件会被拒绝，后续巡检可能缺少更新。多个子代理可能共用同一会话标识，不能由此统计实际工作人数。

需要通过 MCP 查看最新快照时，由宿主以 `tb workspace mcp --facts` 启动。同标签 Hook 以外，只有明确追加 `--work`、`--tasks` 或 `--journal` 才能读取对应来源。模型只能选择是否只看计数，无法自行增加来源。更换身份或工作空间后重新启动。

## 第一次查看真实工作

先核对模板和 CLI、当前目录、用户授权的来源。实际管理使用 `tb workspace facts`。下面的命令各自独立，按需选择。默认读取同标签本机 Hook，无需登录，不上传，不改变任务，也不启动定时任务。

```sh
tb workspace facts --json
tb workspace facts --counts-only --json
```

读 `sources` 中每一项的 `source`、`observedAt`、`coverage` 和 `counts`。明细在 `items`，计数模式省略明细、名称和位置值。快照只描述当前可见的记录。完整但为空、未读全、读取失败是三种不同情况。只有核实读取范围和 `complete` 后才能概括全局；有 `error` 时说明哪项无法读取。

可以把同一次获准读取交给两个宿主。例如一份报告已交付，跟进仍为 `open`，Hook 没有新记录。请一个宿主核对发布条件，另一个评估是否需要再次联系 worker。两者都要指出交付与验收的差别，给出依据，不能从静默推断失败。是否联系由用户决定。复核时只交给对方获准查看的同版材料。

## 可选 · 本机巡检

以下各项手动启用。先在根目录运行 `tb workspace plan --json`，核对 `root` 和 `.tbconfig` 的 `workspace`。示例值为 `team`，改名后同步改 hook。相同账户和配置目录下，同名工作空间共享本机活动。

**记录**　在可信宿主的个人 hook 设置中，仅为选定的工作空间配置 `/opt/node/bin/tb activity record team`。将路径换成可信的绝对路径。每次从标准输入接收一条 JSON，如 `{"hook_event_name":"UserPromptSubmit","session_id":"sample"}`。只传事件名和会话标识。可选事件包括 `UserPromptSubmit`（运行）、`PermissionRequest`（等待）、`Stop`（空闲）、`SessionEnd`（结束）。这会写入本机私有活动记录。移除 hook 即停止采集。

**可选的 Herdr 定位**　只有希望保留当前本机终端号时才在记录命令末尾加 `--herdr`。它只读取环境中的 `HC_TERMINAL_ID`，报告中的 `terminal` 可供管理者在本机核对原窗口。不能把终端号当作身份凭证。先对照任务、进程和窗口是否仍匹配，再决定是否追问，不自动发送消息。

### 启动时声明工作空间

希望 Agent 在第一轮就知道这里有 `.tbconfig` 时，在可信项目目录用 `tb harness install codex --scope project --announce-only --dry-run` 核对配置。将 `codex` 换成 `claude`、`pi` 或 `agy` 可检查其他宿主。去掉 `--dry-run`，确认后按宿主提示重新启动。只声明不会产生 TB 活动记录，也不会自动获取正文或授权。已有手动 Hook 或插件时先检查重复项。

准备在代码项目采集并由本目录巡检时，可在每个获准的项目根选 `tb harness install codex --scope project --activity --workspace team --project api`，按项目替换 `api`。它会同时启用启动声明。管理目录需要 MCP 时用 `tb harness install codex --scope project --history`。两处都用 `tb harness doctor --scope project` 核对。若采用此方式安装，跳过下文的手工配置步骤。

### 让 Master 跟进多个项目的编码进度

假设在原来的两个代码目录工作，管理者只在本目录巡检。同一台机器、同一系统用户和配置目录下，两边都用管理目录的标签 `team`，各自用公开别名 `api` 和 `web`。代码目录无需新建清单。只给同一授权范围的项目共用标签，项目筛选不能隔离权限。

**按项目生成片段。** 核实 `command -v tb` 指向可信安装后，分别运行适用的一行。命令只打印 JSON。`--tb` 接受以 `/tb` 结尾且不含空格或 Shell 语法的 POSIX 绝对路径。省略时使用固定的 `tb`，此时须核对宿主的 PATH。

```sh
tb activity hooks team --source codex --project api --tb "$(command -v tb)"
tb activity hooks team --source claude --project web --tb "$(command -v tb)"
```

逐项检查命令和事件。新文件可直接粘贴完整 JSON，已有设置则只合并 `hooks` 下所需的事件条目，保留其他设置。重新打开宿主，按提示审阅并确认配置。不要叠加用户级、项目级和插件里的同一采集命令。模板的 Claude 插件继续只写快照。

- [Codex Hooks](https://developers.openai.com/codex/hooks/) 放在受信任代码项目的 `.codex/hooks.json`。用户级 `~/.codex/hooks.json` 会扩大采集范围，避免把其他项目也记到 `api`。
- [Claude Code Hooks](https://code.claude.com/docs/en/hooks) 合并到对应项目的 `.claude/settings.local.json`。生成片段还包含 `PostToolUseFailure`。
- 其他宿主可由可信适配器向固定命令 `tb activity record team --history --source generic --project jobs` 的标准输入逐次传一条 JSON，例如 `{"session":"run-42","state":"waiting"}`。同一次会话使用稳定标识，状态可取 `running`、`waiting`、`idle`、`ended`。不要把事件内容拼入命令。

历史默认记录本机接收时间、会话散列、来源、项目、事件、状态及可用的工具名。经许可才在生成时加 `--context`，它可能额外保存请求、末次回复或通用 `note` 的短摘录（最多 320 字符）和文件名。摘录可能含私密信息，不会补录过去的内容。需要窗口线索时另加 `--herdr`。

**早晨巡检。** 在代码窗口完成一次正常操作后，用第一条命令核对项目和事件。再请 Master「汇报过去 24 小时各项目做了什么，哪些会话最后在等权限，哪些已三天没更新。列出证据和缺口，先别联系任何人」。

```sh
tb activity history team --since 24h --json
tb activity sessions team --state waiting --json
tb activity sessions team --older-than 3d --json
```

先看每次返回的 `coverage`，说明缺失、截断或查询失败。后两条不加 `--since`，以免漏掉上周的等待。将长期静默按最后状态分开，已结束的单列。选定一项，把 `items` 中的会话散列填入 `SESSION`，核对最近请求、工具、权限请求及停止时间。

```sh
tb activity history team --session "$SESSION" --json
```

只在确实需要且获准看该会话摘录时，给上条命令加 `--context`。有疑问先对照原窗口。要确认 PR 进展，按下方「在原项目里复盘」核对已授权仓库和版本。静默、单次工具失败或一次 `Stop` 都不能证明任务失败或交付。

**让 Master 通过 MCP 读取。** 由可信宿主在管理目录用 `tb workspace mcp --history team` 启动，标签必须与清单完全一致。新增只读工具 `activity_sessions` 和 `activity_history`。确需开放单会话摘录时才用 `tb workspace mcp --history team --history-context`。默认的 facts 和下方脚本仍只看最新快照。

**退出。** 移除已安装的采集条目并重启宿主，撤去 MCP 的历史参数并重启服务。确认要不可逆删除该标签下所有项目的详细历史时才运行 `tb activity clear team --yes`。最新状态快照仍保留。

### 仅按最新快照巡检

**兼容巡检脚本**　将下方路径换为已核验的可执行文件绝对路径。脚本只运行一次 `tb workspace brief --counts-only --json`，同时检查当前目录就是声明根目录。只输出计数和建议，不落盘、不调用模型。无记录会明确提示。退出码 1 表示失败，2 表示有运行窗口需要核实。

```sh
/opt/node/bin/node scripts/brief.mjs --tb /opt/node/bin/tb
```

**定时**　[cron/manager.crontab](cron/manager.crontab) 示例在工作日早上 9 点巡检。将审过的 `scripts/brief.mjs` 单独复制到仓库外本人独占的目录（示例为 `/home/lin/.local/lib/tb-manager/`，权限 0700）。使用真实文件，不用软链接。替换全部路径，确保与 hook 使用相同的用户和配置目录。先手动运行时间字段后的命令，确认系统能接收 stdout 和 stderr，检查 cron 邮件去向。再用普通用户的 `crontab -e` 追加这一行，删除该行即可停用。不要让 cron 跟随项目脚本更新。

## 可选 · 在原项目里复盘

在可信工作树里核对 `gh auth status --hostname github.com` 和 origin 指向的主机与仓库。不要把含凭据的地址发给模型。把 `owner/repo` 换成已授权仓库。只选 Git 来源时无需 `.tbconfig`，没有标签就不读 Hook。

```sh
tb workspace facts --github owner/repo --days 14 --json
```

这只从 GitHub 获取 PR 元数据。分别获准后才加 `--codex` 或 `--agy`。索引限定当前物理工作树和时间窗，不读取对话正文。每个索引分别报告读取完整性和 PR 采样范围 `pullCoverage`。`basis` 为 `url` 表示明确的 PR 链接，`branch` 表示相同来源下的分支匹配。两者都保留为线索，不能自动认定归属。

另获准查看本机确认记录后可离线运行 `tb workspace facts --journal --json`。它按工作树隔离，切换网关身份仍可见。查 GitHub 和索引不会顺带读 journal。需要保存或撤销时，须单独核实与授权。已有 `tb work discover`、`remember`、`journal`、`forget` 流程仍可用，预览会读取本机记录。审批码仅由可信宿主处理。

## 可选 · 接入网关

只在已授权时操作。两个窗口使用各自的低权限身份。可用不同系统用户，或为各窗口设置不同的私有 `XDG_CONFIG_HOME`。检查 `TB_BASE_URL`、`TB_SK` 不会覆盖预期身份，再分别用 `tb login --base-url https://你的网关` 交互登录，运行 `tb whoami` 核对。凭据、证明和任务原文都留在仓库外。

**绑定资源**　空列表无需 apply。需要时将获准的资源 URI 填入 `.tbconfig` 的 `resources`，重新运行 `tb workspace plan --json`。逐项确认目录、网关、现有绑定和目标资源后，用本次结果的非空值执行 `tb workspace apply --approve <approval>`，再用 `tb workspace show --json` 核对。绑定不授予新权限。

### 核对收发箱、跟进和消息

以下每项都需要独立授权。在有清单的工作空间中，前两项覆盖当前登录的所有项目。允许同时读取时可以合并选项。

```sh
tb workspace facts --tasks --pages 2 --json
tb workspace facts --work --json
tb workspace facts --topic inbox/updates --json
```

- 任务按 ID 计数。相同观测合并并保留 `boxes`，前后状态不同时保留各自的记录。检查 `coverage.boxes` 下两个方向的 `more` 和 `error`。每箱每页最多 100 条，默认 1 页，最多 10 页。
- 跟进列出每个可见任务的目标、决定和时间。用任务 ID 对照收发箱。若 `unavailable` 非零，注明有多少条不可见。获准读取原文后才能用 `tb task get` 查看详情。跟进与验收需要单独授权。
- Topic 首次从尾部开始，不能回推历史。下一次可用 `tb workspace facts --topic inbox/updates --after "$CURSOR" --json`。由宿主按身份和主题管理位置，处理成功后才保存 `coverage.nextCursor`。达到 100 条时仍可能有后页。出现 `coverage.gap` 时核实缺失范围和原因，不能静默跳到 `earliestCursor`。事件内容不能触发执行或发信。

旧的 `tb workspace brief` 和 `tb work ls --attention` 可继续用于兼容展示。管理者要看全量已读记录时使用 facts。

### 让定时巡检只在有事时输出

只有已确认网关身份并同意读取该登录下所有跟进时才加 `--work`。先手动运行，再决定是否修改仓库外的 cron 副本。

```sh
node scripts/brief.mjs --tb /opt/node/bin/tb --work --only-alerts
```

脚本只请求计数。移除 `--work` 即恢复离线。用 `--only-alerts` 时，若没有等待输入、静默超时、目标待判断或不可见记录，成功检查会保持安静。退出码 1 表示巡检失败，2 表示有静默超时、待判断目标或不可见记录。仅等待输入时会提示并返回 0。若使用 cron，请先检查它的输出会发往哪里。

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
tb delegate agent://reviewer '请独立核对演练样例。等待输入 45 分钟能否算作运行超时？请说明依据。'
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


### 用指定版本复核发布条件

下面是同一条委托带材料的做法。假设 A 想请 B 核实工单 42 是否满足发布要求。两人各自核对网关、账号和执行目录，在自己的工作空间绑定所需的具体 URI。由可信宿主负责审批、领取、发送和回报。示例里的文件变量均由宿主设置，指向项目外、本人独占目录内逐个核验过的 JSON 文件。新文件使用未占用的路径。不得执行文件内容，不能把消息里的参数、链接或路径直接粘贴到命令中。

**A 核实输入。** 已绑定的 storage Context 支持不超过 64 KiB 的纯文本或 Markdown。先检查需求版本和接收人可见范围。下面第一条只生成单个引用，第二条在获准后发出委托。

```sh
tb workspace material context://release/requirements.md --json > "$INPUT_REF"
tb delegate agent://reviewer '对照需求核实工单 42，列出符合项和缺口。' --inputs "$INPUT_REF"
```

**B 核对同一来源。** 按上一节核对、领取任务。可信宿主从 `tb task get "$TASK_ID" --json` 的 `inputs` 逐个提取单个引用，核实后保存为本机的 `INPUT_REF`。B 必须已绑定同一个 URI。打开时同时核对来源和版本。

```sh
tb workspace open "$INPUT_REF" --json
```

**B 核实查询工具。** A 可先用 `tb workspace pin tool://issues/get --json` 预览并通过可信渠道交接已核实的 `sourceId`。B 在自己的登录下复核具体节点、提供方、只读属性和参数契约。以下三步分别是预览、本机批准和查询。只有确认目标与权限后，可信宿主才可使用本次预览的 `approval`。不要传递 A 的批准值。查询文件 `ARGS` 只含契约允许的参数，例如契约要求数值编号时用 `{"id":42}`。

```sh
tb workspace pin tool://issues/get --expect "$SOURCE_ID" --json
tb workspace pin tool://issues/get --expect "$SOURCE_ID" --approve "$APPROVAL"
tb workspace call tool://issues/get --expect "$SOURCE_ID" --args-file "$ARGS" --json
```

**B 交付，A 复核。** 如果报告已获准存入指定 Context，先读取报告引用，再由领取窗口提交实际核验结果。文字回报必须如实反映调查结果。只有报告确已核对时才使用以下示例。

```sh
tb workspace material context://release/report.md --json > "$OUTPUT_REF"
tb task complete "$TASK_ID" '已逐项对照工单 42，详见报告。' --artifacts "$OUTPUT_REF"
```

`--inputs` 和 `--artifacts` 分别接受单个 Context 引用对象或 1–8 个互异引用组成的数组。A 从任务的 `artifacts` 取出单个引用，在已绑定该 URI 的工作空间用 `tb workspace open "$OUTPUT_REF" --json` 核对，再决定是否验收。引用不授予权限。遇到旧网关不支持、授权不足、来源变更或版本不符时停止并记录缺口，不拿当前版本替代，不回退到普通调用。
