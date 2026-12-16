# 工作空间实测

## 已完成的第一条流程

本机隔离网关使用测试账号与样例委托。先用旧版在桌面和 390px 上复查首页，进入「协作」后默认是收件箱，需要再切换才能检查已发出的委托。新版工作台合并了两个方向。

| 用户操作 | 复查结果 |
| --- | --- |
| 在工作台查看一组自己收发的 6 个任务 | 4 个待处理、1 个进行中、1 个已交付。失联待核查优先，同一个 ID 只占一行 |
| 打开已交付的委托，查看报告再返回 | 保留页签和原行焦点。切换身份不会重新打开上一账号的委托 |
| 在工作空间选择协作者、工具和指定 Context 文档，下载清单 | 浏览器可能把点文件改为 tbconfig.json。核对并改名后，从子目录预览、绑定，读回全部三个地址和预期正文 |
| 在浏览器发出委托，从 CLI 会话领取，核对清单后交付 | 从首页重新打开报告，核对内容。独立身份和丢回执走 CLI 协作验证 |
| 从独立二进制创建管理者模板 | 离线演练可用。用模拟宿主事件检验本机巡检、等待状态与可选 Herdr 提示。文件未出现测试用提示词与原始会话 ID |

[工作台](../screenshots/dashboard-workbench.png) · [390px](../screenshots/dashboard-workbench-mobile.png) · [资源组合](../screenshots/dashboard-workspace.png)

## 复现与范围

- 在仓库根目录运行 `pnpm verify`、`pnpm turbo run build`。CLI 专项用 `pnpm --dir packages/cli verify:project` 和 `pnpm --dir packages/cli verify:collaboration`，按顺序执行。项目专项需要本地 Pi 和 OpenSSL。
- Dashboard 的内存测试宿主覆盖登录后的业务请求。它没有 Node 安装入口，未登录时对 `/~setup/status` 的探测返回 401。该入口在标准 Node 宿主另有测试。
- 真实 R2、后台 cron、宿主实际模型回合和跨机器活动汇总均不在上述实测范围。现有管理页沿用原有业务表单和深链接。
- 后续按 [目标](GOAL.md) 和 [设计决定](DECISIONS.md) 检查多次日常使用中仍要人工跟进的环节。优先验证如何处理已核查但没有可修改状态的终态委托。
