import { Command, type CommandUnknownOpts } from 'commander'
import { pubCommand, subCommand, topicCommand, waitCommand } from './commands/events'
import { agentCommand, delegateCommand, taskCommand } from './commands/collaboration'
import { configCommand, setupCommand, storageCommand } from './commands/management'
import { integrationCommand } from './commands/integration'
import { maintenanceCommand } from './commands/maintenance'
import { federationCommand } from './commands/federation'
import { deploymentCommand } from './commands/deployment'
import pkg from '../package.json' with { type: 'json' }
import { assistantCommand } from './commands/assistant'
import { workspaceCommand } from './commands/workspace'
import { activityCommand } from './commands/activity'
import { discoverCommand } from './commands/discover'
import { feedbackCommand } from './commands/feedback'
import { connectCommand } from './commands/connect'
import { projectCommand } from './commands/project'
import { skillCommand } from './commands/skillhub'
import { daemonCommand } from './commands/daemon'
import { deviceCommand } from './commands/device'
import { pluginCommand } from './commands/plugin'
import { secretCommand } from './commands/secret'
import { serverCommand } from './commands/server'
import { searchCommand } from './commands/search'
import { statusCommand } from './commands/status'
import { whoamiCommand } from './commands/whoami'
import { loginCommand } from './commands/login'
import { mountCommand } from './commands/mount'
import { storeCommand } from './commands/store'
import { shareCommand } from './commands/share'
import { callCommand } from './commands/call'
import { helpCommand } from './commands/help'
import { noteCommand } from './commands/note'
import { toolCommand } from './commands/tool'
import { treeCommand } from './commands/tree'
import { keysCommand } from './commands/keys'
import { configureGlobalOpts } from './args'
import { ctxCommand } from './commands/ctx'
import { useCommand } from './commands/use'
import { joinCommand } from './joinDevice'
import { lsCommand } from './commands/ls'
import { skCommand } from './commands/sk'

/** Prepared commands added with addCommand do not inherit Commander help settings. */
function showGlobalOptionsInHelp(command: CommandUnknownOpts): void {
  const declaresGlobals = command.options.some(option =>
    ['--json', '--base-url', '--sk', '--timeout'].includes(option.long ?? ''),
  )
  command.configureHelp({
    ...command.configureHelp(),
    showGlobalOptions: Boolean(command.parent) && !declaresGlobals,
  })
  for (const child of command.commands) showGlobalOptionsInHelp(child)
}

/**
 * `tb` —— tool-bridge CLI(公开 API 客户端)。命令族:
 * - status:部署健康摘要。
 * - login/whoami/use/sk/secret/ls/tree/help/discover/search:档案、SK、密钥与工具树浏览/管理。
 * - federation ls/add/rm:remote 联邦 host 白名单(运行时叠加 env 基线)。
 * - note ls/get/set/rm:Path 补充说明(展示在 ~help;set/rm 需 admin)。
 * - feedback ls/get/submit/vote/rm:Agent 使用反馈(头部条目进 ~help)。
 * - tool mount/rm、server add/ls/rm、call:挂载工具源与数据面调用。
 * - ctx ls/cat/put/upload/patch/rm/search/mount/unmount:Context Layer authoring。
 * - store upload/stat/get/share/revoke-share/rm/list:部署级默认对象存储。
 * - skill ls/get/search/publish/rm/mount/unmount:skillhub(Agent Skill 仓库)。
 * - connect、daemon、device ls、mount fs:设备反向注册与本机守护。
 * - agent、delegate、task:接收方注册、窗口会话、委托与报告。
 * - plugin register/list/get/update/health/rm:插件注册表。
 *
 * commander 严格解析:未知 flag / 多余 positional / 缺 required 一律报错退出,
 * 不静默吞掉(曾因 citty 把拼错的 `--alows` 当 positional 吞掉引发权限误配)。
 * `.helpCommand(false)`:`tb help [path]` 是业务命令(节点 ~help),须让位。
 */
export function buildProgram() {
  const program = configureGlobalOpts(new Command('tb'))
    .version(pkg.version)
    .description(
      'tool-bridge CLI — one gateway for tools, context stores and devices.\nStart with `tb login`, explore with `tb discover` / `tb help <path>`, invoke with `tb call <path>`.\nGlobal options work before, between, or after subcommands.',
    )
    .helpCommand(false)
  // Feedback 是按需的排障入口；不保证每个路径都有记录，也不是每次调用的前置步骤。
  program.addHelpText(
    'after',
    `
Operational feedback (when troubleshooting):
  inspect recorded advice: tb feedback ls <path>    (when available, also included in \`tb help <path>\`)
  record a finding:        tb feedback submit <path> --title "<short summary>" --detail "<observed issue or verified remedy>"
  rate recorded advice:    tb feedback vote <path> <id> up|down`,
  )
  program.addCommand(keysCommand())
  program.addCommand(maintenanceCommand())
  program.addCommand(deploymentCommand())
  program.addCommand(setupCommand())
  program.addCommand(configCommand())
  program.addCommand(storageCommand())
  program.addCommand(statusCommand())
  program.addCommand(loginCommand())
  program.addCommand(whoamiCommand())
  program.addCommand(useCommand())
  program.addCommand(skCommand())
  program.addCommand(secretCommand())
  program.addCommand(federationCommand())
  program.addCommand(noteCommand())
  program.addCommand(feedbackCommand())
  program.addCommand(discoverCommand())
  program.addCommand(workspaceCommand())
  program.addCommand(activityCommand())
  program.addCommand(agentCommand())
  program.addCommand(delegateCommand())
  program.addCommand(taskCommand())
  program.addCommand(assistantCommand())
  program.addCommand(searchCommand())
  program.addCommand(lsCommand())
  program.addCommand(treeCommand())
  program.addCommand(helpCommand())
  program.addCommand(toolCommand())
  program.addCommand(serverCommand())
  program.addCommand(topicCommand())
  program.addCommand(pubCommand())
  program.addCommand(subCommand())
  program.addCommand(waitCommand())
  program.addCommand(callCommand())
  program.addCommand(ctxCommand())
  program.addCommand(storeCommand())
  program.addCommand(skillCommand())
  program.addCommand(shareCommand())
  program.addCommand(projectCommand())
  program.addCommand(joinCommand())
  program.addCommand(connectCommand())
  program.addCommand(daemonCommand())
  program.addCommand(deviceCommand())
  program.addCommand(mountCommand())
  program.addCommand(pluginCommand())
  program.addCommand(integrationCommand())
  showGlobalOptionsInHelp(program)
  return program
}
