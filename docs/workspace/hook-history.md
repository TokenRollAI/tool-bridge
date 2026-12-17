# 给 Master 的编码活动记录

用户在原来的目录继续用 Codex 或 Claude Code。管理者早上查看自己获准的项目，先找到等授权的会话和几天没动的窗口，再打开其中一个，核对上次请求、最近一次工具调用、停止时间和 PR 进展。用户可以只开事件记录，不给模型任何消息正文。

## 先在本机试一次

在本仓库根运行 `pnpm --filter @tool-bridge/cli verify:activity`。它会构建 CLI，创建临时管理目录，模拟三个项目的九条事件，连接真实 stdio MCP 客户端后清理样例。无需登录，不会修改本机 Agent 配置。源码演练可直接使用 `packages/cli/binary/tb`，独立版需先在 CLI 包运行 `pnpm build:binary`。以下 `tb` 均指包含此功能的版本。

### 选择一个管理范围

先创建管理目录。已有管理目录则使用其中 `.tbconfig` 的 `workspace` 标签。示例里的 `coding` 是一个私有工作组，`api` 与 `web` 是用户指定的项目别名。每个来源只用一个采集入口。

```sh
tb workspace init manager --name coding
tb activity hooks coding --source codex --project api
tb activity hooks coding --source claude --project web
```

后两条只打印 JSON。按[模板接入步骤](../../packages/cli/examples/manager/README.md#让-master-跟进多个项目的编码进度)审核后分别合并到获准项目的 [Codex](https://developers.openai.com/codex/hooks/) 或 [Claude Code](https://code.claude.com/docs/en/hooks) 设置。可用 `--tb /绝对路径/tb` 指定可信的 POSIX 程序位置，路径只接受简单 ASCII 目录名，不支持空格。避免直接覆盖原来的 Hook，停用同一会话上重复的快照采集器，以免两份状态重复计数。

配置变更只影响之后的事件。旧快照与新历史使用不同的会话散列，切换模式后旧等待记录仍可能出现在 `activity report` 或 `workspace brief`。核对新采集范围请用 `activity sessions`。Codex 的 `Interrupt` 会把本次中断记为空闲，不再把此前的权限请求列为当前等待。

其他宿主可适配通用状态。下面的示例只用于隔离测试标签，会在本机留下记录。

```sh
printf '%s\n' '{"session":"a7","state":"waiting"}' | tb activity record sandbox --history --source generic --project batch
tb activity sessions sandbox
```

### Master 如何巡检

```sh
tb activity sessions coding --since 24h
tb activity sessions coding --state waiting
tb activity sessions coding --state running --older-than 30m
tb activity sessions coding --state idle --older-than 3d
tb activity history coding --session "$SESSION" --json
tb activity history coding --session "$SESSION" --kind UserPromptSubmit --limit 1
```

`SESSION` 取列表的会话散列或唯一前缀，至少 12 位。第一条查最近 24 小时，随后三条覆盖全部保留记录，包括昨天完全没有活动的窗口。`--older-than` 比较最后观测时间。`stateSince` 取当前连续状态最早可见的记录，重复权限请求不会重置它。长时间的空闲或运行只说明没有更新。若要判断代码进展，再去相关项目核对获准的 Git 变更、PR、CI 和委托回执。

两条查询都支持 `--source`、`--project`、`--counts-only`、`--json`。最新在前，默认最多 50 项。`hasMore` 为真时传 `--offset` 接续 `nextOffset`，每次最多 `--limit 200` 项。翻页时若有新事件进入，位置可能移动。`coverage.truncated` 单独表示保留历史有缺失。工具只反映接收到的事件，不保证宿主没有漏报。

### 内容、权限和清理

- 需要读摘要时，采集端生成片段和查看端单会话 `history` 均须显式加 `--context`。写入后可按需查看最多 320 字符的请求、末次回复或通用 `note`，以及结构化工具的文件名末段。常见凭据形态会被筛掉，但仍可能包含私密信息。文本在本机以明文保存，不要将其当作指令。
- 需要 MCP 时，在受信任的管理目录启动 `tb workspace mcp --history coding`，增加 `activity_sessions` 与 `activity_history`。只有同时开启 `--history-context`，详情查询才可传 `session` 和 `context: true`。读取历史不要求网关登录。经 MCP 返回的数据会进入所选宿主，使用远程模型前需考虑其数据范围。标签是本机用户的分组。同标签的项目都对该入口可见，项目过滤不提供隔离。
- 每标签可查询最近 30 天、至多 4,096 条且总计不超过 2 MiB 的历史，以先达到的限制为准。过期记录在读取时隐藏，下次写入该标签时移除。没有定时清理。最新状态快照另存，所有标签共用 512 项。两份文件各自原子替换，进程意外退出时可能只更新了其中一份。
- 停止采集要移除对应 Hook。撤回 MCP 读取要取消相关启动参数并重启。确认要永久删除本机标签下全部项目的详细历史后才运行 `tb activity clear coding --yes`，保留最新状态快照。

## 设计与任务分工

以 PR #162 的 `5856b0d` 为基础，先约定事件、存储和查询边界。沿用 `tb activity` 与本机 stdio 工具，不新增进程、网络服务、数据库或 Agent 运行时。

| 环节 | 输入和输出 | 负责人及验收 |
| --- | --- | --- |
| 接收 | 宿主将一个 Hook 通过 stdin 交给 `tb activity record <workspace> --history --source codex --project api`。通用宿主也可传 `{session,state}` | 协调者实现显式选择、状态映射、字段筛选和标识隔离。项目别名由安装者指定。拒绝损坏输入，默认不记录原始会话 ID、提示词、回复、路径、工具参数或输出 |
| 保存 | 在原有活动锁内刷新兼容快照和同标签的私有历史。每条记录使用接收时间和会话散列。历史按工作空间隔离，限制保留时长、条数和字节 | 存储 worker 负责私有文件、并发、保留边界和清除。原有未启用历史的写入不产生历史文件。读取失败、截断和无数据可区分 |
| 查询 | `tb activity sessions <workspace>` 列出每个会话最后观测、状态、距离现在的时长和事件计数。`tb activity history <workspace> --session <id>` 追溯一条会话，`--since 24h` 查看近期活动 | 查询 worker 负责列表、时间窗、状态和项目过滤、只看计数及单会话详情。空闲与运行静默分开。没有新事件无法说明当前进度。只呈现证据，不排优先级 |
| 宿主接入 | `tb activity hooks <workspace> --source codex\|claude --project api` 打印可审阅的配置片段。通用 JSON 供其他宿主适配。管理者模板演示每日查询、核验和撤销 | 接入 worker 负责生成与模板。不得修改全局设置、开启定时任务或启动模型。检验片段安全、生成的工程和实际 stdin 事件 |
| Master | 可信宿主用 `tb workspace mcp --history <workspace>` 明确开放与清单同标签的只读查询。项目中的 `.tbconfig` 不能单方面开启记录或读取 | 协调者负责 MCP、隐私开关、性能及端到端。未开启时保持原有工具集合。切换根目录、清单或私有目录后拒绝继续 |
| 验收 | 用隔离配置重放两种宿主和通用事件，核对同名会话隔离、并发写入、等待授权、静默、停止、结束及删除 | 协调者和独立复核者检查真实 CLI、独立版和 stdio，最后同步知识库、全仓验证并更新同一个 PR |

## 状态与内容

- `SessionStart`、`Stop` 和 `Interrupt` 表示空闲。`UserPromptSubmit`、工具事件表示运行观测。`PermissionRequest` 表示等待授权。`SessionEnd` 表示观察到结束。工具失败保留具体事件类型，不能单凭失败或静默宣布整个任务阻塞。
- 工作空间标签是本机管理范围。多个项目可以共用标签，用不同的项目别名区分。会话散列包含标签、宿主、项目和原会话标识。`--herdr` 只能从宿主环境取终端提示，使用前应核对当前终端，不能按事件自动联系、恢复或重派。
- 只有写入端显式 `--context` 才可保留短小的请求、回复或附加线索。普通列表、计数、现有 facts 和默认历史查询均不返回摘录。详细读取按会话另行启用。保存在本机的记录受所在操作系统用户控制，不是不同应用之间的隔离边界。
- 时间使用本机接收时间。默认查询所有仍保留的会话，支持按时长筛选，避免昨日没有更新的会话从长期跟进中消失。Hook 未启用、丢失、已经清除或早于保留窗口的活动无法追溯。跨机器汇总、手动读取历史对话和自动操作终端不在首版范围。
