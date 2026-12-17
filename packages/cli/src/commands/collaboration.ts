import { type AgentProfile, type AgentTask, parseAgentTarget, type TaskCreateInput, type TaskReviewResult } from '@tool-bridge/sdk/client'
import { taskMaterialsSchema } from '@tool-bridge/core/protocol'
import { stripVTControlCharacters } from 'node:util'
import { Command, Option } from 'commander'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import { closeSession, isAgentSessionFile, openSession, readSessionProof, renewSession, withSession } from '../agentSession'
import { parsePageOpts, parsePositiveInt, withGlobalOpts, withPageOpts } from '../args'
import { openTaskProject, projectPath, reviewRequest } from '../project/client'
import { CliError, type Target, withClient } from '../http'
import { printJson, printLine, table } from '../output'
import { deviceApiTarget } from '../pairingCredentials'
import { startCodexReview } from '../project/codex'
import { resolveProject, startPi } from './project'
import { readStdinRaw } from '../stdin'
import { watchCommand } from './watch'

const sessionHelp = 'Private file for this window in a 0700 directory (or TB_AGENT_SESSION_FILE)'
const materialsHelp = 'Share one reference from tb workspace material <uri> --json or an array of 1–8 with both participants (JSON file or - for stdin)'
const pageLimit = 100

function plain(s: string) {
  return stripVTControlCharacters(s).replace(/[\p{Cc}\p{Cf}]/gu, c => c === '\n' ? c : ' ')
}

function cell(s: string) {
  return plain(s).replace(/\s+/g, ' ')
}

function showAgent(agent: AgentProfile) {
  printLine(`${agent.uri}  ${agent.presence}  ${cell(agent.description)}`.trim())
  printLine(`  Agent ID: ${agent.id}  Recipient key ID: ${agent.keyId}`)
  for (const s of agent.sessions) printLine(`  ${s.uri}  expires ${s.expiresAt}`)
}

function showProject(project: NonNullable<AgentTask['project']>) {
  printLine(`Project: ${project.uri}  (${project.files} text files, ${project.bytes} bytes)`)
  printLine(`Revision: ${project.revision}`)
}

function showTask(task: AgentTask, json: boolean) {
  if (json) return printJson(task)
  printLine(`${task.id}  ${task.state}  → ${task.to}`)
  printLine(`Request ID: ${task.requestId}`)
  printLine(`From key: ${task.senderId}  To agent: ${task.recipientId}`)
  printLine(`Updated: ${task.updatedAt}  Expires: ${task.expiresAt}`)
  if (task.claimantId) printLine(`Claimed by session: ${task.claimantId}`)
  if (task.project) {
    showProject(task.project)
    if (task.state === 'claimed') printLine(`Read-only review: tb task open ${task.id} (Pi, or add --codex) or tb task ls-files ${task.id}`)
  }
  if (task.reference && task.version) printLine(`Reference: ${cell(task.reference)} @ ${cell(task.version)}`)
  for (const ref of task.inputs ?? []) printLine(`Input: ${cell(ref.uri)} @ ${cell(ref.version)}`)
  printLine(`Instruction: ${plain(task.instruction)}`)
  if (task.report) printLine(`Report: ${plain(task.report)}`)
  for (const ref of task.artifacts ?? []) printLine(`Artifact: ${cell(ref.uri)} @ ${cell(ref.version)}`)
  if (task.state === 'needs_review') printLine('Check what the original session already did before proceeding.')
}

function showSession(session: Awaited<ReturnType<typeof openSession>>, json: boolean) {
  if (json) return printJson(session)
  printLine(`${session.uri}  expires ${session.expiresAt}`)
  printLine('Keep this window’s session file private. Use tb agent heartbeat before expiry.')
}

export function agentCommand() {
  const group = new Command('agent')
    .description('Register a receiving agent and manage one private session per window')
  group.addCommand(watchCommand())
  group.addCommand(withGlobalOpts(new Command('register'))
    .description('Register a name for this login (requires register on system/agent/<name>)')
    .argument('<name>', 'Lowercase agent name, e.g. reviewer')
    .option('--description <text>', 'Describe what this agent can receive (up to 200 characters)')
    .action(async (name, opts) => {
      const target = deviceApiTarget(opts)
      const agent = await withClient(target, client => client.agents.register({ name, description: opts.description }))
      if (opts.json) printJson(agent)
      else showAgent(agent)
    }))
  group.addCommand(withPageOpts(withGlobalOpts(new Command('ls')), pageLimit)
    .description('List visible agents and the session addresses that can receive tasks')
    .option('--name <name>', 'Exact registered agent name')
    .action(async (opts) => {
      if (opts.name !== undefined && opts.cursor !== undefined) throw new CliError('Use --name or --cursor, not both.', 'invalid_argument')
      const input = { ...parsePageOpts(opts, pageLimit), name: opts.name }
      const page = await withClient(deviceApiTarget(opts), client => client.agents.list(input))
      if (opts.json) return printJson(page)
      page.items.forEach(showAgent)
      if (!page.items.length) printLine('No visible agents on this page.')
      if (page.cursor) printLine(`next cursor: ${cell(page.cursor)}`)
    }))
  group.addCommand(withGlobalOpts(new Command('open'))
    .description('Open a receiving session and save its proof in a new 0600 file. Does not start a worker.')
    .argument('<name>', 'Registered agent name')
    .option('--session-file <file>', sessionHelp)
    .action(async (name, opts) => {
      showSession(await openSession(deviceApiTarget(opts), opts.sessionFile, name), opts.json)
    }))
  group.addCommand(withGlobalOpts(new Command('heartbeat'))
    .description('Renew the active session in this window before expiry')
    .option('--session-file <file>', sessionHelp)
    .action(async (opts) => {
      showSession(await renewSession(deviceApiTarget(opts), opts.sessionFile), opts.json)
    }))
  group.addCommand(withGlobalOpts(new Command('close'))
    .description('Close this window and remove its session file after confirmation. Finish claimed tasks first.')
    .option('--session-file <file>', sessionHelp)
    .action(async (opts) => {
      const result = await closeSession(deviceApiTarget(opts), opts.sessionFile)
      if (opts.json) printJson(result)
      else printLine('Session closed.')
    }))
  return group
}

async function taskText(kind: 'instruction' | 'report', inline: string | undefined, file: string | undefined, target: Target) {
  if ((inline === undefined) === (file === undefined)) {
    throw new CliError(`Supply exactly one ${kind} or --${kind}-file.`, 'invalid_argument')
  }
  let text = inline
  if (file !== undefined) {
    try {
      text = file === '-' ? await readStdinRaw() : await readFile(file, 'utf8')
    } catch {
      throw new CliError(`Cannot read --${kind}-file.`, 'invalid_argument')
    }
  }
  const limit = kind === 'instruction' ? 4000 : 8000
  if (!text?.trim() || text.length > limit || text.includes('\0')) {
    throw new CliError(`Expected a nonempty ${kind} of up to ${limit} characters.`, 'invalid_argument')
  }
  if (isAgentSessionFile(text) || (target.sk && text.includes(target.sk))) {
    throw new CliError('Do not send credentials in a task.', 'invalid_argument')
  }
  return text
}

async function taskMaterials(kind: 'inputs' | 'artifacts', file: string | undefined, textFile: string | undefined, target: Target) {
  if (file === undefined) return
  if (file === '-' && textFile === '-') throw new CliError('Only one file can use stdin.', 'invalid_argument')
  let value: unknown
  try {
    const raw = file === '-' ? await readStdinRaw() : new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file))
    value = JSON.parse(raw)
  } catch {
    throw new CliError(`Cannot read --${kind} as UTF-8 JSON.`, 'invalid_argument')
  }
  const parsed = taskMaterialsSchema.safeParse(Array.isArray(value) ? value : [value])
  if (!parsed.success) {
    throw new CliError(`Expected --${kind} to contain one Context reference or an array of 1–8 distinct references.`, 'invalid_argument')
  }
  if (target.sk && JSON.stringify(parsed.data).includes(target.sk)) {
    throw new CliError('Do not send credentials in a task.', 'invalid_argument')
  }
  return parsed.data
}

async function delegate(target: Target, input: TaskCreateInput) {
  try {
    return await withClient(target, client => client.tasks.create(input))
  } catch (error) {
    // A lost receipt may represent a persisted task. Never generate a second
    // request ID as part of recovery, even for a retryable transport error.
    if (error instanceof CliError) {
      error.requestId = input.requestId
      error.hint = `Check tb task ls --box sent --json for request ${input.requestId}. To recover, reuse --request-id ${input.requestId} with the same inputs and login.`
    }
    throw error
  }
}

export function delegateCommand() {
  return withGlobalOpts(new Command('delegate'))
    .description('Send work to an agent or a specific window. This never grants resource access.')
    .argument('<to>', 'agent://<name> or session://<name>/<session-id>')
    .argument('[instruction]', 'Task instructions (up to 4000 characters)')
    .option('--instruction-file <file>', 'Read UTF-8 instructions from a file or - for stdin instead of [instruction]')
    .option('--request-id <uuid>', 'Reuse this ID and identical inputs after a lost receipt (default: new UUID)')
    .option('--project <name-or-URI>', 'Verify the current visible text of a shared project at creation, claim, read and completion')
    .option('--inputs <file>', materialsHelp)
    .option('--reference <uri>', 'Resource URI to describe the work, requires --revision')
    .option('--revision <value>', 'Version of the referenced material, requires --reference')
    .addHelpText('after', `
Examples:
  tb delegate agent://reviewer "Review this change" --project bridge
  tb delegate agent://reviewer "Review these requirements" --project bridge --inputs requirements.json
  tb delegate agent://reviewer "Review this change" --reference context://bridge --revision a1b2c3
  tb delegate agent://reviewer --instruction-file review.md --json
  tb task ls --box sent`)
    .action(async (to, message, opts) => {
      const target = deviceApiTarget(opts)
      parseAgentTarget(to)
      if ((opts.project !== undefined || opts.inputs !== undefined) && (opts.reference !== undefined || opts.revision !== undefined)) {
        throw new CliError('Omit --reference and --revision when using --project or --inputs.', 'invalid_argument')
      }
      if ((opts.reference === undefined) !== (opts.revision === undefined)) {
        throw new CliError('Supply --reference and --revision together.', 'invalid_argument')
      }
      const requestId = opts.requestId?.toLowerCase() ?? randomUUID()
      if (!z.uuid().safeParse(requestId).success) throw new CliError('--request-id must be a UUID.', 'invalid_argument')
      const inputs = await taskMaterials('inputs', opts.inputs, opts.instructionFile, target)
      const instruction = await taskText('instruction', message, opts.instructionFile, target)
      const project = opts.project === undefined ? undefined : (await resolveProject(target, opts.project)).replace(/^device\//, 'device://')
      const task = await delegate(target, { to, requestId, instruction, project, inputs, reference: opts.reference, version: opts.revision })
      showTask(task, opts.json)
    })
}

function showReview(result: TaskReviewResult, json: boolean) {
  if (json) return printJson(result)
  if (result.action === 'check') return showProject(result.project)
  if (result.action === 'read') return printLine(plain(result.content).replace(/\n$/, ''))
  if (result.action === 'list') {
    for (const item of result.entries) printLine(cell(item.name) + (item.kind === 'directory' ? '/' : ''))
  } else {
    for (const match of result.matches) printLine(`${cell(match.path)}:${match.line}: ${plain(match.text)}`)
  }
  if (result.nextOffset !== undefined) printLine(`[Next page: repeat with --offset ${result.nextOffset}]`)
  else if (result.truncated) printLine('[Partial result. Read matching files for full lines.]')
}

function reviewPage(opts: { limit?: string, offset?: string }, max: number) {
  const offset = Number(opts.offset ?? 0)
  if ((opts.offset !== undefined && !/^\d+$/.test(opts.offset)) || !Number.isSafeInteger(offset)) {
    throw new CliError('--offset must be a nonnegative integer.', 'invalid_argument')
  }
  const limit = parsePositiveInt(opts.limit, '--limit')
  if (limit && limit > max) throw new CliError(`--limit must be between 1 and ${max}.`, 'invalid_argument')
  return { offset, limit }
}

function addReviewCommands(group: Command) {
  function command(name: string, description: string) {
    return withGlobalOpts(new Command(name)).description(description)
      .argument('<id>', 'Claimed project task ID')
      .option('--session-file <file>', sessionHelp)
  }
  async function windowFor(id: string, opts: Parameters<typeof deviceApiTarget>[0] & { sessionFile?: string }) {
    const target = deviceApiTarget(opts)
    const session = await readSessionProof(target, opts.sessionFile)
    return { target, input: { id, session } }
  }
  group.addCommand(command('check', 'Verify the claimed project and show its text revision')
    .action(async (id, opts) => {
      const { target, input } = await windowFor(id, opts)
      showReview(await reviewRequest(target, { ...input, action: 'check' }), opts.json)
    }))
  group.addCommand(command('mcp', 'Serve only this claimed review over MCP stdio (ls, read and grep)')
    .action(async (id, opts) => {
      if (opts.json || process.stdin.isTTY) throw new CliError('Use task mcp with a stdio host. For a terminal use task open.', 'invalid_argument')
      const { target, input } = await windowFor(id, opts)
      const project = await openTaskProject(target, input)
      const { serveReview } = await import('../project/reviewMcp')
      serveReview(project)
    }))
  group.addCommand(command('open', 'Open a claimed review in Pi or Codex with read, ls and grep')
    .option('--codex', 'Start Codex CLI with a temporary tb_review stdio server. Requires tb login.')
    .option('--check', 'Verify the project and check Pi startup or Codex configuration without a model turn')
    .action(async (id, opts) => {
      if (!opts.check && (opts.json || !process.stdin.isTTY || !process.stdout.isTTY)) {
        throw new CliError('Interactive review needs a terminal. Use --check for an unattended test.')
      }
      const { target, input } = await windowFor(id, opts)
      const { project } = await reviewRequest(target, { ...input, action: 'check' })
      if (opts.codex) {
        await startCodexReview(target, id, opts.sessionFile ?? process.env.TB_AGENT_SESSION_FILE!, !!opts.check)
      } else {
        await startPi(projectPath(project.uri), target, { review: { ...input, revision: project.revision } }, !!opts.check)
      }
      if (opts.check) {
        if (opts.json) printJson({ ok: true, project })
        else if (opts.codex) printLine(`Codex configuration checked for ${project.uri} @ ${project.revision}`)
        else printLine(`Pi read-only tools ready: ${project.uri} @ ${project.revision}`)
      }
    }))
  group.addCommand(command('ls-files', 'List the visible files and directories in a verified review')
    .argument('[path]', 'Project-relative directory (default: root)')
    .option('--limit <n>', 'Maximum entries (1–500)')
    .option('--offset <n>', 'Zero-based entry offset (default: 0). Continue with nextOffset.')
    .action(async (id, path, opts) => {
      const page = reviewPage(opts, 500)
      const { target, input } = await windowFor(id, opts)
      showReview(await reviewRequest(target, { ...input, action: 'list', path, ...page }), opts.json)
    }))
  group.addCommand(command('read', 'Read a verified text file')
    .argument('<path>', 'Project-relative file')
    .action(async (id, path, opts) => {
      const { target, input } = await windowFor(id, opts)
      showReview(await reviewRequest(target, { ...input, action: 'read', path }), opts.json)
    }))
  group.addCommand(command('grep', 'Search verified project text')
    .argument('<pattern>', 'Search expression')
    .argument('[path]', 'Project-relative directory (default: root)')
    .option('--literal', 'Treat the pattern as literal text')
    .option('--ignore-case', 'Match case-insensitively')
    .option('--limit <n>', 'Maximum matches (1–200)')
    .option('--offset <n>', 'Zero-based match offset (default: 0). Continue with nextOffset.')
    .option('--glob <pattern>', 'Restrict matching paths')
    .action(async (id, pattern, path, opts) => {
      const page = reviewPage(opts, 200)
      const { target, input } = await windowFor(id, opts)
      showReview(await reviewRequest(target, {
        ...input, action: 'grep', pattern, path, ...page, glob: opts.glob,
        literal: opts.literal, ignoreCase: opts.ignoreCase,
      }), opts.json)
    }))
}

export function taskCommand() {
  const group = new Command('task').description('Inspect, claim and finish delegated tasks')
  addReviewCommands(group)
  group.addCommand(withPageOpts(withGlobalOpts(new Command('ls')), pageLimit)
    .description('List tasks received by this login or sent from it')
    .addOption(new Option('--box <box>', 'Task mailbox').choices(['inbox', 'sent'] as const).default('inbox' as const))
    .action(async (opts) => {
      const input = { ...parsePageOpts(opts, pageLimit), box: opts.box }
      const page = await withClient(deviceApiTarget(opts), client => client.tasks.list(input))
      if (opts.json) return printJson(page)
      if (page.items.length) {
        printLine(table(['TASK ID', 'STATE', 'TO', 'INSTRUCTION'], page.items.map(task =>
          [task.id, task.state, task.to, cell(task.instruction).slice(0, 60)])))
        printLine('Use tb task get <id> for the full instruction and report.')
      } else printLine('No tasks on this page.')
      if (page.cursor) printLine(`next cursor: ${cell(page.cursor)}`)
    }))
  for (const action of ['get', 'cancel'] as const) {
    group.addCommand(withGlobalOpts(new Command(action))
      .description(action === 'get' ? 'Inspect a task and its report' : 'Cancel a pending task as its sender')
      .argument('<id>', 'Task ID')
      .action(async (id, opts) => {
        const task = await withClient(deviceApiTarget(opts), client => client.tasks[action]({ id }))
        showTask(task, opts.json)
      }))
  }
  group.addCommand(withGlobalOpts(new Command('claim'))
    .description('Claim a pending task for this window. Check the referenced revision and access before working.')
    .argument('<id>', 'Task ID')
    .option('--session-file <file>', sessionHelp)
    .action(async (id, opts) => {
      const target = deviceApiTarget(opts)
      const task = await withSession(target, opts.sessionFile, session =>
        withClient(target, client => client.tasks.claim({ id, session })))
      showTask(task, opts.json)
    }))
  for (const action of ['complete', 'decline'] as const) {
    const command = withGlobalOpts(new Command(action))
      .description(action === 'complete' ? 'Submit a report from the claiming window' : 'Decline from the claiming window with a reason')
      .argument('<id>', 'Claimed task ID')
      .argument('[report]', 'Report or reason (up to 8000 characters)')
      .option('--report-file <file>', 'Read UTF-8 text from a file or - for stdin instead of [report]')
      .option('--session-file <file>', sessionHelp)
    const completion = action === 'complete' ? command.option('--artifacts <file>', materialsHelp) : undefined
    group.addCommand(command.action(async (id, message, opts) => {
      const target = deviceApiTarget(opts)
      const artifacts = await taskMaterials('artifacts', completion?.opts().artifacts, opts.reportFile, target)
      const report = await taskText('report', message, opts.reportFile, target)
      const task = await withSession(target, opts.sessionFile, (session) => {
        if (report.includes(session.token) || (artifacts && JSON.stringify(artifacts).includes(session.token))) {
          throw new CliError('Do not send credentials in a task.', 'invalid_argument')
        }
        return withClient(target, client => action === 'complete'
          ? client.tasks.complete({ id, report, session, artifacts })
          : client.tasks.decline({ id, report, session }))
      })
      showTask(task, opts.json)
    }))
  }
  return group
}
