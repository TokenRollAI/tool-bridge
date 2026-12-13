import {
  createBashTool, createEditTool, createFindTool, createGrepTool, createLsTool,
  createPowerShellTool, createReadTool, createWriteTool, truncateHead, truncateTail,
} from '@earendil-works/pi-coding-agent'
import { writeSync } from 'node:fs'
import type { ProjectClient } from './client'
import { renderReviewRows } from './reviewOutput'

type NativeTool = ReturnType<typeof createReadTool>

interface Session {
  shutdown(): void
  ui: {
    notify(message: string, level: 'error' | 'info'): void
    setStatus(key: string, value: string): void
  }
}

interface Pi {
  getActiveTools(): string[]
  getAllTools(): { description: string, name: string, sourceInfo: { source: string } }[]
  on(event: 'session_start', handler: (event: unknown, ctx: Session) => Promise<void>): void
  on(event: 'session_shutdown', handler: (event: { reason: string }, ctx: Session) => void): void
  on(event: 'session_before_switch' | 'session_before_fork', handler: (event: unknown, ctx: Session) => { cancel: boolean }): void
  on(event: 'user_bash', handler: (event: { command: string }) => Promise<unknown>): void
  on(event: 'tool_call', handler: (event: { toolName: string }) => unknown): void
  on(event: 'before_agent_start', handler: (event: { systemPrompt: string }) => unknown): void
  registerTool(tool: NativeTool & {
    description: string
    execute: (id: string, input: never, signal?: AbortSignal) => Promise<unknown>
    executionMode?: 'sequential'
    exposure?: 'hidden'
    label: string
  }): void
  setActiveTools(names: string[]): void
}

function pathOf(path: string): string {
  if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || path.includes('\\') || path.split('/').includes('..')) {
    throw new Error('Use a project-relative path, e.g. src/main.ts')
  }
  return path.split('/').filter(part => part && part !== '.').join('/') || '.'
}

function positive(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('Offset and limit must be positive integers')
  return value
}

function textResult(text: string, details?: unknown) {
  return { content: [{ type: 'text', text }], details }
}

function listing(text: string, partial: boolean, empty: string) {
  const head = truncateHead(text)
  if (head.truncated || partial) return textResult(`${head.content}\n[Partial result. Narrow the path or search.]`)
  return textResult(text || empty)
}

// Pi keeps the native parameter names. Only task launches need an offset
// for directory entries and search results. Authorization comes from the
// descriptor and the gateway, never from this schema hint.
function reviewPaging(tool: NativeTool) {
  if (process.env.TB_PROJECT_REVIEW !== '1') return tool
  const shape = tool.parameters as { properties: Record<string, unknown> }
  return {
    ...tool,
    parameters: {
      ...shape,
      properties: {
        ...shape.properties,
        offset: { type: 'integer', minimum: 0, description: 'Zero-based result offset. Use the continuation returned by this tool.' },
      },
    },
  }
}

function reportStartup(message: 'ready' | 'failed'): void {
  if (process.env.TB_PROJECT_READY_FD !== '3') return
  delete process.env.TB_PROJECT_READY_FD
  writeSync(3, message + '\n')
}

/**
 * Keep Pi's native argument schemas and edit normalization only. Its built-in
 * read probes local filename variants, grep spawns local rg, and the standard
 * bash accumulator spills output to a local file. None are safe fallbacks.
 */
export default function projectPi(pi: Pi, open: () => Promise<ProjectClient> = async () => (await import('./client')).openProjectFromEnv()) {
  let bound: ProjectClient | undefined
  const versions = new Map<string, string>()
  const enabled = new Set<string>()
  const marker = '[Tool Bridge remote] '
  const cwd = '.'
  function client() {
    if (!bound) throw new Error('Remote project unavailable. Reopen it with tb project open.')
    return bound
  }

  function register<T>(tool: NativeTool, description: string, run?: (project: ProjectClient, input: T) => Promise<unknown>) {
    pi.registerTool({
      name: tool.name,
      label: `Remote · ${tool.name}`,
      description: marker + description,
      parameters: tool.parameters,
      prepareArguments: tool.prepareArguments,
      ...(run ? {} : { exposure: 'hidden' as const }),
      ...(['edit', 'bash'].includes(tool.name) ? { executionMode: 'sequential' as const } : {}),
      async execute(_id, input, signal) {
        signal?.throwIfAborted()
        if (!run || !enabled.has(tool.name)) throw new Error(`${tool.name} is disabled for this remote project`)
        return run(client(), input)
      },
    })
  }

  function disable() {
    bound = undefined
    versions.clear()
    enabled.clear()
  }

  async function runCommand(project: ProjectClient, command: string) {
    const approved = project.info.commands.find(value => value === command)
    if (!approved) {
      throw new Error(`Command not allowed. Available remote commands: ${project.info.commands.join(', ') || 'none'}`)
    }
    const result = await project.run(approved)
    const combined = [result.stdout, result.stderr].filter(Boolean).join('\n')
    const tail = truncateTail(combined)
    const truncated = result.stdoutTruncated || result.stderrTruncated || tail.truncated
    const output = [
      tail.content,
      ...(truncated ? ['[Remote output truncated]'] : []),
      ...(result.outcome === 'exited' ? [] : [`[Remote command ${result.outcome}]`]),
    ].filter(Boolean).join('\n')
    const exitCode = result.outcome === 'exited' ? result.exitCode : result.exitCode || 1
    return { output, exitCode, cancelled: false, truncated }
  }

  type FileInput = { limit?: number, offset?: number, path: string }
  register<FileInput>(createReadTool(cwd), 'Read a project-relative UTF-8 file. Offset is 1-based.', async (project, input) => {
    const path = pathOf(input.path)
    const start = positive(input.offset ?? 1) - 1
    const limit = positive(input.limit ?? 2000)
    const { content, version } = await project.read(path)
    if (start && versions.has(path) && versions.get(path) !== version) {
      versions.delete(path)
      throw new Error('File changed during range read. Read again starting at offset=1.')
    }
    const lines = content.split('\n')
    if (start >= lines.length) throw new Error(`Offset beyond end of file (${lines.length} lines)`)
    const selected = lines.slice(start, start + limit)
    const head = truncateHead(selected.join('\n'))
    if (head.firstLineExceedsLimit) throw new Error('Line too long to show. Narrow the search using grep.')
    const next = start + (head.truncated ? head.outputLines : selected.length)
    const suffix = next < lines.length ? `\n\n[${lines.length} lines total. Use offset=${next + 1} to continue.]` : ''
    versions.set(path, version)
    return textResult(head.content + suffix, { version })
  })

  type EditInput = { edits: { newText: string, oldText: string }[], path: string }
  register<EditInput>(createEditTool(cwd), 'Read first, then replace unique, non-overlapping text in one existing file.', async (project, input) => {
    const path = pathOf(input.path)
    const version = versions.get(path)
    if (!version) throw new Error(`Read ${path} before editing it`)
    versions.delete(path)
    const updated = await project.edit(path, version, input.edits)
    versions.set(path, updated.version)
    return textResult(`Edited ${path} on the remote device.`, { version: updated.version })
  })

  register<{ limit?: number, offset?: number, path?: string }>(reviewPaging(createLsTool(cwd)), 'List a project-relative directory.', async (project, input) => {
    const limit = positive(input.limit ?? 500)
    const path = pathOf(input.path ?? '.')
    const offset = input.offset ?? 0
    if (!project.review && input.offset !== undefined) throw new Error('Paging requires a verified project review')
    const { entries, truncated, nextOffset } = project.review
      ? await project.list(path, { limit, offset })
      : await project.list(path)
    const lines = entries.slice(0, limit).map(e => e.kind === 'directory' ? e.name + '/' : e.name)
    if (project.review) return textResult(renderReviewRows(lines, '(empty directory)', offset, nextOffset !== undefined))
    return listing(lines.join('\n'), truncated || entries.length > limit, '(empty directory)')
  })

  type GrepInput = { context?: number, glob?: string, ignoreCase?: boolean, limit?: number, literal?: boolean, offset?: number, path?: string, pattern: string }
  register<GrepInput>(reviewPaging(createGrepTool(cwd)), 'Search remote file content. Use read for surrounding lines.', async (project, input) => {
    const { pattern, path = '.', context = 0, glob, literal, ignoreCase, limit } = input
    if (context !== 0) throw new Error('Remote grep does not support context lines. Use read with offset and limit.')
    const offset = input.offset ?? 0
    if (!project.review && input.offset !== undefined) throw new Error('Paging requires a verified project review')
    const { matches, truncated, nextOffset } = await project.grep(pattern, pathOf(path), {
      glob, literal, ignoreCase, limit, ...(project.review && { offset }),
    })
    const rows = matches.map(m => `${m.path}:${m.line}: ${m.text}`)
    if (project.review) return textResult(renderReviewRows(rows, 'No matches found', offset, nextOffset !== undefined, truncated))
    return listing(rows.join('\n'), truncated, 'No matches found')
  })

  register<{ command: string, timeout?: number }>(createBashTool(cwd), 'Run an exact approved remote project command. No local shell.', async (project, input) => {
    if (input.timeout !== undefined) throw new Error('Remote command timeouts are set by the device. Omit timeout.')
    const { output, exitCode } = await runCommand(project, input.command)
    if (exitCode !== 0) throw new Error(`${output}\nRemote command exited with code ${exitCode}`)
    return textResult(output || '(no output)', { exitCode })
  })

  for (const native of [createWriteTool, createFindTool, createPowerShellTool]) {
    register(native(cwd), 'Disabled for remote projects.')
  }

  // Never return undefined from user_bash: that would execute ! and !! locally.
  pi.on('user_bash', async ({ command }) => ({ result: await runCommand(client(), command) }))
  pi.on('tool_call', ({ toolName }) => {
    if (!enabled.has(toolName)) return { block: true, reason: 'Unavailable in this remote project' }
  })
  // The launch descriptor is single-use. A new Pi session must never inherit
  // this session's binding or silently reopen the host's current directory.
  for (const key of ['session_before_switch', 'session_before_fork'] as const) {
    pi.on(key, (_event, ctx) => {
      ctx.ui.notify('Open a separate remote session with tb project open.', 'info')
      return { cancel: true }
    })
  }
  pi.on('session_shutdown', ({ reason }, ctx) => {
    disable()
    if (reason === 'reload') ctx.shutdown()
  })
  pi.on('session_start', async (_event, ctx) => {
    disable()
    try {
      pi.setActiveTools([])
      const project = await open()
      const { deviceId, name, editable, commands } = project.info
      const active = ['read', 'ls', 'grep', ...(editable ? ['edit'] : []), ...(commands.length ? ['bash'] : [])]
      pi.setActiveTools(active)
      const tools = pi.getAllTools()
      const actual = pi.getActiveTools()
      if (actual.length !== active.length || active.some(name => !actual.includes(name) || !tools.some(t =>
        t.name === name && t.sourceInfo.source !== 'builtin' && t.description.startsWith(marker)))) {
        throw new Error('Pi did not activate the remote tools')
      }
      bound = project
      for (const name of active) enabled.add(name)
      const digest = project.review ? ' · review ' + project.review.revision.split(':')[1]!.slice(0, 12) : ''
      const status = `Remote · ${deviceId} / ${name}${editable ? '' : ' · read-only'}${digest}`
      ctx.ui.setStatus('tool-bridge', status)
      ctx.ui.notify(status, 'info')
      reportStartup('ready')
    } catch (error) {
      disable()
      reportStartup('failed')
      ctx.ui.notify(error instanceof Error ? error.message : 'Remote project unavailable', 'error')
      ctx.shutdown()
    }
  })
  pi.on('before_agent_start', ({ systemPrompt }) => {
    const { info: { deviceId, name, commands }, review } = client()
    const scope = review ? ` Read-only review of ${review.revision}. If verification fails, stop and request a new review.` : ''
    const prompt = systemPrompt.replace(/^Current working directory: .*$/m, 'Current working directory: .')
    return { systemPrompt: `${prompt}\n\nRemote project ${deviceId}/${name}.${scope} Use project-relative paths only. Approved literal commands: ${JSON.stringify(commands)}. No local shell or file access.` }
  })
}
