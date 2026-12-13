# GitHub 组件选型

[功能总览](README.md) · [原生项目](native-project.md) · [网络](network.md)

先复用现有执行与网络能力。Tool Bridge 自己负责资源身份、工作目录绑定、谁能操作、撤销以及结果归属。以下为 2026-12-13 公开仓库核对记录。列出的版本用于复查，不表示已经安装或已完成生产兼容测试。各候选核对时均未归档。

## 值得优先投入的三处

### 1. 让宿主原有工具工作在远端

- **Pi 先做参考适配。** [Pi 仓库](https://github.com/earendil-works/pi)（MIT，[发布记录](https://github.com/earendil-works/pi/releases)）提供[可替换工具操作](https://docs.pi.dev/latest/extensions)。本机 1.5.2 已验证 read、edit 与 bash 可接入真实设备通道。grep 需替换执行函数，不能只更换 readFile。下一步验证文件列表、批量编辑、取消、无权限与断线时全部禁止访问本地副本。再对照公开发布版 1.10.0 复测。
- **Codex 优先验证官方执行后端。** [OpenAI Codex](https://github.com/openai/codex)（Apache-2.0）本机 0.177.4 的 [exec-server 接口](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/exec-server/README.md) 已有文件分块、进程启动、输出、结束与终止。它能当执行后端，并不保证现有桌面会话允许第三方替换原生工具。首个试验要验证客户端选择目标、只读隔离、沙箱、退出与审批。不要把原始执行端口暴露给整个 tailnet。CLI 目前标记该入口为实验性，不把它固化为 Tool Bridge 的通用协议。

二者处在不同位置。Pi 验证从宿主侧换工具后端，Codex 验证能否复用现成执行环境。二者都要通过「本地有同名文件仍只操作远端」的测试。

### 2. 把内容处理留在设备侧

| 候选 | 采用范围 | 接入成本与验证条件 |
|---|---|---|
| [ripgrep 16.0.0](https://github.com/BurntSushi/ripgrep/tree/16.0.0)，Unlicense / MIT | 正文搜索。本地已验证固定字面量搜索，参数独立传递 | 设备端检查版本及可用性。限定文件集合、输出大小与时间，不能只依赖工具的默认忽略规则。缺失时明确声明不支持正文搜索 |
| [jsdiff 9.0.0](https://github.com/kpdecker/jsdiff/tree/v9.0.0)，BSD-3-Clause | 原生编辑工具没有补丁能力时评估，用于预览和统一差异 | 先复用宿主已有编辑器。补丁匹配不代替版本检查。核对 Unicode、换行、重复片段、超大文件和冲突 |
| [Parcel watcher](https://github.com/parcel-bundler/watcher)，MIT | 仅当目录更新通知显著降低重复读取时引入 | 有原生二进制成本。事件是刷新信号，漏事件后须能重新查询。初期避免为每个会话维持一份全量索引 |
| [node-pty](https://github.com/microsoft/node-pty)，[许可文件](https://github.com/microsoft/node-pty/blob/main/LICENSE) | 仅用于确需终端交互的程序 | 原生编译和多平台进程管理成本高。非交互测试使用现有进程会话。终端能力与目录授权独立 |

### 3. 优先走现成私网

- 保留 [ws](https://github.com/websockets/ws)（MIT）及现有设备连接管理。新增超大消息、慢消费者和控制请求被阻塞的测试。控制连接和大内容传输可以分开演进。
- 优先适配系统 [Tailscale](https://github.com/tailscale/tailscale)（BSD-3-Clause）和 Serve。没有系统客户端、需要独立服务身份时，再比较容器节点与 [tsnet](https://tailscale.com/docs/reference/tsnet-server-api)。后者意味着增加 Go 进程、状态目录、升级与密钥管理，首版不强加给 Node 用户。
- [quic-go](https://github.com/quic-go/quic-go)（MIT）只作为丢包对照试验。先对比经网关和 tailnet 直达。若瓶颈是地理绕行，先改路由。若在同一路径大文件拖慢控制请求，再比较独立流与 QUIC。
- [Coder](https://github.com/coder/coder)（AGPL-3.0）可参考其完整远程开发环境的产品体验。当前目标是接入用户已有设备和 Agent，暂不引入另一套环境供应与生命周期管理系统。

## 合入门槛

对要采用的具体版本核对发布来源、完整许可证及随包通知、维护记录、目标系统产物与升级方式。用相同工作目录和账号跑[验收用例](acceptance.md)。记录安装体积、启动耗时、失败后的回退方式。官方 SDK、已安装组件和新增依赖按同一组结果选择。不能通过授权、断线和同名目录隔离测试的实现不开放对应能力。
