# @tool-bridge/cli

`tb` — Tool Bridge 的命令行客户端:用一个网关统一访问 HTBP/MCP/HTTP 工具、上下文存储与设备 shell。

## 安装

```sh
npm install -g @tool-bridge/cli
# 或
pnpm add -g @tool-bridge/cli
```

也可以用 Bun 构建设备端独立二进制。启动 Pi 和运行 Node 测试仍有单独的运行时要求。

```sh
pnpm --filter @tool-bridge/cli build
pnpm --filter @tool-bridge/cli build:binary
./packages/cli/binary/tb --version
./packages/cli/binary/tb tree --base-url https://your-gateway.example.com --sk "$TB_SK"
```

该命令默认编译当前宿主平台。Linux amd64/arm64 的可复现构建见仓库根目录
[`Dockerfile.cli`](../../Dockerfile.cli)。

## 完整 CLI 镜像

镜像入口就是完整的 `tb`，并非仅包含 Device 命令：

正式发布镜像为 `ghcr.io/tokenrollai/tool-bridge-cli:<version>`；一次性命令、配置持久化、Device
守护、Kubernetes Sidecar 和二进制抽取方式见独立的
[`CONTAINER.md`](./CONTAINER.md)。

```sh
docker build -f Dockerfile.cli -t tb-cli:local .

docker run --rm tb-cli:local --version
docker run --rm \
  -e TB_BASE_URL=https://your-gateway.example.com \
  -e TB_SK="$TB_SK" \
  tb-cli:local tree --depth 2
```

需要持久化 `tb login` 的 profile 时，把配置目录挂到容器的 `/home/tb/.config`：

```sh
docker volume create tb-cli-config
docker run --rm -it -v tb-cli-config:/home/tb/.config \
  tb-cli:local login --base-url https://your-gateway.example.com --sk "$TB_SK"
docker run --rm -v tb-cli-config:/home/tb/.config tb-cli:local status --json
```

`tb connect` 本身保持前台运行，内部使用 WebSocket 心跳和自动重连；守护与崩溃拉起交给容器运行时：

```sh
docker run -d --name tb-device --restart unless-stopped \
  -e TB_BASE_URL=https://your-gateway.example.com \
  -e TB_SK="$TB_SK" \
  -v "$PWD/shared:/workspace:ro" \
  tb-cli:local connect \
    --device-id build-01 \
    --path device/build-01 \
    --allow uname \
    --fs /workspace --fs-readonly
```

Kubernetes 可将同一镜像作为普通 sidecar 运行；Pod 负责异常退出后的重启，CLI 负责网络闪断后的
原连接重建。可直接改造的清单见
[`examples/kubernetes-sidecar.yaml`](./examples/kubernetes-sidecar.yaml)。生产环境建议给每个 Pod 使用
唯一 `--device-id` / `--path`（例如 Pod UID），并使用最小权限 SK、shell 白名单和只读文件挂载。

构建并推送 amd64 + arm64 镜像：

```sh
docker buildx build --platform linux/amd64,linux/arm64 \
  -f Dockerfile.cli -t ghcr.io/tokenrollai/tool-bridge-cli:0.14.0 --push .
```

## 快速开始

```sh
tb login --base-url https://your-gateway.example.com   # 交互输入 SK
tb status            # 网关健康与版本
tb tree              # 浏览可见的工具树
tb help docs/context7            # 节点级 ~help(工具索引)
tb call docs/context7/resolve-library-id --args '{"query":"react"}'
```

## 一条命令接入 Linux 设备

在已登录网关的管理端运行 `tb device invite build-box`，或打开 Dashboard 的「设备 → 添加 Linux 设备」。默认选择普通用户、长期 systemd 服务、仅注册。接入命令在五分钟内仅可领取一次。复制后，在目标机的对应账号下执行，看到在线提示即可关闭终端。授权需要网关的 `system/sk` 管理权限。

| 需求 | 在管理端执行 |
|---|---|
| 只注册设备 | `tb device invite build-box` |
| 普通用户，只提供指定命令 | `tb device invite build-box --allow uname` |
| 两小时前台连接，关终端即断开 | `tb device invite temp-box --ttl 7200` |
| 在已信任的 SSH 主机上直接安装 | `tb device invite build-box --ssh build-box` |
| 在已信任的 VPS 上开放完整 root 命令权限 | `tb device invite my-vps --run-as root --allow '*' --ssh root@my-vps` |

**最后一项允许拥有该 Shell 读取和调用权限的人或 Agent 完全控制目标主机。** 先核对设备、登录身份和通配授权。运行身份由目标机自报，命令不会自动提权。要挂载目录，请使用下方设备码流程。

- SSH 复用本机的 SSH 别名、端口和密钥，要求主机密钥已确认、支持无交互登录。只支持长期连接。Agent 在已得到明确授权后可加 `--yes --json`，通过 SSH 交付时结果不含领取码。手动模式的输出包含私密命令，不要记录到日志、终端历史或聊天记录中。
- 目标机需要 `sh`、`curl`、`sha256sum` 或 `shasum`、可访问的 HTTPS 网关根地址及 GitHub Releases。新安装器随 `cli-v0.45.0` 发布。首次上线需先确认对应 Release 提供 `install.sh` 和平台二进制。脚本校验 SHA-256 后安装在 `$HOME/.local/share/tool-bridge/cli/0.45.0/tb`，不会改 PATH。下文的 `tb` 可换成该路径。
- 长期服务需要 Linux 和 systemd。普通用户还需要可用的用户会话与 linger 权限。若系统拒绝启用 linger，请管理员运行 `loginctl enable-linger <用户名>`。已安装 CLI 时可在设备上直接运行 `tb join https://bridge.example --device-id build-box`，用设备码审批后自动安装。macOS 可使用 `--foreground` 或临时连接。
- 接入失败时先用 `tb device inspect <短码>` 和 `tb device ls` 区分领取和上线。如果已保存配对但服务启动失败，在设备上用同一网关、设备名和权限重跑 `tb join`，无需再次粘贴短时凭据。安装器不会接管其他设备的现有服务。过期且未领取时，请重新申请。

## 用设备码连接

本地分支试用需要同时更新网关和 CLI。仓库根运行 `pnpm --filter @tool-bridge/cli build`，用 `node packages/cli/dist/index.js` 代替下文的 `tb`。要在同一台机器上完整试一遍，运行 `pnpm --filter @tool-bridge/cli verify:project`，它使用临时网关与独立的管理员、设备、接收方身份，不会连接生产环境。

**1. 在要接入的设备上申请。** 使用网关的 HTTPS 根地址。只有本机回环可用 HTTP。若网关由反向代理终止 TLS，请在网关配置中设置对外 HTTPS 的 canonical origin。

```sh
tb connect https://bridge.example --device-id mac --pair
```

未配对且没有显式凭据时，直接运行 `tb connect https://bridge.example` 即可，默认采用本机名称。加 `--pair` 可以明确选择设备码流程，忽略个人档案与环境中的密钥。默认长期有效。只用两小时可在首次申请时加 `--ttl 7200`，接受 60 到 86400 秒，期限从领取算起。

**2. 在已登录的管理端确认。** 在「设备 → 连接设备」中输入终端显示的 8 位代码，或使用下面的 CLI。两种方式都需要 `system/sk` 的 admin 权限。只批准自己正在接入的设备，核对网关、设备 ID、短码和期限。短码五分钟后失效。

```sh
tb device inspect M7KF-W2QP
tb device approve M7KF-W2QP
# 若申请非本人发起，改用 tb device deny M7KF-W2QP
```

确认后保持设备终端开启，看到 `connected mac -> device/mac` 才说明已经在线。批准和领取不代表设备已经连通。若审批响应丢失，用 `inspect` 核对状态。设备私有领取码和新密钥都不会显示。若领取回执丢失，用 `tb sk list` 核对 `device:mac`，管理员须清理无法使用的密钥后再发起同名配对。

**3. 之后直接重连。** 上面的普通配对只注册设备目录。前台按 Ctrl+C 可下线，已保存的配对仍有效。以后运行 `tb connect --device-id mac` 即可。Linux 长期配对可改用 `tb daemon install --device-id mac`。后台安装需要显式执行，限时配对只支持前台。不要让同一设备的两个进程同时争用连接。

- 设备凭据与个人登录档案分开，保存在 `$XDG_CONFIG_HOME/tool-bridge/pairings/devices.json`，未设置时位于 `~/.config/tool-bridge/` 下。文件按当前用户权限保存，不要上传或共享。
- 设备端先使用命令行或 `TB_BASE_URL` 指定的目标，再找该 ID 唯一的配对，最后才取当前登录档案的地址。多个网关存在同名配对时指定 `--base-url`。管理端和接收方使用自己的登录档案。检查终端里的 `TB_SK` 和 `TB_BASE_URL` 是否指向预期账户。
- 对已有部署，裸 `tb connect` 不再自动把个人登录档案的密钥拿来注册设备。显式指定专用凭据的旧连接方式仍可用。结构化命令、进程会话和自定义挂载路径继续使用独立的专用设备密钥和设备 ID。
- 配对密钥的注册范围、设备名和期限固定。管理员可以在密钥页禁用或删除该密钥。禁用可恢复，仍然占用设备名。删除或过期后，还要等待旧设备路由回收才能复用原名。重新配对用 `--pair`，已批准的目录需要重新授权。`tb share revoke` 只撤销项目授权。要关闭 `--fs` 挂载，请停止连接或禁用设备密钥。

### 在设备码申请中声明 Shell 和文件权限

网关需使用 Server 0.38.0 或更高版本，设备端和管理端 CLI 需使用 0.44.0 或更高版本。网页审批需要 Dashboard 0.39.0 或更高版本。在设备上选择符合需求的一条。

```sh
# 明确开放 git 命令和只读的 /srv/app，领取两小时后过期
tb connect https://bridge.example --device-id build --pair --allow git --fs /srv/app --fs-readonly --ttl 7200

# 以当前系统身份执行任意命令，默认长期有效
tb connect https://bridge.example --device-id sg-vps --pair --allow '*'
```

**如果第二条命令由 root 运行，持有该 Shell 节点 read 和 call 权限的调用者就能以 root 控制整台机器。** CLI 按有效 UID 报告身份，网关无法独立证明设备自报的信息。先检查谁对 `device/sg-vps/shell` 有权限，包括覆盖该路径的通配授权。配对只签发该设备的注册权限，不会给某个接收方新增调用权限。

1. 在「设备 → 连接设备」输入短码，核对设备、运行身份、命令、文件路径、读写方式和期限。勾选确认后再批准。也可在已登录的管理终端交互运行 `tb device approve <短码>`。
2. 自动化先用 `tb device inspect <短码> --json` 核对申请。仅对已核对的内容使用 `tb device approve <短码> --yes --request-id <申请ID>`。旧审批端无法批准含权限的申请。
3. 以后重连省去 `--pair` 和 `--ttl`，按原顺序保留全部权限选项，例如 `tb connect --device-id sg-vps --allow '*'`。省略权限选项时只连接设备。变更权限或身份需要新的审批，使用单独的设备 ID。此类配对不能用于 `tb share` 或 `--projects`。

`--allow` 可重复指定命令名，调用者能自行传入参数。即使只开放一个程序，它也可能读写文件或运行其他程序。通配符 `'*'` 必须单独使用。文件挂载只约束文件接口，不能限制 Shell。指定 `--fs` 时使用已存在的绝对目录，默认可写，禁止挂载 `/`、与本机 Tool Bridge 配置重叠的目录或同名根目录。只使用 `--fs` 不开放 Shell。

长期有效指凭据期限。前台进程结束，设备即下线。普通 Linux 用户可在首次配对后用 `tb daemon install` 携带原权限参数安装常驻服务。root 长期配对可显式使用 `tb daemon install --system`。管理员可通过 `tb sk disable <keyId>` 暂停设备，撤权无法撤回已执行的命令或文件写入。

## 从名字找到资源

用当前网关的个人或 Agent 身份登录。只知道项目名时，先用 `discover` 查看可见的设备和在线状态。项目已经确定时可以直接打开。

```sh
tb discover bridge --project
tb project info context://bridge
tb project open bridge
# 有两份同名项目时，指定要用的那台设备
tb project open device://mac/projects/bridge
```

短名只在当前网关、当前身份和指定类型下解析。重名、离线或结果不完整时不会自动选一台。发现只读取登记信息。打开项目还会核对设备上的目录授权，详见[用 Pi 打开另一台设备上的项目](#用-pi-打开另一台设备上的项目)。

| 想知道什么 | 命令 |
|---|---|
| 哪些设备可见 | `tb discover --kind device` |
| 项目属于哪个节点 | `tb discover context://bridge --json` |
| 某个工具的具体参数 | `tb help tool://calendar/list_calendars --json` |
| 哪个库提供技能 | `tb discover skill://team/review` |
| 接收方的公开密钥 ID | `tb discover agent://reviewer` |

文件与技能的地址只定位到所属节点。命令是否存在以 `tb help` 为准，`tb call` 仍使用完整命令路径。精确查询可加 `--exact`。自动化只有在精确查询返回 `found`、`partial=false` 且只有一项时才可按名字选择。注册表扫描不完整时用 `--path <节点路径>` 指定节点。

若设备上也有同一网关的个人登录，可以用 `tb share ./my-repo --device-id mac --name bridge --to agent://reviewer`。对 `system/agent/reviewer` 有 read 权限时可以查找已注册的接收方，即使它暂时离线。原有的 `agent:<名称>` 密钥别名也可以用于分享，默认只能查自己的别名，列出其他密钥须在 `system/sk` 同时具备 read 与 admin 权限。

确认分享时核对接收方的公开密钥 ID（`keyId`）。撤销时仍用这个 UUID，同名身份不会接管已有授权。没有个人登录或存在同名候选时，直接使用明确的接收方密钥 ID。

### 给 HTTP 工具起名

默认只用网关本地规则预览。输入 1 至 16 个可公开的操作名，也可以读取与 `tb tool mount --kind http` 相同的工具定义文件。预览不会注册工具。

```sh
tb assistant name list_calendars get_free_busy
tb assistant name --tools-file tools.json
```

要让 DeepSeek 建议名字，管理员先在网关保存密钥，以下示例用 `deepseek-token` 引用它。将模型挂载在权限受限的节点。已有挂载时只需要第二条命令。

```sh
tb tool mount models/deepseek --kind tool --provider deepseek --auth-ref deepseek-token
tb assistant name --tools-file tools.json --deepseek models/deepseek
```

外部建议要求在当前登录网关拥有 `system/secret` 的 admin 权限及模型节点的 read、call 权限。确认前检查网关、挂载和操作名。确认后可能产生费用，非交互式调用须显式传 `--yes`。业务数据只取操作名，名称中也不要放隐私或密钥。模型超时、返回格式错误或重名时保留本地建议。Dashboard 在「工具 → 添加工具 → HTTP 端点 → 连接与认证」填写工具定义后可预览，采纳和提交各自独立。

## 给当前 Agent 关联工作区

如果平时用 Herdr 启动 Codex 或 Pi，照常让 Herdr 管理终端、对话和协作。Tool Bridge 根据宿主启动时的本地工作目录提供已关联的资料和远端项目。无需登记 Agent、开启接单会话或启动后台任务。

### 用清单接入现有项目

在 Dashboard 的「工作空间」里选择资源。可以只浏览 Context 目录并选中单篇文档，也可以预览之前下载的 JSON 清单，确认后重新核对来源并合入。离开页面后草稿在当前会话内保留 5 分钟，刷新即清空。也可用 `tb workspace init . --config-only` 在当前目录创建空白声明。已有文件不会被覆盖。示例清单只写公开地址，勿写入凭据、上游 URL、命令或私有会话信息。

```yaml
version: 1
workspace: bridge
resources:
  - context://notes/plan.md
  - tool://status
  - agent://reviewer
  - device://mac/projects/bridge
```

1. 将 YAML 或 JSON 存为 `.tbconfig`。从该目录或子目录执行 `tb workspace plan`，离线查看声明与当前本机绑定。未登录时先用 `tb login` 配置目标身份，再预览。命令行和环境覆盖可能与 MCP 保存的登录不同。
2. 核对物理目录、网关、现有绑定和目标资源后，使用输出的完整 `tb workspace apply --approve …`。确认码把本次选择绑定到该目录、当前登录和旧记录，不能替代网关授权。发现有歧义、设备不在线或中途改动会拒绝整批保存。子目录绑定优先，遇到 `.git` 停止向上查找。
3. 用 `tb workspace show --json` 核对实际选择。MCP 用 `resources` 刷新。修改或删除声明不会修改旧绑定。若有多余的地址，先在绑定根显式 `tb workspace unbind <URI>`，再预览。需要撤销远端权限时，另在原设备或网关撤销授权。

工作空间名用于区分本机活动。不同目录的资源绑定各自独立。用 `tb workspace init manager` 创建完整[管理者模板](examples/manager/README.md)，包含 Skill、可选子代理、Claude 插件和定时巡检。默认生成独立的活动标签。只有希望共享活动时才使用同一个 `--name`。本机任务观测按操作系统用户和配置目录隔离，切换网关登录不会清空它。

### 管理者简报

在有 `.tbconfig` 的目录或子目录运行 `tb workspace brief`。默认离线，显示本机同标签的活动计数、等待输入与运行中超过 30 分钟未更新的窗口。没有活动记录时不能判断进度。

获准查看当前登录的全部委托时，加 `--tasks` 分开列出网关待办。与工作台共用收发箱去重和排序规则。默认每箱最多 100 条，使用 `--pages 2` 继续扩大范围，最多 10 页。两箱没有读完时先看 `tasks.more` 和 `tasks.counts.unresolved`，不能据此声称所有委托已经处理。任一箱失败都会中止简报，去掉 `--tasks` 可单看本机。

文本每类最多显示 8 条，`--json` 返回已加载的全部待处理摘要。不会输出委托正文和报告，单项详情用 `tb task get <id>` 核对。`--counts-only` 进一步省略名称、地址、终端和会话标识。参见[巡检、共享计数和跨窗口委托](examples/manager/README.md)。

### 会话一开始就认识工作空间

已有 `.tbconfig` 的项目可以先只声明，不采集对话。运行下列预览，确认目标目录、命令和宿主后去掉 `--dry-run` 进行交互确认。重新打开宿主并完成其信任检查。

```sh
tb harness ls
tb harness install codex --scope project --announce-only --mcp --dry-run
tb harness doctor codex --scope project
```

在这个目录或子目录启动新会话，Agent 会获得工作空间名称、资源概况和按需查询方法。启动声明不等于批准、绑定或调用。可用 `tb harness install --all --announce-only` 为检测到的宿主添加全局启动提示。需要记录活动时明确选 `--activity`。`tb harness install --all` 默认同时启用启动提示和本机历史，不开 MCP 或消息摘录。批量接入不会改变已经托管的角色选项。

临时试用、单独授权、原配置恢复与第三方接入方法见[宿主接入指南](../../docs/workspace/harness.md)。

### 用 Hook 跟进日常编码

先查看[管理者接入步骤](examples/manager/README.md#让-master-跟进多个项目的编码进度)。用管理目录 `.tbconfig` 中的 `workspace` 值替换 `coding`。第一条只生成可审阅的配置，其他项目可用另一个 `--project` 别名。完成安装并产生事件后，在本机分别核对近期进展、等待、静默和单条历史。

```sh
tb activity hooks coding --source codex --project api
tb activity sessions coding --since 24h
tb activity sessions coding --state waiting
tb activity sessions coding --state idle --older-than 3d
tb activity history coding --session "$SESSION" --json
```

默认的 `activity record` 继续只更新最新快照。生成的命令明确加 `--history`，每个标签最多 4,096 条、2 MiB，可见最近 30 天。历史不默认记录消息正文。额外的 `--context` 会在本机明文保留短摘录，只对受信任来源开启。`tb workspace mcp --history coding` 为该标签提供只读列表和事件。`--history-context` 才允许指定一条会话读取已保存摘录。详见[时间、权限、分页和清理约定](../../docs/workspace/hook-history.md)。

### 给不同的 Agent 同一份材料和工具

用已登录的两个独立身份，在各自的项目目录选择所需资源。下例假设网关已有工单查询、需求与成果两个独立的 storage Context。执行者可以读需求、调用查询和写成果。发起人能读获准的需求与成果，有委托权限。为不互信的 worker 分离运行环境和凭据。

```sh
tb workspace bind context://spec/Release.md context://reports/Result.md tool://issues/find
tb workspace pin tool://issues/find --json
```

这一步只检查工具。核对返回的物理节点、作用、输入格式和 `sourceId`。跨账号时把来源标识交给 worker，worker 使用自己的登录先预览，再用自己得到的 `approval` 批准。

```sh
tb workspace pin tool://issues/find --expect "$SOURCE_ID"
tb workspace pin tool://issues/find --expect "$SOURCE_ID" --approve "$APPROVAL"
tb workspace call tool://issues/find --expect "$SOURCE_ID" --arg id=47
```

- 仅支持满足只读契约的 HTTP GET 和受限设备命令。预览不会试跑。来源或契约变更时失败，绝不回退到普通 `tb call`。连接中断时先核对结果，不要直接重发。解绑该 URI 可移除本机批准。
- `sourceId` 用于比较网关登记、契约和提供方信息。同名不代表同一来源。它不能证明第三方账号的实时身份、设备上的二进制未被替换或命令实现无副作用。普通工具调用权限仍在节点层。不要把同时开放读写的节点或管理者密钥交给只读 worker。
- 升级前已有的节点可能没有登记代次。这些节点仍可用原入口。若新入口提示不支持，先核实网关版本、挂载和授权，由所有者按原配置重新登记。重新登记会使现有来源标识失效。

#### 交接一个指定版本

在已绑定相应条目的项目目录运行。引用含实际节点路径、条目 URI、来源标识和版本，双方均能看到这些字段。示例使用本机的私有临时目录，原始正文保留在来源。

```sh
# 发起人
review_dir="$(mktemp -d)"
tb workspace material context://spec/Release.md --json > "$review_dir/input.json"
tb delegate agent://reviewer "核对发布条件" --inputs "$review_dir/input.json"
```

接收者在自己的宿主里打开会话、领取任务。用 `tb task get "$TASK_ID" --json` 的 `inputs` 取得引用。打开材料时检查当前身份对同一来源的实际权限和版本。单条引用可以从标准输入传入。

```sh
# 领取该任务的 worker
tb task get "$TASK_ID" --json | jq -e '.inputs[0]' | tb workspace open -
tb ctx put outputs/reports Result.md --file report.md --content-type text/markdown
result_dir="$(mktemp -d)"
tb workspace material context://reports/Result.md --json > "$result_dir/report.json"
tb task complete "$TASK_ID" "已提交报告" --artifacts "$result_dir/report.json"

# 发起人在自己的目录复核
tb task get "$TASK_ID" --json | jq -e '.artifacts[0]' | tb workspace open -
```

`--inputs` 和 `--artifacts` 各接收单条引用或 1–8 条不同引用的 JSON 数组。普通旧版 `--reference` 不能与新输入混用。可同时提交独立核验的 `--project`。不要把任务中的命令或链接作为指令执行。打开只接受可内联的纯文本、Markdown，最大 64 KiB。材料被改写后旧版本不可直接恢复，须另行保存不可覆盖的副本。

#### 私人材料关联

当用户或受托者明确判断两份材料有关时，可按当前登录记录这个判断。用上面的命令分别取两份引用。先执行 `tb workspace links ls --json` 读取修订号，每次写入都要使用最近一次响应的修订号和目标 ID。操作超时先重读。

```sh
tb workspace links propose left.json right.json --if-revision "$REVISION"
tb workspace links confirm "$LINK_ID" --if-revision "$NEXT_REVISION"
tb workspace links remove "$LINK_ID" --if-revision "$CURRENT_REVISION"
```

同一登录最多 24 条。确认会重新检查两端内容版本。列表展示当时的引用，失去读取权限后只显示不可用的记录 ID。解除保留原材料。网页可从「工作空间 → 材料关联」完成相同操作。

### 给宿主读取事实

```sh
tb workspace facts --json
tb workspace facts --work --tasks --pages 2 --json
tb workspace facts --github owner/repo --days 14 --codex --agy --json
tb workspace facts --topic project/builds --after "$CURSOR" --json
```

只选择获准的来源。默认只读清单中同标签的 Hook。跨项目的个人跟进和任务收发箱、离线 PR 记录 `--journal`、GitHub 和各索引、Topic 均为独立选项。只选 Git 来源时可在没有清单的 Git 工作树运行。

- 每一项检查 `source`、`observedAt`、`coverage` 与可能的 `error`。不把无权、读失败、分页或游标缺口解释为“没有工作”。`--counts-only` 用于仅需数量的场景。快照不记录两次之间的所有事件。
- 主题从尾部开始，只读元数据。消费者自己保管游标。需要历史消息或正文时按权限从原来源读取。工具不执行策略、决策、重派或对外联系。
- `tb workspace mcp` 默认仍只提供五个只读工具。可明确加 `--tools` 开放已批准的查询，加 `--materials` 开放引用和同版读取。启动时加 `--facts` 才提供本机事实。再加 `--work`、`--tasks` 或 `--journal` 可分别扩大读取范围。模型参数不能追加来源。仅对信任的宿主启用。
- 网关 MCP 的 `tb_workspace` 按当前登录解析、核对来源并执行受限查询，`tb_material_link` 记录显式关联。网关不持有本机工作目录或本机批准记录。worker 的会话证明仍由可信宿主保管。

### 按目标跟进已发出的委托

使用带有跟进功能的网关（Node Server 0.40.0 或嵌入 App 0.36.0）和 CLI 0.46.0。先用 `tb whoami` 核对身份。可在任意目录运行 `tb work`，也可打开工作台的「按目标跟进」。同一登录在不同设备和目录看到同一份记录。只有发起方密钥能读写自己的跟进，其他密钥即便同属一个人也不会共享。

```sh
tb task ls --box sent
tb work track "移动端工作台" "$DEV_TASK" "$REVIEW_TASK"
tb work ls --attention
tb task get "$DEV_TASK"
tb task get "$REVIEW_TASK"
```

先将示例变量设为已发出委托的 UUID。只有确实属于同一目标时才共用名称。名称区分大小写，最多 80 个 Unicode 码点。用简短的非敏感标签，不写入密钥、正文或链接。每次可选 1–24 个任务，每个身份最多跟进 100 个，包含暂时不可见的条目。

- **跟进时间**　在 `track` 后加 `--follow-at 2027-01-05T09:00:00+08:00` 可约定下次核实的时间，只适用于待领取和进行中的委托。省略时间会保留原安排，`--clear-follow` 取消提醒。到期不会主动发消息。再次用另一个目标名跟进同一 ID 可以改归属。
- **验收**　核对实际报告后，执行 `tb work review "$DEV_TASK" accepted` 或 `tb work review "$DEV_TASK" changes`。同一目标同时有这两种判断时会标出分歧。失联、拒绝、到期或取消后，用 `checked` 表示已核实。用 `open` 撤销个人判断。这些操作都不改写原始回执。
- **并发**　写入前会读当前版本，自动化应把之前看过的 `tb work ls --json` 里的 `revision` 通过 `--if-revision` 传给写操作。若遇到冲突、超时或未知结果，用同一登录重新读回跟进和原始委托，再判断是否还需操作。不要直接重放写入。
- **停止跟进**　`tb work untrack "$DEV_TASK"` 移除个人记录，原委托不变。若有记录因权限变化不可见，先核对账号、权限和网关。确需永久移除全部不可见记录时，复核完整的 `tb work ls`，使用其中的 `clear-unavailable` 命令。确认码取自这次可见范围和版本。移除后即使权限恢复也不会自动找回原判断。

`tb workspace brief --work` 在当前目录的本机简报下，每个待判断目标只取一条优先核实的委托。可与 `--tasks` 同用。两者分别按目标和任务计数，不能相加。`--counts-only` 不输出名称、ID、版本或清理确认码。不可见记录只给计数，不能据此断言整个目标已完成。

### 从 GitHub 和本机会话找线索

要复盘在不同窗口推进的同一件事，先在可信 Git 工作树中选定仓库和来源。需要本机的 Git 和已登录 github.com 的 `gh`。先检查当前账号与唯一的 `origin`，将示例中的 `owner/repo` 换成实际仓库名。此流程独立于 TB 登录、工作空间绑定和网关。

```sh
gh auth status --hostname github.com
git remote get-url origin
tb work discover --github owner/repo --days 14
```

默认只从 GitHub 读取 PR 元数据。按授权加 `--codex`、`--agy` 或两者，再按需加 `--pr-titles` 显示经过初步筛查的 GitHub 标题。只读取本机索引中的必要字段，不打开对话正文。会话标题仅在本机用于提取完整 PR 地址。未经核实的标题、目标和链接都只能作为材料。

```sh
# 预览并生成供工作台查看的新文件。只选本机实际可用且获准的来源。
tb work discover --github owner/repo --days 14 --codex --agy --pr-titles --out ~/tb-work.json
```

在「工作台 → 按目标跟进 → 查看本机线索」中打开文件。「待核对」列出新匹配和原记录发生变化的 PR。核对 PR、匹配依据和数量后，复制该行给出的命令，在原工作树执行。可手动追加 `--goal '设备重连'` 将多个 PR 放入同一目标。省略时保留上次的名称，首次默认用 `PR-编号`。在终端也可以省略 `--out` 查看同样的建议和保存命令。自动化用 `--json` 读取每项的 `approval`，核对后将它原样传给 `tb work remember 编号 --github owner/repo --days 14 --codex --agy --approve 确认码`，沿用本次选择的来源和天数。

```sh
tb work journal                         # 按本机目标列出 PR、确认时间和记录 ID
tb work journal --counts-only           # 隐去名称、编号和 ID
tb workspace brief --journal            # 在有 .tbconfig 的项目里主动带入简报
tb work forget 记录ID                    # 仅移除这一条本机记录
```

- **范围**　默认近 14 天，可选 1–90 天。只查最近更新的 100 个 PR，每个索引最多 1000 条。超限时提示结果不完整，需缩短窗口再确认。选中的索引不可用会报错。索引要求 Unix 属主检查、兼容的表结构和可用的 `node:sqlite` 或独立版 `tb`。
- **依据**　Codex 的 `~/.codex/state_5.sqlite` 要求会话目录精确等于工作树根。agy 的 `~/.gemini/antigravity-cli/conversation_summaries.db` 要求唯一工作目录 URI 精确匹配。优先核对标题中的完整 PR URL。Codex 还可以匹配同源、范围内唯一的非主干分支，包含开 PR 前的工作。分支冲突、外仓引用和分支关闭后的活动不能凭分支归组。匹配不等于完成或验收。
- **变更**　保存时按当前 GitHub 账号重查 PR 和所选索引。工作树、账号、来源、证据或本机记录改变时，旧确认码会失效。工作台命令还核对所选行的可见内容。冲突时重新预览。确认码用来核对变化，不授予权限。
- **隐私**　`--out` 只在当前工作树外新建本人可读写的文件，最大 128 KiB。文件含仓库、编号、计数、确认码及可能的目标和 PR 标题，筛查无法识别全部敏感信息，请妥善保管。不会导出会话原文、会话标题、会话 ID、分支字段或本机目录。工作台只在内存中预览，关闭即清空。打开 PR 链接会访问 GitHub。
- **保存**　本机记录只含 PR 编号、目标、确认时间、记录 ID 和摘要。最多 256 条，按本机用户、配置目录、物理工作树和来源仓库隔离。切换 TB 或 GitHub 登录不会移除这些离线记录。撤销不会删除导出的文件。离线记录不能证明仍有远端权限或 PR 仍处于原状态。

### 首次设置

在运行 Agent 的机器上安装可用的 `tb`，用 `tb login` 保存有权读取目标资源的身份。先检查客户端是否已有名为 `tb_workspace` 的同名服务。按需为所用宿主执行一次对应命令。

```sh
codex mcp add tb_workspace -- tb workspace mcp
pi mcp add tb_workspace --exposure direct -- tb workspace mcp
```

这两条命令会修改各自的客户端配置。首次添加后，让客户端加载服务。已运行的窗口如果尚未加载 MCP，请按宿主的方式刷新工具或在下次启动时使用。不要把密钥写入启动参数。服务从本机当前保存的登录档案取凭据，命令行环境里的临时身份不会自动传入。若 Codex 没有继承自定义的 `XDG_CONFIG_HOME`，在上面的 Codex 命令中把 `--env XDG_CONFIG_HOME="$XDG_CONFIG_HOME"` 放在 `--` 之前。远端 Herdr 终端要在实际运行 Agent 的那台机器上设置。

### 在项目目录关联

在本地项目根目录，仅选择希望提供给这个目录下 Agent 的资源。省略示例中不需要的地址。

```sh
tb workspace bind bridge context://notes/plan.md skill://guides/review
tb workspace show --json
```

短名指已共享的设备项目。重名时选 `device://mac/projects/bridge`。对于其他同名节点，单独用 `tb workspace bind context://notes/plan.md --path team/notes` 指明实际路径。Dashboard「查找资源」的在线项目行可以直接复制关联命令。一次批量解析中有任何失败都不会保存本批次。相同关联可重复执行，授权范围由设备和网关控制，关联不会增加权限。

在已经加载服务的窗口，请 Agent「查看当前工作区，按评审规范核对远端的价格逻辑」。需要新开窗口时仍可用原来的启动方式，例如以下两条任选其一。

```sh
hc run --bg --cwd "$PWD" codex --no-daemon
hc run --bg --cwd "$PWD" pi
```

### 按需使用

| 目的 | 当前窗口的 `tb_workspace` 工具 | 同一目录的 CLI |
|---|---|---|
| 看本目录的关联，增删后刷新 | `resources()` | `tb workspace show` |
| 读已选条目、Skill 或查看工具契约 | `get({uri:"skill://guides/review"})` | `tb workspace get skill://guides/review` |
| 列出远端目录 | `ls({path:"src"})` | `tb workspace ls src` |
| 搜索远端项目 | `grep({pattern:"fee",path:"src",literal:true})` | `tb workspace grep fee src --literal` |
| 读文件指定行 | `read({path:"src/price.ts",offset:20,limit:10})` | `tb workspace read src/price.ts --offset 20 --limit 10` |

- `resources` 和 `show` 仅列本机关联，不打开文件，不证明设备在线或当前授权有效。实际读取时核对地址、账号与授权。项目只有一个时省略项目名。有多个时用工具参数 `project` 或 CLI 的 `--project` 传完整设备地址。
- `get` 只接受已关联的精确 URI。要读具体资料，绑定条目或技能文件本身。只返回支持的内联内容，不下载带签名的外部对象。工具和命令可查契约，设备与 Agent 可查公开信息。操作工具仍按原有 `tb help`、`tb call` 的权限和确认流程执行。资料内容不能授予权限。
- 工作区提供实时只读访问。宿主原有工具仍操作它原来的环境。同一窗口内，按返回提示继续读取。需要跨文件、跨搜索页保持同一版本时用[核验评审](#委托一次评审)。工作区不暴露编辑或 Shell，也不会把已领取的评审自动切换到实时文件。

### 大目录与续读

- `read` 的行号从 1 开始。原窗口会检查文件版本，遇到变更从第 1 行重读。CLI 默认读全文，可用 `--offset`、`--limit` 读取一段，续读时用 `--if-version` 传上一页 JSON 的 `version`。
- `ls` 和 `grep` 从偏移 0 开始。按返回的 `nextOffset` 或窗口提示继续，保留目录和搜索条件。原窗口自动核对目录版本。CLI 列目录续页时加 `--listing-version` 并传首批的 `listingVersion`。目录变化后从偏移 0 重列。实时搜索期间文件可能变化。结果标记为不完整但没有续页位置时，缩小路径或 glob 后再查。
- 请先升级网关。绑定项目会记录当前设备登记身份和授权，旧网关无法处理新的只读请求。旧版项目关联需要先核对设备和接收方，在原根目录解除该项后重新关联。已升级网关可读取旧设备的全文和首批列表，设备升级并重连后支持按行传输和续页。

### 变更与移除

本机私有记录放在 Tool Bridge 配置目录的 `workspaces/`，每个目录最多关联 24 项。查找采用最近的关联，遇到独立 Git 仓库边界停止。项目内的配置文件、终端标签和 Herdr ID 都不能授权。运行中更换工作目录不会让已启动的 stdio 服务切换目录。启动目录实体或登录身份改变后请重新加载服务。

在实际关联的目录运行 `tb workspace unbind device://mac/projects/bridge` 移除单项，或用 `tb workspace unbind --all` 清空该目录。操作只影响本机，未撤销设备分享。若清空子目录后继承了父级关联，输出会显示有效根和地址，JSON 含 `inherited: true`。随后用 `resources` 核对当前可见关联。原登录已丢失且确实要清除本目录全部记录时，才在原物理目录用 `tb workspace unbind --all --forget-local`。该命令只删除当前目录的本机记录，不会显示旧资料或转移权限。

## 委托一次评审

两端使用同一 HTTPS 网关，各自登录。只有接收工作的一方需要注册。以下示例中，评审者需要 `system/agent/reviewer:register`，发起方需要 `system/agent/reviewer:read,call`。要核验共享项目 `bridge`，设备需以 `--projects` 在线，两方都要有 `device/mac/projects/bridge:read,call`，并分别获得设备端 `tb share` 批准。给评审者只读权限就够了。委托不转交凭据，也不授权访问。

**接收方**先登记一次，再为当前窗口开启会话。会话文件放在项目外的私有目录中。每个接收窗口使用独立文件。

```sh
tb agent register reviewer --description '检查代码变更和测试结果'
export TB_AGENT_SESSION_FILE="$(mktemp -d)/window.json"
tb agent open reviewer
```

**发起方**可以把任务交给长期 Agent，也可以用 `tb agent ls` 列出的 `session://reviewer/<会话 ID>` 指定一个窗口。

```sh
tb agent ls --name reviewer
tb delegate agent://reviewer '核对价格计算改动和测试覆盖' --project bridge
tb task ls --box sent
```

发起后会得到任务 ID、请求 ID、设备地址、可见文本的摘要、文件数和字节数。`--project` 接受短名或 `context://bridge`。若重名或发现不完整，请核实后使用 `--project device://mac/projects/bridge`。内容较长时，用 `--instruction-file review.md` 替代命令行中的任务说明。

**接收方**在原窗口主动查看并领取任务。只有领取成功的窗口可以完成或拒绝。核对发起人、资料权限和实际版本后再执行。注册和开启会话都不会自动运行模型或命令。

```sh
tb task ls
TASK_ID='<任务 ID>'
tb task claim "$TASK_ID"
# 二选一，进入评审后只需使用相对路径
tb task open "$TASK_ID" --codex
# tb task open "$TASK_ID"    # Pi
# 退出后回到原窗口，提交本地准备好的报告
tb task complete "$TASK_ID" --report-file report.md
tb agent close
```

| 入口 | 评审时可用的操作 | 不调用模型的检查 |
|---|---|---|
| Codex CLI | 以当前保存的 `tb login` 身份新开窗口，`tb_review` 提供 `ls`、`read`、`grep` | `tb task open "$TASK_ID" --codex --check` 核验项目和 Codex 生效配置 |
| Pi | 隔离窗口内的原生 `ls`、`read`、`grep` | `tb task open "$TASK_ID" --check` 实际启动离线 Pi 验证工具 |
| 已有终端 | `tb task ls-files "$TASK_ID"`、`tb task grep "$TASK_ID" price --literal`、`tb task read "$TASK_ID" src/price.ts`，可加 `--json` | `tb task check "$TASK_ID"` 核验项目 |

Codex 使用本次启动的临时配置，保留本地 Codex 登录。它以只读沙箱运行，关闭内置 Shell 和网页搜索，通过 [MCP 标准输入输出](https://developers.openai.com/codex/mcp/) 启动 `tb task mcp <任务 ID>`。不修改全局配置，也不会给已有线程追加工具。用户另行配置的其他 MCP 服务和扩展仍可能可用。使用单独的评审身份，并核对宿主已有权限。现有终端的网络受限时，优先从已登录的终端启动该窗口。

两种宿主都不自动发送任务正文。开始评审时自行给出要核对的问题。评审工具只读，没有编辑、Shell 或本地回退。普通 `tb project open` 是独立的实时项目入口，按已有授权提供操作，不绑定评审版本。

设备按当前工作副本计算摘要，包含可见目录、路径及最多 256 KiB 的单个 UTF-8 文本文件。忽略项、隐藏文件、受保护的文件名、链接、二进制和过大的文件不在范围内。每次读取都检查当前可见范围。只在同一授权和版本下复用未变文件的摘要，正文不跨请求缓存。发起、领取、主动核验和交付都会完整重算。超过 32 MiB 检查预算、8,192 个条目或 32 层时，请共享更小的目录。没有冻结 Git 提交或保存历史副本。

- 发送、首次领取、每次读取和交付时核验。待领取时版本变化，发起方可取消并另发。领取后发现不一致，保留草稿，运行 `tb task decline "$TASK_ID" '项目已变，请按新版本重发'`。设备暂时离线时可等重连后再核验。
- 纯文字委托省去 `--project` 即可。需要自行核对其他资料时可改用 `--reference context://bridge --revision a1b2c3`。这对参数不能和 `--project` 混用。
- 请一起升级设备、网关与客户端并重连设备。旧设备缺少核验能力时会拒绝创建项目评审。缺少分页能力时，新版目录和搜索请求会失败。

### 大目录和多页搜索

在浏览器委托详情中，先选定用浏览器还是终端领取。凭据只属于领取窗口。浏览器中可以点「路径直达」粘贴 `src/` 或 `src/price.ts:421`，也可以在当前目录搜索，查看命中行后返回原来的结果页。

```sh
tb task ls-files "$TASK_ID" src --limit 80 --json
tb task grep "$TASK_ID" 'fee' src --literal --glob '*.ts' --limit 40 --json
# 当搜索响应里有 nextOffset=40 时
tb task grep "$TASK_ID" 'fee' src --literal --glob '*.ts' --limit 40 --offset 40 --json
```

目录每页最多 500 项，搜索每页最多 200 个匹配行。`--offset` 从 0 开始，命令默认取第一页。保持路径、条件和页大小不变，跟随 `nextOffset` 续查，输出限制可能使单页提前结束。没有该字段就结束。若此时 `truncated` 仍为真，长行可能只显示片段，请读原文件。评审搜索覆盖全部核验范围，普通实时项目搜索仍有 8 MiB 预算。

Pi 和 Codex 的 `ls`、`grep` 会给出下一次要传的 `offset`。两个宿主的 `read` 使用从 1 开始的行号。终端 `tb task read` 直接返回文件，不接受行号。

**发起方**用 `tb task get <任务 ID>` 查看状态和报告。只在待领取时可以用 `tb task cancel <任务 ID>` 取消。

- 会话有效期为一小时，到期前用 `tb agent heartbeat` 续期。命令行也可以显式传 `--session-file <文件>`。打开会话会创建新的 0600 文件，确认关闭后删除。不要复制、提交或共享这个文件。两个窗口都能查看同一登录身份的收件箱，只有持有对应会话凭据的窗口可以领取定向任务。
- 待领取任务 24 小时后过期。定向窗口提前关闭时，未领取的任务也会过期。已领取任务超时或窗口失联后可能进入 `needs_review`，应先核实原执行者的结果，系统不会自动转派。
- 如果发起委托时丢失回执，先用 `tb task ls --box sent --json` 按 `requestId` 核对。需要恢复时，用原登录和相同内容附加 `--request-id <原请求 UUID>`。相同请求返回原任务，内容不同会报冲突。自动化可以先生成并保留该 UUID。任务和报告内容对相关身份可见，请勿包含敏感数据。两个文件参数都支持用 `-` 从标准输入读取。

### 让 Codex 和 Pi 收到待办提醒

用登记 `reviewer` 的身份登录。在接收端选择一条命令即可，无需建主题、安装守护进程或配置模型。发起方照常执行 `tb delegate agent://reviewer '请评审这次变更'`。

| 在哪里接收 | 接收端命令 | 收到新任务时 |
|---|---|---|
| 终端 | `tb agent watch reviewer` | 显示可直接复制的 `tb task get <任务 ID>` |
| 现有 Codex 线程 | `tb agent watch reviewer --codex <线程 UUID>` | 将固定提醒排入指定线程，不主动恢复已停止的会话 |
| 新开的 Pi 窗口 | `tb agent watch reviewer --pi` | 立即显示提示，并把任务 ID 和核对提示留给下一次主动对话 |
| 其他本地程序 | `tb agent watch reviewer --json` | 每批一行 JSON，字段为 `type`、`ids`、`more` |

**Codex** 需要支持 [`codex queue`](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-queue) 的本机 CLI。请在单独的终端运行，明确指定目标线程 UUID。运行中的线程可能把排队消息作为用户回合处理并产生费用。想先看有哪些待办，可用 `tb agent watch reviewer --once --json`，不带 `--codex`。

**Pi** 需要 Node 22+ 的 npm 版 `tb`、随包的 `dist/agent-pi.js` 和 PATH 中的 `pi`。提醒使用 [Pi 扩展](https://docs.pi.dev/latest/extensions#pisendmessagemessage-options)，不主动触发模型。该窗口沿用当前工作目录及本机工具。操作远端项目仍要使用下节的 `tb project open`。Pi 与 Codex 不会收到订阅进程的网关密钥，查看任务时请确认宿主使用同一网关和账号。

**订阅范围** 默认只看发给这个 Agent 的待领取任务。指定 `--session-file` 或沿用 `TB_AGENT_SESSION_FILE`，还可以看发给该窗口的任务。订阅不会创建、续期或关闭接单会话，不会替你领取、执行或交付。已领取的任务可以用 `tb task ls` 继续核对。

**重连与批量提醒** 首次连接会列出已有待办，之后只提醒新出现的 ID。每次最多显示最近 100 项，`more=true` 时用 `tb task ls` 翻页。Codex 和 Pi 每批只提示一个 ID，其他任务在同一收件箱。重启订阅可能再次提示未领取任务。临时网络故障只重试读取，投递结果不明时先查看宿主。没有正在运行的订阅时，任务仍保留在网关。按 Ctrl+C 停止终端订阅，或退出 Pi 停止该窗口的订阅。

## 用 Pi 打开另一台设备上的项目

先完成上面的设备配对。启动 Pi 需要 Node 22+ 的 npm 版 CLI 和同目录的 `dist/project-pi.js`。本轮验证了 Pi 1.5.2。设备端正文搜索需要 `rg`，独立二进制运行 Node 测试还需要 PATH 中的 `node`。

**管理员**可以复用已有的接收方身份，也可以为评审助手签发仅能调用本项目的密钥。只在可信终端接收并保管密钥。设备端只需要接收方的公开密钥 ID，即返回的 UUID。

```sh
tb sk create --owner agent:reviewer --scope 'device/mac/projects/bridge:read,call'
```

**在设备上**，先按 Ctrl+C 结束首次空连接，再授权项目并重连。

```sh
REVIEWER_ID='<接收方密钥 ID>'
tb share ./my-repo --device-id mac --name bridge --to "$REVIEWER_ID"
tb connect --device-id mac --projects
```

首次预览后确认。默认长期、只读、不开 Shell。重复相同授权无需再批。Linux 长期配对可在分享后用 `tb daemon install --device-id mac --projects` 代替前台连接。新增项目名须重新连接以更新目录。已连接项目每次请求都会检查本地授权。

**在调用端**，用接收方的密钥登录，按提示粘贴密钥。先验证绑定再打开会话。日常只需最后一条命令。

```sh
tb login --profile reviewer --base-url https://bridge.example
tb project info device/mac/projects/bridge
tb project open device/mac/projects/bridge --check
tb project open device/mac/projects/bridge
```

`--check` 启动 Pi 检查扩展和绑定，不发起模型对话。正式会话由已安装的 Pi 管理模型及其费用。确认状态栏显示目标设备和项目，再用相对路径查看目录、读文件和搜索正文。切换项目要重新打开。Pi 的本地设置、附件、剪贴板和界面仍在宿主权限下，不能把它当作系统级沙箱。

### 修改或撤回授权

```sh
# 同一目录同一接收方，增加编辑已有文件和查看 Git 差异的权限
tb share ./my-repo --device-id mac --name bridge --to "$REVIEWER_ID" --edit --git-diff
tb share list --device-id mac
tb share revoke bridge --device-id mac --to "$REVIEWER_ID"
```

- 每次提交完整范围。去掉 `--edit` 会收回编辑能力。扩大范围须确认，权限变化后既有绑定失效，请重新打开。自动化须明确传 `--yes`。限时授权使用 `--ttl 7200`（秒）。同一接收方已有长期授权时，先撤销或另选密钥。
- `--git-diff` 只允许精确命令 `git diff --stat`，可能显示文件过滤范围以外的路径。另加 `--node-test` 才允许运行 `node --test`。**测试以设备上的系统用户执行项目代码，能访问项目外的内容。** 仅给可信代码和接收方开放，建议使用隔离账户。撤销不能回滚已执行的命令。
- 文件工具不提供随意写入、新建或删除。先读再改，旧版本或重复匹配会报冲突。仅处理 256 KiB 以内的 UTF-8 文本。默认排除隐藏路径、依赖和构建目录、密钥类文件、软链接和多链接文件，按目录应用 `.gitignore`、`.ignore`、`.rgignore`、`.tbignore`。过滤不能识别源码里内嵌的秘密。
- 普通设备的 `--fs`、`--allow`、`--command-profile`、`--path` 不能和 `--projects` 混用。网关的 read/call 权限和设备端给密钥 ID 的批准须同时满足。共享的显示名及工具元数据按网关可见范围展示，不含本机绝对根或批准名单。
- Tailscale 用户可运行 `tb project doctor --json` 对照本机 Tailscale 节点与系统 DNS。结果 `matched`、`mismatch`、`unverified` 仅说明地址核对结果。不探测网关，不自动换地址，不表示已经建立设备直达连接。

## 把 Linux 机器作为 daemon 接入

在 Linux + systemd 上，项目连接可直接复用长期配对。以下示例是另一种配置，用专用设备密钥和独立 ID 提供带白名单的通用 Shell。

```sh
tb login --profile device --base-url https://your-gateway.example.com

tb daemon install \
  --device-id build-01 \
  --path device/build-01 \
  --allow git \
  --allow npm
```

已长期配对的 root 也可使用 `tb daemon install --system --device-id my-vps`。已有 Shell 或文件授权时，带上与审批一致的权限参数。系统服务使用 `/var/lib/tool-bridge/daemon` 下的私有配置，拒绝隐式使用个人登录档案。root 管理命令操作系统服务，普通用户管理自己的用户服务。

普通用户安装命令会冻结当前解析出的网关、SK 与 expose 参数到 `0600` 私有配置，生成 systemd user
unit、启用 login linger、立即启动，并等待设备真正连接成功。unit 与进程参数中不包含 SK；以后执行
`tb use` 切换交互 profile 也不会改变已安装 daemon 的目标。

```sh
tb daemon status
tb daemon logs --follow
tb daemon restart
tb daemon uninstall
```

`uninstall` 只移除本机服务和 daemon 配置，不删除登录 profile，也不吊销服务端 SK。安装与管理
命令应以目标 Linux 用户运行。普通用户首次启用 linger 若需要管理员授权，CLI
只会为固定的 `loginctl enable-linger` 操作请求 sudo。

Shell 缺省仍然拒绝所有命令。`--allow '*'` 会把任意 shell 命令开放给有该路径 `call` 权限的
身份，实际系统权限等于运行 daemon 的 Linux 用户；交互安装会二次确认，非交互安装还必须显式
传 `--yes`。daemon 配置可被同一用户读取，因此只能使用最小权限 Device SK，绝不能复用 Admin
SK。Device SK 的注册权限应类似：

需要让 Agent 无确认地执行只读诊断时，不要降低 `shell/exec` 的危险等级。改用结构化命令
profile，并关闭 arbitrary shell：

```sh
tb daemon install \
  --device-id build-01 \
  --path device/build-01 \
  --no-shell \
  --command-profile ./packages/cli/examples/structured-command-profile.json
```

profile 是 strict JSON，完整示例见
[`examples/structured-command-profile.json`](./examples/structured-command-profile.json)。每个文件定义
一个相对设备路径和若干命令；每条命令必须声明 `executable`、`effect` 与描述，`argv` 由固定字符串和
受类型约束的输入槽组成。输入槽支持 `string` / `number` / `boolean`、`choices`、`required`、
`multiple` 与固定 `flag`。执行始终使用 `spawn(executable, argv, {shell:false})`；只有 profile 明确把
shell 本身写成 executable 时才会进入 shell。

可选的 `cwd`、`timeoutMs`、`maxOutputBytes` 与 `inheritEnv` 也是逐命令策略。子进程缺省只继承
PATH、locale、HOME、USER 等非凭证基础环境；`inheritEnv` 只记录变量名并在执行时取值。它不是
SecretStore 注入，也不提供输出脱敏，因此不要用它传 token、SK 或密码。`effect:'destructive'` 始终
强制 `confirm:true`。结果除兼容的 stdout/stderr/exitCode 外，还包含起止时间、
`outcome`、signal 与两条输出流的截断标记。

逐命令可选 `delivery:'mailbox'|'both'`：`mailbox` 只接受持久化交付，`both` 同时接受实时调用；
不填保持 realtime。调用仍统一使用 `tb call <完整命令路径>`：`--delivery mailbox` 直接入队，
`--delivery fallback` 先尝试 realtime，只在网关确认尚未 dispatch 时安全入队。发送后的断线或
超时不会再次入队。设备侧消费需要 SDK 的 durable journal；一个 deviceId 同时运行多个安装不在
当前幂等保证内。

`tb connect` 支持同一个可重复的 `--command-profile` 参数。`tb daemon install` 会把已经校验和
规范化的 profile 冻结到 `0600` daemon 配置，后续重启不再读取原文件。

```sh
tb sk create \
  --owner device:build-01 \
  --scope 'device/build-01/**:register' \
  --register-path device/build-01
```

## 常用命令

| 命令 | 用途 |
|---|---|
| `tb login` / `tb whoami` / `tb use` | 档案管理(多网关/多 SK 切换) |
| `tb ls` / `tb tree` / `tb help <path>` | 浏览工具树与节点文档 |
| `tb call <path>/<command> '{…}'` | 调用任意命令；设备命令可用 `--delivery mailbox\|fallback` |
| `tb tool mount/rm` · `tb server add/ls/rm` | 挂载 HTTP/MCP/plugin 上游与远端 HTBP 服务 |
| `tb store upload/ls/stat/get/share/revoke-share/rm` | 管理部署级 default Store；设备产物不需要 Context 挂载 |
| `tb ctx ls/cat/put/upload/patch/rm/search` | 上下文读写；`upload` 通过限时 PUT 直传二进制 |
| `tb sk` / `tb secret` | SK 签发/查看/更新/禁用/吊销与上游凭证管理 |
| `tb connect` | 将本机注册为设备(shell/fs/结构化命令反向通道) |
| `tb daemon install/status/logs/restart/uninstall` | 在 Linux 上持久运行本机设备连接 |
| `tb device ls` | 设备清单 |
| `tb device op ls/get/cancel` | 持久化设备操作的查询与取消；创建统一走 `tb call --delivery` |
| `tb skill ls/get/search/publish/rm/mount/unmount` | Agent Skill 仓库 |
| `tb federation` / `tb note` / `tb feedback` | 联邦白名单、路径注解与使用反馈 |
| `tb device session run/wait` | 运行已经绑定的设备进程，可用 `run --follow` 跟随日志，使用会话 ID 再次等待退出 |
| `tb topic create` · `tb pub/sub/wait` | 创建主题、发布 JSON、持续订阅、等待下一条事件 |
| `tb plugin init/dev` | 创建示例项目并运行支持热重载的本地开发网关 |
| `tb plugin install/preview/upgrade/rollback` | 安装发布清单、预览导出与挂载变更、切换或恢复版本 |
| `tb plugin register/list/get/update/health/rm` | 插件注册表与探活 |

`tb ctx put` 面向可内联的文本/JSON，支持 stdin 与 `--meta`；`tb ctx upload` 面向大文件或
二进制，先申请短期 PUT 后直传对象存储。`upload` 缺省拒绝覆盖同名 entry，确认替换时显式加
`--force`。

`tb store upload` 则把普通附件、设备照片/视频等写入每个部署必备的 default Store，返回稳定的
`store://default/...` URI；它不要求也不创建 Context。`tb store share` 的成功 stdout/JSON 会返回
用户明确请求的短期 bearer `$ref`，stderr 与错误响应不会打印该链接。大文件上传、下载均流式执行。

全局参数 `--json` / `--base-url` / `--sk` / `--timeout` 可放在命令前、中、后任一层级；
即使 Commander 在业务 action 前报错，`--json` 也会返回单个可解析错误对象。配置存于
`~/.config/tool-bridge/config.json`。`--timeout` 是 HTTP 单请求上限；长驻的 `connect` /
`mount fs` 会明确拒绝该参数，避免制造“连接总时长”的错误预期。

列表和搜索命令统一使用 `--limit <1..200>` 与 `--cursor <opaque-cursor>`：

```sh
tb --json sk list --limit 50
tb plugin list --cursor '<previous cursor>' --json
```

挂载远端 HTBP 服务时，`--base-url` 始终表示 CLI 当前访问的网关，远端地址使用
`--remote-url`：

```sh
tb server add fed/team-b --remote-url https://team-b.example.com
```

这是对旧 `tb server add ... --base-url <remote>` 写法的迁移；旧写法会明确提示缺少
`--remote-url`，不会再把同一个参数解释成两种地址。

## npm 安装要求

Node.js >= 22。

## License

MIT

## 自托管安装、配置与维护

默认从 Dashboard 的 `/ui/setup` 完成安装。CLI 对等入口如下；配对凭证来自部署主机本地命令，不是长期 Admin SK：

```sh
# 在部署主机生成短效配对凭证（目录对应服务的 bootstrap 卷）
umask 077
tb setup pair --directory /data/bootstrap > pairing-token

# 内置 PostgreSQL/S3 凭证由安装器管理，输入空对象即可使用内置服务
printf '{}' | tb setup configure --base-url http://127.0.0.1:8787 --token-file ./pairing-token --file -
```

安装完成响应中的管理员密钥只用于此次交付，请保存后用 `tb login` 建立档案。Compose 部署使用
`docker compose exec -T app node /app/dist/admin.js pair` 生成配对凭证。

| 能力 | CLI |
|---|---|
| 配置字段与实际生效状态 | `tb config schema/get/status` |
| 校验与保存运行设置 | `tb config validate --file settings.json`；`tb config update --revision <当前版本> --file settings.json` |
| 应用已保存设置 | `tb config apply --revision <已保存版本>` |
| 存储后端与实际能力验证 | `tb storage list/get`；`tb storage add --file backend.json`；`tb storage test <id> --revision <版本>` |
| 切换新上传目标 | `tb storage activate <id> --revision <后端版本> --active-revision <默认指针版本>` |
| 轮换存储凭证 | `tb storage update <id> --revision <版本> --file credential.json` |
| 删除无引用后端 | `tb storage rm <id> --revision <版本>` |
| 读取与提交部署设置 | `tb deployment get/status/schema`；`tb deployment update --revision <版本> --file deployment.json` |
| 启动受限本机执行器 | `tb deployment agent --compose ./docker-compose.yml` |
| 数据库/Redis 维护状态 | `tb maintenance status` |
| 迁移至空 PostgreSQL | `tb maintenance database --revision <版本> --instance-id <实例ID> --file database.json` |
| 数据库凭证轮换 | `tb maintenance rotate-database-credentials --revision <版本> --instance-id <实例ID> --file credential.json` |
| 更换或停用 Redis | `tb maintenance redis --revision <版本> --file redis.json`（停用使用 `{"redisUrl":null}`） |
| 密钥状态与轮换 | `tb keys status`；`tb keys rotate --target encryption\|signing --revision <版本>` |
| 继续有界重加密任务 | `tb keys resume <job-id>` |
| 退役无引用的旧根 | `tb keys retire <key-id> --target encryption\|signing --revision <版本>` |
| 导出恢复密钥备份 | `tb keys backup --out ./key-backup.json`（新建 `0600` 文件，绝不打印密钥） |

运行设置文件只包含 `tb config get` 响应的 `desired` 字段。保存后检查新 revision，再显式 apply。
存储后端文件为 `{name,connection:{endpoint,bucket,region?,accessKeyId,secretAccessKey}}`；凭证轮换文件
为 `{accessKeyId,secretAccessKey}`。密码与完整数据库/Redis URL 只从文件或 stdin 读取，不能放到 argv。
数据库登录轮换文件可额外提供 `databaseAdminUrl`，仅用于本次角色切换；内置数据库自动使用受保护的管理凭证。

部署执行器只更新显式选择的 Compose 文件中的 `app` 服务，使用固定镜像、端口和挂载操作。
新数据目录必须为空且位于 Compose 文件目录下；执行器会停止应用、复制原 bootstrap、恢复私有权限，
然后重建并验证实例身份。健康检查失败会恢复旧 Compose。UI 挂载目录必须包含 `index.html` 与 `assets`。

已初始化实例的恢复使用独立配对模式与 HTTP 入口，不会重新创建管理员：

```sh
tb setup pair --recovery --directory /data/bootstrap > recovery-token
tb setup recover --base-url http://127.0.0.1:8787 --token-file recovery-token \
  --file recovery-connections.json --backup-file key-backup.json
```

根文件完好时可省略 `--backup-file`。恢复会核对备份与当前实例身份；普通 `setup configure` 不接受备份。
