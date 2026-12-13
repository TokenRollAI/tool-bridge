import type { Command } from 'commander'
import { describe, expect, it } from 'vitest'
import { buildProgram } from '../src/program'

function commandAt(...names: string[]): Command {
  let command = buildProgram()
  for (const name of names) {
    const child = command.commands.find(candidate => candidate.name() === name)
    if (!child) throw new Error(`command not found: ${names.join(' ')}`)
    command = child
  }
  command.configureHelp({ ...command.configureHelp(), helpWidth: 200 })
  return command
}

function fullHelpAt(...names: string[]): string {
  const command = commandAt(...names)
  let output = ''
  command.configureOutput({ writeOut: value => (output += value) })
  command.outputHelp()
  return output
}

describe('CLI help 参数契约', () => {
  it('组级 help 展示祖先全局参数', () => {
    const help = fullHelpAt('sk')
    expect(help).toContain('Global Options:')
    expect(help).toContain('--base-url <url>')
    expect(help).toContain('--json')
  })

  it.each([
    ['connect', ['connect']],
    ['mount fs', ['mount', 'fs']],
  ] as const)('%s 明确长驻命令拒绝 --timeout，且 URL 两种来源互斥', (_label, path) => {
    const help = commandAt(...path).helpInformation()
    expect(help).toContain('Not supported for this long-running command; rejected if passed')
    expect(help).toContain('Gateway base URL (mutually exclusive with positional [url])')
    expect(help).toContain('mutually exclusive with --base-url')
  })

  it('connect 标明 shell/fs 参数依赖与互斥关系', () => {
    const help = commandAt('connect').helpInformation()
    expect(help).toContain('mutually exclusive with --no-shell')
    expect(help).toContain('mutually exclusive with --allow')
    expect(help).toContain('requires at least one --fs')
    expect(help).toContain('--command-profile <file>')
    expect(help).toContain('direct argv, no implicit shell')
  })

  it('daemon install 复用 connect 安全参数，内部 run 入口不出现在 help', () => {
    const install = fullHelpAt('daemon', 'install')
    expect(install).toContain('persistent systemd user service')
    expect(install).toContain('mutually exclusive with --no-shell')
    expect(install).toContain('requires at least one --fs')
    expect(install).toContain('--command-profile <file>')
    expect(install).toContain('private 0600 daemon config')
    expect(install).toContain('--yes')
    expect(install).toContain('trusted machines only')

    const group = commandAt('daemon').helpInformation()
    expect(group).toContain('install')
    expect(group).toContain('status')
    expect(group).not.toContain('_run')
  })

  it('tool/ctx mount 标明认证依赖、provider 边界与自动描述', () => {
    const toolHelp = commandAt('tool', 'mount').helpInformation()
    expect(toolHelp.match(/requires --auth-ref/g)).toHaveLength(2)
    expect(toolHelp).toContain('One-line node description (default: auto-generated)')

    const ctxHelp = commandAt('ctx', 'mount').helpInformation()
    expect(ctxHelp).toContain('[s3] required; [plugin] optional')
    expect(ctxHelp).toContain('[storage/s3] key prefix')
    expect(ctxHelp).toContain('One-line node description (default: auto-generated)')

    const serverHelp = fullHelpAt('server', 'add')
    expect(serverHelp).toContain('Required remote HTBP server URL')
    expect(serverHelp).toContain('One-line node description (default: derived from remote URL)')

    const serverLsHelp = fullHelpAt('server', 'ls')
    expect(serverLsHelp).toContain(
      '--limit/--cursor require system/registry visibility',
    )
    expect(serverLsHelp.match(/--base-url <url>/g)).toHaveLength(1)
  })

  it('call help 标明 arguments 四源互斥、stdin 与 --arg 定型规则', () => {
    const help = fullHelpAt('call')
    expect(help).toContain('Arguments from a JSON file, or `-` for stdin')
    expect(help).toContain('mutually exclusive with [args]/--args/--args-file')
    expect(help).toContain('true/false -> boolean')
    expect(help).toContain('A repeated key wins with its last occurrence')
    expect(help).toContain('--args-file -')
  })

  it('shows the discovery, short project names and agent recipient forms', () => {
    const help = fullHelpAt('discover')
    expect(help).toContain('tool | context | device | agent | skill')
    expect(help).toContain('tb discover bridge --project')
    expect(help).toContain('--path <node>')
    expect(fullHelpAt('help')).toContain('resource URI')
    expect(fullHelpAt('share', 'add')).toContain('agent://<name>')
    for (const command of ['open', 'info']) expect(fullHelpAt('project', command)).toContain('context://<name>')
  })

  it('requires opt-in for external naming and explains file input', () => {
    const help = fullHelpAt('assistant', 'name')
    expect(help).toContain('--deepseek <path>')
    expect(help).toContain('required for non-interactive use')
    expect(help).toContain('--tools-file <file>')
  })

  it('explains task addressing, private session files and receipt recovery', () => {
    const delegate = fullHelpAt('delegate')
    for (const hint of ['agent://<name>', 'session://<name>/<session-id>', '--request-id <uuid>', '--instruction-file <file>', '--reference <uri>', '--revision <value>', '--project <name-or-URI>']) {
      expect(delegate).toContain(hint)
    }
    for (const group of ['agent', 'task']) expect(fullHelpAt(group, 'ls')).toContain('Page size (1-100)')
    expect(fullHelpAt('task', 'open')).toContain('--codex')
    expect(fullHelpAt('agent', 'open')).toContain('0600')
    for (const [group, sub] of [
      ['agent', 'open'], ['agent', 'heartbeat'], ['agent', 'close'],
      ['task', 'mcp'], ['task', 'check'], ['task', 'open'], ['task', 'ls-files'], ['task', 'read'], ['task', 'grep'],
      ['task', 'claim'], ['task', 'complete'], ['task', 'decline'],
    ] as const) {
      const help = fullHelpAt(group, sub)
      expect(help).toContain('--session-file <file>')
      expect(help).toContain('TB_AGENT_SESSION_FILE')
      expect(help).not.toContain('--token')
    }
    expect(fullHelpAt('task', 'complete')).toContain('--report-file <file>')
  })

  it('search help 标明 compact/full 与排名筛选参数', () => {
    const help = fullHelpAt('search')
    expect(help).toContain('default, including --json: compact')
    expect(help).toContain('--matching <matching>')
    expect(help).toContain('--federation <scope>')
    expect(help).toContain('--min-coverage <fraction>')
    expect(help).toContain('--path-prefix <path>')
    expect(help).toContain('--effect <effect>')
    expect(help).toContain('(repeatable)')
  })

  it('tree/skill/sk help 标明取值范围与互斥关系', () => {
    expect(commandAt('tree').helpInformation()).toContain('1-8 (default: 2)')

    const skillGetHelp = commandAt('skill', 'get').helpInformation()
    expect(skillGetHelp).toContain('mutually exclusive with --out')
    expect(skillGetHelp).toContain('mutually exclusive with --file')

    expect(commandAt('skill', 'mount').helpInformation()).toContain(
      'One-line node description (default: auto-generated)',
    )

    const skUpdateHelp = commandAt('sk', 'update').helpInformation()
    expect(skUpdateHelp).toContain('mutually exclusive with --enable')
    expect(skUpdateHelp).toContain('mutually exclusive with --disable')
  })
})
