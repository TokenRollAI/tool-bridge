# 工作空间实施任务

[架构边界](README.md) · [实现方案](implementation.md)

从 `feat/workspace-starter` 的 `f90a41e` 开始。所有模块以“拿掉模板和模型还能否直接使用”为验收条件。先打通一个有独立身份的 worker 读取获准输入、调用指定查询工具、提交可复核报告的全过程，原始来源和观测并行推进。约定以下输入、输出和失败行为后再分派。

| 顺序 | 负责人和文件边界 | 输入与输出 | 验收 |
| --- | --- | --- | --- |
| A | 网关工具 worker，`app` 的工作空间工具路由及实现，必要的注册代次 | 节点、具体命令及当前权限 → 绑定凭据之外的目标描述。调用时传相同目标描述和参数 | HTTP GET 与受限设备 CLI 只读调用可用，旧网关、同名换挂载、撤权、写命令、排队一律停止 |
| B | 协作 worker，`collaborationWire`、任务服务及委托 CLI | 版本化输入、已有任务、文字报告及可选成果引用 → 可追溯的任务详情 | 兼容旧任务，输入版本与成果版本分别核对，重放不能改变交付内容，证明不进模型 |
| C | 来源 worker，本机来源读取和测试 | 明确选择的活动、委托、个人标注、GitHub 与索引、主题 → 独立来源记录、完整性和位置 | 无优先级、无建议、无默认上传、无背景写入。可分别使用，能区分空、缺口和不可见 |
| D | 协调者，公共 wire、SDK、工作空间本机绑定、受限 MCP、各入口与整合 | 共享严格模式，区分本机清单、已核定的物理来源和调用权限 | 确认前可检查实际对象，换身份或换目录拒绝。工作空间 MCP 默认只读，调用单独启用 |
| E | A、B 接口稳定后分派前端与复核 | 网页从同一契约显示绑定目标与可核验的成果，提供等价 CLI | 桌面和手机上可从任务进入对应版本，旧内容、越权和不支持均有明确反馈 |
| F | 来源与协作稳定后分派模板、独立审查、知识库同步 | 管理者仅依赖公开工具。关联由用户或受托者明确提交，宿主保留策略 | 用同一组事实在两个宿主复核。换掉模板不改变事实、关联与访问范围 |
| G | 协调者，真实路径、发布产物和 PR | CLI、SDK、MCP、Dashboard、两个不同身份和替换挂载反例 | 本机全仓验证、构建、打包及 CI。只推 PR 分支，不合并或发版 |

## 契约约定

- A 与 D 共同使用 `POST /~workspace/tools/resolve` 和 `POST /~workspace/tools/call`。这是有前置条件的工作空间入口，复用已有 provider 和设备调度。旧网关没有对应路由，调用者绝不降级到普通 `tb call`。首版不扩大普通节点授权，不允许在工具参数里传网关控制字段。
- B 与 D 共用带物理节点标识、具体条目及内容版本的 Context 引用。任务记录承担引用和回执，原内容仍由来源授权。首版只对可验证的来源提供同版打开，不能把链接、未验证的外部路径或旧版正文伪装成已核验成果。
- C 与 D 提供 `tb workspace facts`，输出按来源区分的快照或增量。对调用方完整列出已读事实，保留每个来源独立的权限和完整性信息。旧兼容视图保持可用，管理者模板改从事实接口消费。
- 先用合成数据做正反例。严禁外发真实材料、连接用户生产网关、安装用户定时任务、启动付费模型或改动本机 Agent 配置。

## 本轮实现与边界

| 用例 | 模块如何协作 | 已验证的边界 |
| --- | --- | --- |
| A、D 核对后查询 | [命令解析和派发](../../../packages/app/src/routes/workspaceTool.ts) → [公共契约](../../../packages/core/src/protocol/workspaceTransfer.ts) → SDK、网页或 `tb workspace pin` 和 `call` | 预览和批准不发起业务请求。网关按注册代次和命令契约等信息计算 `sourceId`。只支持固定来源的 HTTP GET 和获准的设备只读结构化命令。不能证明外部服务实际登录的账号、二进制内容或任意 CLI 可互换 |
| B、D 交接输入和报告 | [材料校验](../../../packages/app/src/workspaceMaterial.ts) → `delegate --inputs` → `task complete --artifacts` → `workspace open` | 只在任务里附带 `uri, path, version, sourceId`。存储型 Context 的纯文本和 Markdown 每项最多 64 KiB，每组 1–8 项。引用不授予权限，源文件被覆盖后无法借此恢复原文 |
| C、D 读取来源 | [本机来源](../../../packages/cli/src/workspace/facts.ts) → `workspace facts` 或宿主预选范围内的 [stdio MCP](../../../packages/cli/src/workspace/factsMcp.ts) | 默认只有本机同标签活动。委托、个人跟进、本机记录、GitHub 和会话索引是不同快照。Topic 使用游标。缺口、失败和空结果分开返回，未连接个人邮箱或云端宿主 |
| E 复核和关联 | 网页和 CLI 通过相同的 [SDK](../../../packages/sdk/src/client/client.ts) 打开材料。[关联接口](../../../packages/app/src/workspaceLinks.ts) 按个人密钥保存双向关系和修订号 | 可以提出、确认或解除两条精确引用的关系。同一登录最多 24 条，不自动推断归属，不影响另一名使用者的权限 |
| F 形成判断 | [管理者 Skill](../../../packages/cli/examples/manager/.agents/skills/tb-manager/SKILL.md) 读取获准的事实，worker 用独立登录操作，reviewer 核对同版证据 | CLI 和独立的 MCP 客户端读取同一委托。未调用模型比较判断质量。原有 `brief` 等展示保留兼容，宿主可以完全不使用模板 |
| G 交付 | [本地跨身份演练](../../../packages/cli/scripts/verify-handoff.ts) 与[界面验收](../PROGRESS.md) | 测试身份和服务在本机隔离运行。未连接生产网关、真实 R2 或多台物理设备 |

### 现有部署的升级行为

普通 `tb call` 和未带材料的旧任务继续使用原路径。旧节点没有注册代次时，由所有者重新登记后才能启用新的来源核验。重新挂载或变更相关配置后，需要重新核对、批准工具，原材料引用也可能失效。内联 Context 在元数据和实际读取不一致时改为报告冲突。网关 MCP 新增 `tb_workspace` 与 `tb_material_link`。本机 `tb workspace mcp` 保留默认五个只读工具，可信宿主按需开启 `--tools`、`--materials` 和 `--facts`。
