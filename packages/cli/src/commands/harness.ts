import { Command, type CommandUnknownOpts } from 'commander'
import { confirm, isCancel } from '@clack/prompts'
import { invalid, invocation, launcher, location, type Options, select } from '../harness/adapter'
import { runOnce, temporary } from '../harness/temporary'
import { type Action, manage } from '../harness/manage'
import { printJson, printLine, table } from '../output'

function features(cmd: CommandUnknownOpts) {
  cmd.option('--workspace <label>', 'Local activity label (project manifest or coding)')
  cmd.option('--project <alias>', 'Public project alias for observations, enables activity')
  return cmd.option('--activity', 'Collect hook metadata locally (default when no feature selected)')
    .option('--announce-only', 'Only declare .tbconfig on SessionStart, without recording activity')
    .option('--no-announce', 'Skip .tbconfig startup hints when recording activity')
    .option('--herdr', 'Record terminal hints from the trusted host environment')
    .option('--context', 'Record optional private excerpts in local plain text')
    .option('--mcp', 'Expose the five standard read-only workspace tools')
    .option('--tools', 'Add MCP calls to locally approved read-only tools')
    .option('--materials', 'Add verified material reads over MCP')
    .option('--history', 'Project only: expose recorded activity for the matching .tbconfig label over MCP')
    .option('--history-context', 'With --history, allow single-session text excerpts')
}

type Report = Awaited<ReturnType<typeof manage>>
function show(value: Report, options: Options, interactive: boolean) {
  if (options.json) return printJson(value)
  printLine(value.scope + ' · ' + value.root)
  if (!value.items.length) return printLine('No matching installations.')
  printLine(table(['HOST', 'PROGRAM', 'HOOKS / EXTENSION', 'MCP'], value.items.map(row => [
    row.host, row.program ? 'found' : 'missing',
    ...['activity', 'mcp'].map((role) => {
      const step = row.steps.find(s => s.role === role)
      if (!step) return '—'
      const state = step.status === 'configured' && step.mode ? step.mode : step.status
      if (step.change === 'none') return state
      const next = step.mode && ['add', 'update', 'repair'].includes(step.change) ? step.mode : step.change
      return step.status + ' → ' + next
    }),
  ])))
  if (value.action === 'ls') return
  for (const row of value.items) {
    for (const step of row.steps) {
      printLine(row.host + ' · ' + step.role + ' · ' + step.path)
      if (step.reason) printLine('  ' + step.reason)
      if (step.launch) printLine('  ' + JSON.stringify([step.launch.command, ...step.launch.args]))
      if (step.observed) printLine('  Retained events for this source and alias: ' + step.observed.count
        + (step.observed.latest ? ' · latest ' + step.observed.latest : ''))
      if (step.status === 'partial' || step.status === 'missing') printLine('  Preview harness repair in the same scope.')
      if (step.status === 'launcher-missing') printLine('  The installed CLI path is missing. Repair with a trusted TB executable.')
      if (step.status === 'label-mismatch') printLine('  Check .tbconfig and the host-approved history label.')
    }
  }
  if (value.blocked) return printLine('Blocked. No files changed. Review the conflicting entries.')
  if (value.action === 'doctor') return printLine('Checked local configuration. Review host trust prompts and check activity after restarting.')
  if (value.applied) return printLine('Applied. Restart the affected host and review any trust prompts.')
  if (!value.approval) return printLine('No changes needed.')
  if (value.action === 'install' && value.scope === 'global' && value.items.some(row =>
    row.steps.some(step => step.mode && step.mode !== 'announce-only' && step.change !== 'none'))) {
    printLine('Global hooks can record activity from every project used with the selected hosts.')
  }
  if (!interactive) printLine('Preview only. To apply, repeat without --dry-run and append --approve ' + value.approval)
}

async function change(action: Action, name: string | undefined, opts: Options) {
  if (opts.dryRun && opts.approve !== undefined) invalid('Use --dry-run or --approve, not both.')
  const report = await manage(action, name, opts)
  const interactive = !opts.dryRun && !opts.json && !!process.stdin.isTTY && !!process.stdout.isTTY
  show(report, opts, interactive)
  if (report.blocked || (action === 'doctor' && report.items.some(row => row.steps.some(step =>
    step.status !== 'unmanaged' && (!row.program || step.status !== 'configured'))))) {
    process.exitCode = 1
    return
  }
  if (!report.approval || !interactive) return
  const yes = await confirm({ message: 'Apply the displayed changes to these host settings?', initialValue: false })
  if (isCancel(yes) || !yes) return printLine('Cancelled. No files changed.')
  const done = await manage(action, name, { ...opts, approve: report.approval })
  if (done.applied) printLine('Applied. Restart the affected host and review any trust prompts.')
}

export function harnessCommand() {
  const group = new Command('harness')
    .description('Manage opt-in activity and workspace access for coding agents on this machine')
    .addHelpText('after', `
Examples:
  tb harness ls
  tb harness install --all --dry-run
  tb harness install --all --announce-only
  tb harness install codex --scope project --activity --mcp --project api
  tb harness doctor pi
  tb harness run pi --project api
  tb harness export --activity --mcp
  tb harness uninstall claude --activity
Use a trusted checkout and launcher. Global activity covers every project where the host runs these hooks.
Review project settings before committing them. Uninstall leaves activity data and other settings intact.`)
  const actions = {
    ls: 'Show detected programs and managed configuration',
    doctor: 'Check settings, drift, launchers and recent local observations',
    install: 'Preview and install selected features without replacing unrelated settings',
    repair: 'Restore missing owned entries, preserving unrelated changes',
    uninstall: 'Remove only the selected, verified TB settings',
  }
  for (const action of Object.keys(actions) as Action[]) {
    const cmd = group.command(action).description(actions[action])
      .argument('[host]', 'codex, claude, pi or agy')
      .option('--scope <scope>', 'global or project', 'global')
      .option('--json', 'Print the plan or status as JSON without prompting')
    if (action !== 'doctor' && action !== 'ls') {
      cmd.option('--all', 'Select all detected hosts or all managed hosts for removal and repair')
        .option('--dry-run', 'Preview only')
        .option('--approve <digest>', 'Apply only the matching preview')
      if (action === 'install') features(cmd)
      else cmd.option('--activity', 'Select only activity entries').option('--mcp', 'Select only the MCP entry')
    }
    cmd.action((host: string | undefined, opts: Options) => change(action, host, opts))
  }
  const run = group.command('run').description('Start one host with temporary native overrides. Pass host arguments after --')
    .argument('<host>', 'codex, claude, or pi (activity only)')
    .argument('[args...]', 'Native host arguments, forwarded without a shell')
    .option('--dry-run', 'Preview native overrides without launching the program')
    .option('--json', 'Print a dry run as JSON')
  features(run)
  run.action(async (host: string, args: string[], opts: Options) => {
    if (opts.dryRun) {
      const preview = temporary(host, opts, launcher(), args)
      printJson({ host: preview.host, program: preview.program, args: preview.args, temporaryExtension: !!preview.extension })
      return
    }
    process.exitCode = await runOnce(host, opts, args)
  })
  const external = group.command('export')
    .description('Emit a shell-free JSON contract for an external host adapter without writing settings')
    .option('--json', 'Machine-readable output')
  features(external)
  external.action((opts: Options) => {
    const { setup, roles } = select(opts, location({ scope: 'project' }))
    const tb = launcher()
    printJson({
      version: 1,
      ...(roles.includes('activity') && {
        activity: {
          ...invocation(tb, 'activity', 'generic', setup),
          stdin: setup.announceOnly ? { session_id: '<opaque-id>', hook_event_name: 'SessionStart' } : { session: '<opaque-id>', state: 'running' },
        },
      }),
      ...(roles.includes('mcp') && { mcpServers: { tb_workspace: invocation(tb, 'mcp', 'generic', setup) } }),
    })
  })
  return group
}
