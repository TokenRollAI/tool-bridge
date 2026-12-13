import { beforeEach, describe, expect, it, vi } from 'vitest'
import projectPi from '../src/project/pi'

const open = vi.fn()
vi.mock('@earendil-works/pi-coding-agent', () => {
  function native(name: string) {
    return () => ({
      name,
      parameters: { type: 'object', title: name },
      execute: () => { throw new Error('Local tool ran') },
    })
  }
  const truncate = (text: string) => ({ content: text, truncated: false })
  return {
    createBashTool: native('bash'),
    createEditTool: native('edit'),
    createFindTool: native('find'),
    createGrepTool: native('grep'),
    createLsTool: native('ls'),
    createPowerShellTool: native('powershell'),
    createReadTool: native('read'),
    createWriteTool: native('write'),
    truncateHead: truncate,
    truncateTail: truncate,
  }
})

interface Tool {
  description: string
  execute: (id: string, input: unknown, signal?: AbortSignal) => Promise<{ content: { text: string }[] }>
  name: string
  parameters: unknown
}

const path = 'src/price test.ts'
const edits = [{ oldText: 'n + 1', newText: 'n + 2' }]
const command = 'node --test'
function fixture() {
  const project = {
    info: { name: 'bridge', deviceId: 'mac', commands: [command], editable: true, binding: 'grant' },
    list: vi.fn().mockResolvedValue({ entries: [{ kind: 'directory', name: 'src' }], truncated: false }),
    read: vi.fn().mockResolvedValue({ content: 'header\nn + 1\nfooter', version: 'v1' }),
    edit: vi.fn().mockResolvedValue({ version: 'v2' }),
    grep: vi.fn().mockResolvedValue({ matches: [{ path, line: 2, text: 'n + 1' }], truncated: false }),
    run: vi.fn().mockResolvedValue({ stdout: 'pass', stderr: '', exitCode: 0, outcome: 'exited', stdoutTruncated: false, stderrTruncated: false }),
  }
  open.mockResolvedValue(project)
  const ctx = { shutdown: vi.fn(), ui: { notify: vi.fn(), setStatus: vi.fn() } }
  const tools = new Map<string, Tool>()
  const hooks = new Map<string, (event: unknown, context: typeof ctx) => unknown>()
  let active: string[] = []
  const pi = {
    registerTool: (tool: Tool) => tools.set(tool.name, tool),
    on: (key: string, cb: (event: unknown, context: typeof ctx) => unknown) => hooks.set(key, cb),
    setActiveTools: (names: string[]) => { active = names },
    getActiveTools: () => active,
    getAllTools: () => [...tools.values()].map(tool => ({ ...tool, sourceInfo: { source: 'local' } })),
  }
  projectPi(pi as unknown as Parameters<typeof projectPi>[0], open)
  function emit(key: string, event = {}) {
    return hooks.get(key)!(event, ctx)
  }
  const run = async (name: string, input: object, signal?: AbortSignal) =>
    (await tools.get(name)!.execute('id', input, signal)).content[0]!.text
  return { pi, project, emit, run, ctx, tools }
}

describe('Pi project adapter', () => {
  beforeEach(() => {
    open.mockReset()
  })

  it('overrides before opening, validates tools and keeps directory, grep and range reads on one project', async () => {
    const { project, emit, run, ctx, tools, pi } = fixture()
    expect(open).not.toHaveBeenCalled()
    expect(tools.get('read')?.parameters).toEqual({ type: 'object', title: 'read' })
    await expect(run('read', { path })).rejects.toThrow('disabled')
    await emit('session_start')
    expect(ctx.ui.setStatus).toHaveBeenCalledWith('tool-bridge', 'Remote · mac / bridge')
    expect(pi.getActiveTools().sort()).toEqual(['bash', 'edit', 'grep', 'ls', 'read'])
    expect(await run('ls', {})).toBe('src/')
    expect(project.list).toHaveBeenCalledWith('.')
    expect(await run('grep', { path: './src', pattern: 'n + 1', literal: true })).toContain(path + ':2: n + 1')
    expect(project.grep).toHaveBeenCalledWith('n + 1', 'src', expect.objectContaining({ literal: true }))
    await expect(run('grep', { pattern: 'n', context: 1 })).rejects.toThrow('context lines')
    expect(await run('read', { path, offset: 2, limit: 1 })).toBe('n + 1\n\n[3 lines total. Use offset=3 to continue.]')
    expect(project.read).toHaveBeenCalledWith(path)
    project.read.mockResolvedValue({ content: 'other\nsnapshot\nnow', version: 'v2' })
    await expect(run('read', { path, offset: 3 })).rejects.toThrow('offset=1')
    expect(open).toHaveBeenCalledTimes(1)
    expect(emit('before_agent_start', { systemPrompt: 'Current working directory: /local' })).toEqual({
      systemPrompt: expect.stringContaining('Remote project mac/bridge'),
    })
  })

  it('shows the reviewed revision and cannot invoke edits or shell escape from a review', async () => {
    const { project, emit, run, pi, ctx } = fixture()
    project.info.editable = false
    project.info.commands = []
    const revision = 'tb-project-v1:' + '1'.repeat(64)
    open.mockResolvedValue({ ...project, review: { revision } })
    await emit('session_start')
    expect(pi.getActiveTools()).toEqual(['read', 'ls', 'grep'])
    expect(ctx.ui.setStatus).toHaveBeenCalledWith('tool-bridge', expect.stringContaining('review 111111111111'))
    expect(emit('before_agent_start', { systemPrompt: '' })).toMatchObject({ systemPrompt: expect.stringContaining(revision) })
    await expect(emit('user_bash', { command })).rejects.toThrow('not allowed')
    await expect(run('edit', { path, edits })).rejects.toThrow('disabled')
    await expect(run('bash', { command })).rejects.toThrow('disabled')
    project.read.mockRejectedValueOnce(new Error('Project revision changed'))
    await expect(run('read', { path })).rejects.toThrow('revision changed')
    expect(project.run).not.toHaveBeenCalled()
    expect(project.edit).not.toHaveBeenCalled()
  })

  it('exposes zero-based pagination on a review and preserves its continuation', async () => {
    vi.stubEnv('TB_PROJECT_REVIEW', '1')
    try {
      const { project, emit, run, tools } = fixture()
      open.mockResolvedValue({ ...project, review: { revision: 'tb-project-v1:' + 'a'.repeat(64) } })
      await emit('session_start')
      for (const name of ['ls', 'grep']) {
        expect(tools.get(name)?.parameters).toMatchObject({ properties: { offset: { minimum: 0 } } })
      }
      project.list.mockResolvedValue({ entries: [{ name: 'a.ts', kind: 'file' }], truncated: true, nextOffset: 501 })
      expect(await run('ls', { path: 'src', offset: 500, limit: 1 })).toContain('offset=501')
      expect(project.list).toHaveBeenCalledWith('src', { offset: 500, limit: 1 })
      await run('grep', { pattern: 'fee', offset: 210, literal: true })
      expect(project.grep).toHaveBeenCalledWith('fee', '.', expect.objectContaining({ offset: 210, literal: true }))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('requires a prior read, checks versions and rejects stale edits until a new read', async () => {
    const { project, emit, run } = fixture()
    await emit('session_start')
    await expect(run('edit', { path, edits })).rejects.toThrow('before editing')
    await run('read', { path: './' + path })
    await run('edit', { path, edits })
    expect(project.edit).toHaveBeenCalledWith(path, 'v1', edits)
    project.edit.mockRejectedValueOnce(new Error('version conflict'))
    await expect(run('edit', { path, edits })).rejects.toThrow('conflict')
    expect(project.edit).toHaveBeenLastCalledWith(path, 'v2', edits)
    await expect(run('edit', { path, edits })).rejects.toThrow('before editing')
    expect(project.edit).toHaveBeenCalledTimes(2)
  })

  it('never runs local commands or delegates unmatched text, including ! and !!', async () => {
    const { project, emit, run } = fixture()
    await emit('session_start')
    await expect(run('bash', { command: command + ' && pwd' })).rejects.toThrow('not allowed')
    await expect(emit('user_bash', { command: 'pwd' })).rejects.toThrow('not allowed')
    expect(project.run).not.toHaveBeenCalled()
    expect(await run('bash', { command })).toBe('pass')
    project.run.mockResolvedValue({ stdout: 'test', stderr: 'failure', exitCode: 2, outcome: 'exited', stdoutTruncated: true })
    await expect(run('bash', { command })).rejects.toThrow(/failure.*truncated.*code 2/s)
    for (const excludeFromContext of [true, false]) {
      expect(await emit('user_bash', { command, excludeFromContext })).toMatchObject({
        result: { output: expect.stringContaining('failure'), exitCode: 2, truncated: true },
      })
    }
    project.run.mockRejectedValue(new Error('disconnected'))
    await expect(emit('user_bash', { command })).rejects.toThrow('disconnected')
  })

  it('refuses paths outside the binding, unsupported tools, disconnected reads and stale sessions', async () => {
    const { project, emit, run, pi } = fixture()
    project.info.editable = false
    project.info.commands = []
    await emit('session_start')
    expect(pi.getActiveTools().sort()).toEqual(['grep', 'ls', 'read'])
    for (const name of ['write', 'find', 'powershell', 'edit', 'bash']) {
      await expect(run(name, {})).rejects.toThrow('disabled')
      expect(emit('tool_call', { toolName: name })).toMatchObject({ block: true })
    }
    for (const invalid of ['/etc/passwd', '../local', 'src/../local', 'C:\\Windows']) {
      await expect(run('read', { path: invalid })).rejects.toThrow('project-relative')
    }
    await expect(run('read', { path }, AbortSignal.abort())).rejects.toThrow()
    expect(project.read).not.toHaveBeenCalled()
    project.read.mockRejectedValueOnce(new Error('disconnected'))
    await expect(run('read', { path: 'package.json' })).rejects.toThrow('disconnected')
    emit('session_shutdown')
    await expect(run('read', { path })).rejects.toThrow('disabled')
  })

  it('requires a new launcher binding when replacing the Pi session', async () => {
    const { emit, run, ctx } = fixture()
    await emit('session_start')
    expect(emit('session_before_switch')).toEqual({ cancel: true })
    expect(emit('session_before_fork')).toEqual({ cancel: true })
    emit('session_shutdown', { reason: 'reload' })
    expect(ctx.shutdown).toHaveBeenCalledOnce()
    await expect(run('read', { path })).rejects.toThrow('disabled')
  })

  it.each(['offline', 'wrong tools'])('shuts the session down on startup failure (%s)', async (failure) => {
    const { pi, emit, run, ctx } = fixture()
    if (failure === 'offline') open.mockRejectedValueOnce(new Error('offline'))
    else pi.getAllTools = () => []
    await emit('session_start')
    expect(ctx.shutdown).toHaveBeenCalledOnce()
    await expect(run('read', { path })).rejects.toThrow('disabled')
    await expect(emit('user_bash', { command })).rejects.toThrow('unavailable')
  })
})
