# 接入现有的 Agent 宿主

**从会话启动声明开始。** 在可信项目的根目录加一份 `.tbconfig`，让开发者照常打开自己的 Agent。接好启动 Hook 后，Agent 可以在第一轮之前得知工作空间名称、资源类别与数量、少量公开资源名，以及从哪里核对绑定。TB 既不自动应用清单，也不会自动拉取材料正文。

```yaml
version: 1
workspace: coding
resources:
  - tool://issues/find
  - context://spec/Release.md
```

例如上面的声明会告诉 Agent 有一个工具和一份 Context，给出 `tool://issues` 和 `context://spec` 两个名称示例。它不会把文件名、目录、网关密钥或确认码带进对话。清单内容来自仓库，按不可信数据处理。某个资源是否已经绑定、是否有权读取或调用，需要另行核对。

### 不改配置，先试一次

用 CLI 0.46.0 对应的源码构建或独立版。在仓库根运行 `pnpm --filter @tool-bridge/cli verify:harness`，可离线演练四个宿主。若本机还没有新版全局命令，以下示例可将 `tb` 替换为构建好的 `packages/cli/binary/tb` 的绝对路径。

```sh
tb harness ls
tb harness run codex --announce-only --dry-run
tb harness run pi --announce-only
```

最后一条会启动本机的 Pi。临时运行沿用宿主本来的登录、权限和计费，额外参数放到 `--` 后。不会在用户目录或项目目录安装配置。Pi 本次启动的扩展文件在临时目录，正常退出或收到可处理的中断后清理。已有同类入口时停止，避免重复采集。

### 接到平时用的窗口

```sh
# 查看已装宿主和准备写入的启动入口，不采集、不写文件
tb harness install --all --announce-only --dry-run

# 仅为当前项目启用 Codex 启动声明和只读工作空间 MCP
tb harness install codex --scope project --announce-only --mcp

# 当前项目的 Claude Code 同时记录历史，项目别名为 api
tb harness install claude --scope project --activity --project api

# 确认配置是否完整
tb harness ls --scope project
tb harness doctor claude --scope project
```

不指定 `--scope` 时作用于个人全局。项目模式以最近一份有效 `.tbconfig` 的目录为根，没有清单时使用当前目录。首次安装请在目标根目录操作。项目配置会使用本机程序的绝对路径，注意 Git 跟踪范围。不要在不可信项目里安装可执行配置。重新打开宿主，按其原有规则审阅项目和 Hook。没有匹配清单时不发出声明，遇到无效清单只给固定的检查提示。查找遇到 Git 边界即停止。

| 想开放什么 | 安装选项 | 数据范围 |
| --- | --- | --- |
| 只介绍项目 | `--announce-only` | 只处理 SessionStart，不保存会话记录。可和 MCP 并用 |
| 本机活动 | `--activity`，没有选择其他功能时默认启用 | 默认同时启动声明。`--no-announce` 只保留采集。`--workspace coding` 选择记录标签，`--project api` 选择项目别名。默认不留正文 |
| 活动补充 | `--herdr` 或 `--context` | 分别开启终端线索、有限文本摘录。摘录在本机以明文保存，仅用于获准的项目 |
| 标准 MCP | `--mcp` | 五个只读工具，按当前身份访问已绑定资源。单独选此项不会开启 Hook |
| 限定工具或材料 | `--tools`、`--materials` | 分别扩展 MCP。工具仍需在本机单独批准 |
| 管理者查询 | `--scope project --history` | 向管理目录开放其清单标签对应的本机历史。确需单会话摘录再加 `--history-context`，模型可能读取原本在本机的私密数据 |

单独的 `tb harness install --all` 为 PATH 上检测到的宿主启用全局活动与启动声明，默认活动标签为 `coding`。已有受管角色保留各自选项。更改某一角色时指定单个宿主和该角色需要的完整选项，未选角色保持不变。同一宿主同一角色不能同时在 TB 管理的全局和项目范围重复安装。启动声明与历史记录共用一个角色，MCP 是另一个角色。

同一标签下不同项目的活动会被合并查看。Master 在自己的管理目录用 `tb workspace init manager --name coding` 创建模板，再在管理目录按需安装 `--history`。日常查询和隐私约束见[编码活动记录](hook-history.md)。全局采集标签不会被某个仓库自行改写。

### 预览、修复与撤销

更改前检查显示的程序、角色、设置文件和调用参数。交互终端需确认，`--dry-run`、`--json` 和非交互调用默认只预览。脚本使用者先检查 JSON 中的 `blocked`、`items`、`approval`，再用相同参数去掉 `--dry-run` 并加 `--approve <确认指纹>`。绑定的是这份配置变化，先后两次文件不一致时重新预览。无变化时没有确认指纹。

```sh
tb harness doctor --scope project
tb harness repair codex --scope project
tb harness uninstall claude --scope project --activity
tb harness uninstall codex --scope project
```

- `ls` 检查命令和由 TB 管理的配置。`unmanaged` 表示没有当前范围的安装记录，手工配置可能仍在。`doctor` 对失效的受管设置返回非零状态，展示该来源和别名在保留范围内的观测数量，无法证明某个进程当前在线。
- `repair` 补回缺失条目。已有同名配置、手动改过受管内容、链接或无法验证的文件会阻止变更。先审阅原文件。工具不会为了恢复而覆盖人工修改。
- 卸载不删除活动记录。清除历史另用 `tb activity clear <标签> --yes`。每份设置分别原子替换，批量写失败时尝试恢复仍与本次输出一致的文件。进程强制退出无法保证跨文件原子性，可用 `doctor` 和原生工具复查。
- 受管记录在用户私有配置目录 `tool-bridge/harness`，含选项、路径、摘要及用于撤销新增文本的区间，不备份用户的配置内容。迁移机器或更换配置目录前先卸载。

### 各宿主的接入位置

| 宿主 | 全局默认位置 | 项目位置 | 一次启动 |
| --- | --- | --- | --- |
| [Codex](https://developers.openai.com/codex/hooks/) | `~/.codex/hooks.json`、[`config.toml`](https://developers.openai.com/codex/mcp/) | `.codex/hooks.json`、`.codex/config.toml` | Hook 和 MCP，保留宿主信任审核 |
| [Claude Code](https://code.claude.com/docs/en/hooks) | `~/.claude/settings.json`、[`~/.claude.json`](https://code.claude.com/docs/en/mcp) | `.claude/settings.local.json`、`.mcp.json` | Hook 和 MCP |
| [Pi](https://docs.pi.dev/latest/extensions) | `~/.pi/agent/extensions/tb-activity.js`、[`mcp.json`](https://docs.pi.dev/latest/mcp) | `.pi/extensions/tb-activity.js`、`.pi/mcp.json` | 只支持扩展，MCP 需持久配置 |
| [Antigravity CLI](https://antigravity.google/docs/hooks/) | `~/.gemini/config/hooks.json`、[`mcp_config.json`](https://antigravity.google/docs/mcp/) | `.agents/hooks.json`、`.agents/mcp_config.json` | 目前使用项目或全局配置 |

### 第三方宿主

`tb harness export --activity --mcp --project editor` 输出 v1 JSON。宿主直接用 `command` 和 `args` 启动程序，不拼 shell。采集器每次接收一个 stdin JSON，使用稳定的 `session`，`state` 可取 `running`、`waiting`、`idle` 或 `ended`。只要启动提示可单独导出 `--announce-only`，向声明进程传 `hook_event_name: SessionStart`、`session_id` 和可信工作目录 `cwd`，把返回的 `message` 作为项目上下文传给宿主。MCP 字段采用标准 `mcpServers`。第三方负责事件映射、安装和卸载，TB 不执行下载的适配器代码。

## 先验证一条真实路径

开发者在两个项目里分别用 Codex、Claude Code、Pi 和 Antigravity CLI。用户选择一次性启动、当前项目或个人全局配置。先预览哪些程序会执行、哪些文件有变化和活动发往哪个本机标签。确认后重启宿主，已有设置继续生效。Master 在自己的目录按标签巡检。用户可以查配置是否完整，移除某个接入后不影响原配置和历史证据。

本轮以 `e49c4f2` 为起点，保留 `tb activity hooks`、`record`、`workspace mcp` 和已有 Pi 提醒与设备评审入口。策略、调度和任务判断留给宿主。

## 模块和验收分工

| 模块 | 输入与输出 | 责任与验证 |
| --- | --- | --- |
| 接入管理 | `tb harness ls / doctor / install / repair / uninstall / run` → 选择作用范围、宿主、功能和当前可执行文件 → 预览或执行 | 协调者。发现程序只读 PATH，不执行找到的程序。区分程序存在、已安装、漂移和运行时观测，不从配置推断在线状态 |
| 宿主描述 | 明确的目录与功能 → 配置目标、拥有的最小片段和临时启动参数 | 协调者。各宿主只决定自身格式，不决定写入。采集、工作空间读取、已批准工具、材料与详细历史分别选择。第三方可沿用标准输入与 stdio 契约 |
| 配置编辑 | 当前配置文本和预期片段 → 新文本或明确冲突 | 配置 worker。JSON 使用保留已有内容的局部编辑，TOML 只管理独立小节。覆盖已有设置、重复安装、用户追加和冲突。拒绝认领用户已有的同名配置 |
| 本地变更 | 预览指纹、本机安装记录和当前文件 → 二次检查、受锁原子替换、失败恢复 | 协调者。预览不写，不输出原配置或密钥。确认与路径、原内容及新增能力绑定。卸载只处理核验过的 TB 内容。用户改动 TB 片段时停止。不得改用户实际登录或启动付费模型 |
| Pi 事件 | 原生扩展生命周期 → `activity record --history --source pi` | Pi worker。将临时演练升级为随 CLI 分发的适配器。复核对话框等待、中断、重试、切会话和关闭。真实宿主在隔离环境验收 |
| 原生命令 Hook | Codex、Claude Code 与 agy 的事件 → 规范会话状态和历史 | Hook worker。共享已有生成器，验证原生格式、默认不保存正文、不泄漏参数和工具结果 |
| 交付 | 临时配置目录与真实 CLI → 自动测试、打包、重装、恢复、知识库和 PR | 协调者和独立复核者。验证三种接入范围，清除仅限本次演练创建的目录。只更新现有 PR，不合并、不发版 |

## 安全与边界

- 安装确认仅限选中的范围。配置中只写本机可信程序、明确的标签与选项。宿主自身的项目信任及 Hook 审核仍生效。项目配置可能被 Git 跟踪，使用前确认范围。
- 本机活动是用户私有数据。启用详细记录、向 Master 提供已保存摘录和调用工具分别需要选择。跨机集中、读取已有对话和替其他用户配置不在这次安装中发生。
- 临时启动优先使用原生参数。没有安全的单次注入方式时明确说明，不写入全局配置来模拟临时接入。
