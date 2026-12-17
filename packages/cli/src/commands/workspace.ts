import { stripVTControlCharacters } from 'node:util'
import { Command } from 'commander'
import { bindResources, canonicalUri, workspaceReader, workspaceSummary } from '../workspace/resources'
import { forgetWorkspace, loadWorkspace, removeWorkspace, type Workspace } from '../workspace/store'
import { parsePositiveInt, resolveTarget, withGlobalOpts } from '../args'
import { applyWorkspace, workspacePlan } from '../workspace/manifest'
import { showBrief, workspaceBrief } from '../workspace/brief'
import { deviceApiTarget } from '../pairingCredentials'
import { currentProfile, readConfig } from '../config'
import { materialLinksCommand } from './materialLinks'
import { initWorkspace } from '../workspace/starter'
import { projectOrigin } from '../project/address'
import { printJson, printLine } from '../output'
import { addTransferCommands } from './transfer'
import { factsCommand } from './facts'
import { CliError } from '../http'

function plain(text: string) {
  return stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}]/gu, c => c === '\n' || c === '\t' ? c : ' ')
}

function show(workspace: Workspace | undefined, json: boolean, inherited = false) {
  const summary = workspaceSummary(workspace)
  if (json) return printJson({ ...summary, root: workspace?.root, ...(inherited && { inherited, localCleared: true }) })
  if (inherited) printLine('Local binding removed. This directory now inherits the parent workspace shown below. Check the project URI before reading.')
  if (!workspace) return printLine('No resources bound here. Use tb workspace bind <project-name-or-uri> from the project root.')
  printLine('Local workspace: ' + plain(workspace.root))
  for (const item of summary.items) {
    printLine(`${item.project ? 'project' : item.kind}  ${item.uri}${item.path ? '  ' + plain(item.path) : ''}`)
  }
}

function savedLogin() {
  const profile = currentProfile(readConfig())
  return profile ? { baseUrl: projectOrigin(profile.baseUrl), sk: profile.sk } : {}
}

function pageOffset(value: string | undefined) {
  return value === undefined || value === '0' ? 0 : parsePositiveInt(value, '--offset')!
}

export function workspaceCommand() {
  const group = new Command('workspace')
    .description('Connect this local directory to existing resources for your current agent')
    .addHelpText('after', `
Start offline:
  tb workspace init manager
  cd manager
  node scripts/brief.mjs --demo
  tb workspace brief

After login, include tasks from this account across all projects:
  tb workspace brief --tasks
  tb workspace brief --work

From the project root:
  tb workspace bind bridge context://notes/plan.md skill://team/review
  tb workspace show --json
  tb workspace read src/main.ts
  tb workspace get context://notes/plan.md

One-time host configuration (use the same saved tb login for binding and this host):
  codex mcp add tb_workspace -- tb workspace mcp
  pi mcp add tb_workspace --exposure direct -- tb workspace mcp
Use your normal launcher, such as hc run --cwd <project> --bg pi.
These bindings grant no new permissions and never start an agent.`)

  addTransferCommands(group)
  group.addCommand(factsCommand())
  group.addCommand(materialLinksCommand())
  group.addCommand(withGlobalOpts(new Command('init'))
    .description('Create a new manager starter directory offline. Never changes host settings.')
    .argument('<directory>', 'New directory, or existing directory with --config-only')
    .option('--name <name>', 'Share an existing local activity label instead of generating a unique one')
    .option('--config-only', 'Write only a new .tbconfig in an existing directory')
    .action((directory, opts) => {
      const result = initWorkspace(directory, !!opts.configOnly, opts.name)
      if (opts.json) return printJson(result)
      printLine('Created ' + result.workspace + ' in ' + plain(result.root))
      printLine(opts.configOnly
        ? 'Edit .tbconfig, then run tb workspace plan from this directory.'
        : 'Open this directory with your agent or run node scripts/brief.mjs --demo there.')
    }))
  group.addCommand(withGlobalOpts(new Command('brief'))
    .description('Review local activity in this workspace. No network unless --tasks or --work is supplied.')
    .option('--tasks', 'Include delegated tasks across the current login, independent of the local workspace')
    .option('--journal', 'Include previously confirmed PR references for this Git checkout, offline')
    .option('--work', 'Include tracked goals across the current login and the top concern for each goal needing attention')
    .option('--pages <count>', 'With --tasks, read up to 1–10 pages of 100 per box (default 1)')
    .option('--counts-only', 'Omit names, identifiers, terminal hints and addresses')
    .action(async (opts) => {
      const pages = parsePositiveInt(opts.pages, '--pages') ?? 1
      if (pages > 10 || (opts.pages && !opts.tasks)) throw new CliError('Use --pages 1–10 with --tasks.', 'invalid_argument')
      const target = opts.tasks || opts.work ? deviceApiTarget(opts) : undefined
      const result = await workspaceBrief(target, pages, !!opts.countsOnly, { tasks: !!opts.tasks, work: !!opts.work, journal: !!opts.journal })
      if (opts.json) return printJson(result)
      showBrief(result)
    }))
  group.addCommand(withGlobalOpts(new Command('plan'))
    .description('Preview the nearest .tbconfig and local bindings offline. Does not bind or grant access.')
    .action((opts) => {
      const target = resolveTarget(opts)
      const plan = workspacePlan(target.sk && target.baseUrl ? deviceApiTarget(opts) : {})
      if (opts.json) return printJson(plan)
      printLine('Workspace ' + plan.workspace + ' · ' + plain(plan.root))
      printLine('Gateway: ' + (plan.gateway ?? 'not signed in'))
      if (plan.existingRoot) {
        printLine('Currently bound at ' + plain(plan.existingRoot))
        for (const uri of plan.existing) printLine('  ' + uri)
      }
      printLine('Requested by .tbconfig (unverified):')
      for (const uri of plan.resources) printLine('  ' + uri)
      if (plan.conflict) printLine('Local bindings conflict. Check tb workspace show before removing unwanted entries.')
      else if (!plan.resources.length) printLine('No resources requested. No changes needed.')
      else if (plan.approval) printLine('After review: tb workspace apply --approve ' + plan.approval)
      else printLine('Run tb login, then preview again to enable binding.')
    }))
  group.addCommand(withGlobalOpts(new Command('apply'))
    .description('Discover and bind all reviewed resources at the .tbconfig root without granting access')
    .requiredOption('--approve <fingerprint>', 'Exact value from tb workspace plan after checking identity, directory and resources')
    .action(async (opts) => {
      show(await applyWorkspace(deviceApiTarget(opts), opts.approve), opts.json)
    }))
  group.addCommand(withGlobalOpts(new Command('bind'))
    .description('Associate project names or resource URIs with this directory. A batch is saved together.')
    .argument('<resources...>', 'Project name or full resource URI')
    .option('--path <node>', 'Choose a specific registered path for a single ambiguous URI')
    .action(async (resources: string[], opts) => {
      show(await bindResources(deviceApiTarget(opts), resources, opts.path), opts.json)
    }))
  group.addCommand(withGlobalOpts(new Command('show'))
    .description('Show local bindings for the nearest workspace. No network request.')
    .action((opts) => {
      show(loadWorkspace(deviceApiTarget(opts)), opts.json)
    }))
  group.addCommand(withGlobalOpts(new Command('unbind'))
    .description('Remove one local binding or clear this root with --all. Does not revoke remote grants.')
    .argument('[uri]', 'Exact URI from workspace show')
    .option('--all', 'Remove all local bindings at this root')
    .option('--forget-local', 'Recover after losing the original login. Requires --all and the same physical root.')
    .action((uri, opts) => {
      if ((uri !== undefined) === Boolean(opts.all)) throw new CliError('Specify one URI or --all.', 'invalid_argument')
      if (opts.forgetLocal) {
        if (!opts.all) throw new CliError('--forget-local requires --all.', 'invalid_argument')
        forgetWorkspace()
        return opts.json ? printJson({ localCleared: true }) : printLine('Local binding removed. Check tb workspace show for inherited bindings.')
      }
      const target = deviceApiTarget(opts)
      const local = removeWorkspace(target, uri === undefined ? undefined : canonicalUri(uri))
      const effective = local ?? loadWorkspace(target)
      show(effective, opts.json, !local && !!effective)
    }))
  group.addCommand(withGlobalOpts(new Command('get'))
    .description('Read a bound Context entry, Skill, tool contract or public resource details')
    .argument('<uri>', 'Exact URI from workspace show')
    .action(async (uri, opts) => {
      const result = await workspaceReader(() => deviceApiTarget(opts)).get(uri)
      if (opts.json) printJson(result)
      else if ('content' in result) printLine(plain(result.content).replace(/\n$/, ''))
      else printJson(result)
    }))
  group.addCommand(withGlobalOpts(new Command('read'))
    .description('Read one live remote project file')
    .argument('<path>', 'Relative path in the shared project')
    .option('--project <uri>', 'Select an exact device project when several are bound')
    .option('--limit <n>', 'Maximum lines (1–500)')
    .option('--offset <n>', 'One-based starting line')
    .option('--if-version <version>', 'Reject a changed file when continuing a read')
    .action(async (path, opts) => {
      const limit = parsePositiveInt(opts.limit, '--limit')
      if (limit && limit > 500) throw new CliError('--limit must be between 1 and 500.', 'invalid_argument')
      const offset = parsePositiveInt(opts.offset, '--offset')
      const range = limit || offset ? { offset: offset ?? 1, limit: limit ?? 200 } : undefined
      const reader = workspaceReader(() => deviceApiTarget(opts))
      const result = await reader.project(opts.project, project => project.read(path, range))
      if (opts.ifVersion !== undefined && opts.ifVersion !== result.version) {
        throw new CliError('File changed. Read again from line 1.', 'conflict')
      }
      if (opts.json) return printJson(result)
      printLine(plain(result.content).replace(/\n$/, ''))
      if (result.nextOffset) printLine(`[Continue with --offset ${result.nextOffset}. Use --json for the file version.]`)
    }))
  group.addCommand(withGlobalOpts(new Command('ls'))
    .description('List a live remote project directory')
    .argument('[path]', 'Relative path in the shared project')
    .option('--project <uri>', 'Select an exact device project when several are bound')
    .option('--limit <n>', 'Maximum entries (1–500)')
    .option('--offset <n>', 'Zero-based entry offset')
    .option('--listing-version <hash>', 'Directory version from the first page, required to continue')
    .action(async (path, opts) => {
      const limit = parsePositiveInt(opts.limit, '--limit')
      if (limit && limit > 500) throw new CliError('--limit must be between 1 and 500.', 'invalid_argument')
      const offset = pageOffset(opts.offset)
      if (offset && !opts.listingVersion) throw new CliError('Continue with --listing-version from the first page.', 'invalid_argument')
      const reader = workspaceReader(() => deviceApiTarget(opts))
      const result = await reader.project(opts.project, project =>
        project.list(path ?? '.', { limit, offset, listingVersion: opts.listingVersion }))
      if (opts.json) return printJson(result)
      for (const e of result.entries) printLine(plain(e.name) + (e.kind === 'directory' ? '/' : ''))
      if (result.nextOffset && result.listingVersion) {
        printLine(`[Continue with --offset ${result.nextOffset} --listing-version ${result.listingVersion}.]`)
      } else if (result.truncated) printLine('[Partial directory listing. Device limit reached.]')
    }))
  group.addCommand(withGlobalOpts(new Command('grep'))
    .description('Search text in the live remote project')
    .argument('<pattern>').argument('[path]')
    .option('--project <uri>', 'Select an exact device project when several are bound')
    .option('--literal', 'Match literal text')
    .option('--ignore-case', 'Match case-insensitively')
    .option('--limit <n>', 'Maximum matches (1–200)')
    .option('--offset <n>', 'Zero-based match offset')
    .option('--glob <pattern>', 'Restrict matching paths')
    .action(async (pattern, path, opts) => {
      const limit = parsePositiveInt(opts.limit, '--limit')
      if (limit && limit > 200) throw new CliError('--limit must be between 1 and 200.', 'invalid_argument')
      const result = await workspaceReader(() => deviceApiTarget(opts)).project(opts.project, project =>
        project.grep(pattern, path ?? '.', { limit, offset: pageOffset(opts.offset), glob: opts.glob, literal: opts.literal, ignoreCase: opts.ignoreCase }))
      if (opts.json) return printJson(result)
      for (const m of result.matches) printLine(plain(`${m.path}:${m.line}: ${m.text}`))
      if (result.nextOffset) printLine(`[Continue with --offset ${result.nextOffset}.]`)
      else if (result.truncated) printLine('[Partial search. Narrow the path or glob.]')
    }))
  group.addCommand(withGlobalOpts(new Command('mcp'))
    .description('Expose the current workspace through stdio. Extra read-only capabilities require explicit flags.')
    .option('--facts', 'Expose factual observations for the starting workspace label')
    .option('--history <workspace>', 'Read local activity history only for the named workspace matching .tbconfig')
    .option('--history-context', 'With --history, allow single-session excerpts and file names')
    .option('--work', 'With --facts, include every tracked goal across the current saved login')
    .option('--tasks', 'With --facts, include task metadata across the current saved login')
    .option('--journal', 'With --facts, include locally confirmed PR references for this checkout')
    .option('--tools', 'Include read-only calls to explicitly approved commands')
    .option('--materials', 'Include references and verified reads of exact bound Context entries')
    .action(async (opts) => {
      if (process.stdin.isTTY || opts.json || opts.sk || opts.baseUrl || opts.timeout) {
        throw new CliError('Use tb workspace mcp from a stdio host without global flags. Configure tb login first.', 'invalid_argument')
      }
      if (!opts.facts && (opts.work || opts.tasks || opts.journal)) {
        throw new CliError('Use --facts to select observation sources.', 'invalid_argument')
      }
      if (opts.history === '' || (opts.historyContext && !opts.history)) {
        throw new CliError('Use --history <workspace> to select an explicit activity label.', 'invalid_argument')
      }
      const activity = opts.history
        ? (await import('../workspace/factsMcp')).activityReader(opts.history, !!opts.historyContext)
        : undefined
      const facts = opts.facts
        ? await (await import('../workspace/factsMcp')).factsReader(savedLogin, { tasks: opts.tasks, work: opts.work, journal: opts.journal })
        : undefined
      const { serveWorkspace } = await import('../workspace/mcp')
      serveWorkspace(workspaceReader(savedLogin), { activity, facts, tools: !!opts.tools, materials: !!opts.materials })
    }))
  return group
}
