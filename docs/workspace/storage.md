# 从一台电脑到自托管网关

| 场景 | 数据落点 | 启动方式 |
| --- | --- | --- |
| 本机试用、日常巡检 | 模板目录和本机私有活动文件 | CLI 0.46.0 的 `tb workspace init manager`，按 [README](../../packages/cli/examples/manager/README.md) 选择是否启用 Hook |
| 跨设备共享、委托与交付 | 自托管网关，PostgreSQL 与 SeaweedFS 分别用本机 Docker 持久卷 | 按 [Compose 步骤](../../README.md#快速开始本地运行一个网关) 启动并配对。默认仅监听回环地址 |
| 需要独立的对象桶 | 网关状态仍在 PostgreSQL，上传对象可放在 R2 的私有桶 | 管理员添加 S3 后端，探测通过后再切换 |

## 本机最小安装

模板生成、样例、清单预览和本地活动报告不要求数据库或在线模型。活动目录为 `$XDG_CONFIG_HOME/tool-bridge/activity/`，未设置 `XDG_CONFIG_HOME` 时以 `~/.config` 为基准。同一系统用户下的不同网关登录不会隔离本机活动，不要让不互信的 worker 共用系统账户。

- `sessions.json` 保存最近 512 个会话的最新观测，所有工作空间共用容量。
- 开启[活动历史](hook-history.md)后，每个标签另存一份历史，最近 30 天内最多 4,096 条且不超过 2 MiB。过期事件在读取时隐藏，下次写入该标签时移除。启用摘录后，可能会在本机明文保存部分请求、回复和文件名。
- 停用 Hook 后停止写入，原有数据仍保留。确认要永久删除指定标签下所有项目的详细历史时才运行 `tb activity clear <标签> --yes`。该命令保留最新状态快照。

## 网关与对象存储

在浏览器用管理员身份进入「实例管理 → 存储后端」。使用 R2 时先创建专用私有桶，按 [Cloudflare 凭据指南](https://developers.cloudflare.com/r2/api/tokens/) 创建仅限这个桶的对象读写凭据。选择该桶对应的 [S3 端点和区域](https://developers.cloudflare.com/r2/api/s3/api/)，通常为 `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` 和 `auto`，桶名单独填。不要把凭据保存在 `.tbconfig`、命令参数、Hook 或模板里。

1. 核对实例和桶，新增后端，保存当前默认后端的 ID。新增不会改变默认后端。
2. 测试会在独立前缀写入、读取、列举和清理探测对象，验证条件写等实际行为，会发生对象请求。任一探测或清理失败时保留原配置，核查兼容性、权限和探测残留。不要仅依据服务声称兼容 S3 就切换。
3. 全项通过后才启用，上传小文件并下载核对。新选择只影响接下来的写入，已有对象、上传会话和 Context 仍可能依赖旧后端。要回退，重新选择原后端，保留两端的桶和凭据。

CLI 的对应操作可用 `tb storage list`、`tb storage add --file -`、`tb storage test --help` 和 `tb storage activate --help` 核对。每一步使用最新的 revision。日常 worker 只需分配具体资源的权限。把网关放到其他设备可访问的位置前，请配置受信任的 HTTPS 入口，保持数据库、对象服务和初始化凭据不对公网开放。
