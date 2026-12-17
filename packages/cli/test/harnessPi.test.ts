import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { piExtension } from '../src/harness/pi'

type Handler = (event: object, ctx: object) => Promise<void> | void

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function setup(flags: string[] = [], missing = false, outputText = '', only = false) {
  const root = mkdtempSync(join(tmpdir(), 'tb-pi-test-'))
  const output = join(root, 'output')
  const script = join(root, 'capture.mjs')
  const extension = join(root, 'activity.mjs')
  const args = only
    ? [script, 'activity', 'announce', '--source', 'pi']
    : [script, 'activity', 'record', 'quoted "$()\n`label`', '--history', '--source', 'pi', ...flags]
  vi.stubEnv('HOME', root)
  vi.stubEnv('XDG_CONFIG_HOME', join(root, 'config'))
  vi.stubEnv('HC_TERMINAL_ID', 't123')
  vi.stubEnv('PRIVATE_ENV', 'do not forward')
  writeFileSync(script, `
    import { appendFileSync, readFileSync } from 'node:fs'
    const row = JSON.parse(readFileSync(0, 'utf8'))
    process.stdout.write(${JSON.stringify(outputText)})
    if (row.tool_name === 'simulate_error') {
      process.stderr.write('private error')
      process.exit(1)
    }
    const { HC_TERMINAL_ID, PRIVATE_ENV } = process.env
    appendFileSync(new URL('./output', import.meta.url), JSON.stringify({
      row, terminal: HC_TERMINAL_ID, secret: PRIVATE_ENV, argv: process.argv.slice(1)
    }) + '\\n')
  `)
  const command = missing ? join(root, 'not-found-private-path') : process.execPath
  writeFileSync(extension, piExtension(command, args))
  const handlers = new Map<string, Handler>()
  const { default: install } = await import(pathToFileURL(extension).href)
  const sendMessage = vi.fn()
  install({ sendMessage, on: (name: string, handler: Handler) => handlers.set(name, handler) })
  function emit(name: string, event: object = {}, session = 'one', idle = false) {
    return handlers.get(name)?.(event, { cwd: '/trusted', sessionManager: { getSessionId: () => session }, isIdle: () => idle })
  }
  function rows() {
    return readFileSync(output, 'utf8').trim().split('\n').map((line) => {
      const { row, ...meta } = JSON.parse(line)
      expect(meta).toEqual({ argv: args, ...(flags.includes('--herdr') ? { terminal: 't123' } : {}) })
      return row
    })
  }
  return { emit, rows, sendMessage, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

it.each([true, false])('awaits the startup message for the next user turn (announce only: %s)', async (only) => {
  const { emit, rows, sendMessage, cleanup } = await setup(['--announce'], false, '{"message":"Workspace ready"}', only)
  onTestFinished(cleanup)
  await emit('session_start', { cwd: '/untrusted' })
  expect(sendMessage).toHaveBeenCalledWith(
    { customType: 'tb-workspace', content: 'Workspace ready', display: false },
    { triggerTurn: false, deliverAs: 'nextTurn' },
  )
  emit('session_start')
  emit('agent_start')
  emit('tool_execution_start', { toolName: 'bash' })
  await emit('session_shutdown', { reason: 'quit' })
  expect(sendMessage).toHaveBeenCalledTimes(1)
  expect(rows()).toEqual([
    { session_id: 'one', hook_event_name: 'SessionStart', cwd: '/trusted' },
    ...only
      ? []
      : [
          { session_id: 'one', state: 'running' },
          { session_id: 'one', hook_event_name: 'PreToolUse', tool_name: 'bash' },
          { session_id: 'one', hook_event_name: 'SessionEnd' },
        ],
  ])
})

it('ignores empty or malformed announcements without disclosing subprocess output', async () => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  for (const output of ['', 'private invalid JSON', '{"message":42}']) {
    const { emit, sendMessage, cleanup } = await setup([], false, output, true)
    onTestFinished(cleanup)
    await emit('session_start')
    expect(sendMessage).not.toHaveBeenCalled()
  }
  expect(JSON.stringify(stderr.mock.calls)).not.toContain('private')
})

it('orders tools and waiting across retries, interruption and settlement without capturing content', async () => {
  const { emit, rows, cleanup } = await setup()
  onTestFinished(cleanup)
  emit('session_start')
  emit('session_start')
  emit('before_agent_start', { messageType: 'user', prompt: 'private' })
  emit('agent_start')
  emit('agent_end')
  emit('agent_start')
  emit('ui_prompt_start', { title: 'private' })
  emit('ui_prompt_start')
  const tool = { toolName: 'bash', args: { command: 'private' }, result: 'private' }
  emit('tool_execution_start', tool)
  emit('tool_execution_end', { ...tool, isError: true })
  emit('agent_settled', { aborted: true })
  emit('ui_prompt_end', {}, 'one', true)
  emit('ui_prompt_end')
  emit('agent_start')
  emit('ui_prompt_start')
  emit('ui_prompt_end')
  emit('tool_execution_end', tool)
  emit('message_end', { message: { role: 'assistant', content: [{ type: 'text', text: 'private' }] } })
  emit('agent_settled')
  await emit('session_shutdown', { reason: 'quit' })
  expect(rows()).toEqual([
    { hook_event_name: 'SessionStart' }, { state: 'running' }, { state: 'running' }, { state: 'waiting' },
    { hook_event_name: 'PreToolUse', tool_name: 'bash' }, { state: 'waiting' },
    { hook_event_name: 'PostToolUseFailure', tool_name: 'bash' }, { state: 'waiting' },
    { hook_event_name: 'Interrupt' }, { state: 'waiting' }, { state: 'idle' },
    { state: 'running' }, { state: 'waiting' }, { state: 'running' },
    { hook_event_name: 'PostToolUse', tool_name: 'bash' },
    { hook_event_name: 'Stop' }, { hook_event_name: 'SessionEnd' },
  ].map(row => ({ session_id: 'one', ...row })))
})

it('ignores late events, never closes on reload and ends each switched session once', async () => {
  const { emit, rows, cleanup } = await setup()
  onTestFinished(cleanup)
  emit('session_start')
  await emit('session_shutdown', { reason: 'reload' })
  emit('session_start', { reason: 'reload' })
  emit('ui_prompt_start')
  await emit('session_shutdown', { reason: 'new' })
  emit('session_shutdown', { reason: 'new' })
  emit('session_start', { reason: 'new' }, 'two')
  emit('ui_prompt_end')
  emit('session_shutdown', { reason: 'quit' })
  emit('agent_start', {}, 'two')
  await emit('session_shutdown', { reason: 'quit' }, 'two')
  emit('session_shutdown', { reason: 'quit' }, 'two')
  expect(rows()).toEqual([
    { session_id: 'one', hook_event_name: 'SessionStart' },
    { session_id: 'one', hook_event_name: 'SessionStart' },
    { session_id: 'one', state: 'waiting' },
    { session_id: 'one', hook_event_name: 'SessionEnd' },
    { session_id: 'two', hook_event_name: 'SessionStart' },
    { session_id: 'two', state: 'running' },
    { session_id: 'two', hook_event_name: 'SessionEnd' },
  ])
})

it('opts in to terminal and current text only, excluding tool bodies, thinking and oversized text', async () => {
  const { emit, rows, cleanup } = await setup(['--context', '--herdr'])
  onTestFinished(cleanup)
  emit('session_start')
  emit('before_agent_start', { messageType: 'user', prompt: 'hello', systemPrompt: 'private' })
  emit('agent_start')
  emit('tool_execution_start', { toolName: 'edit', args: { file_path: '/private' } })
  emit('message_end', { message: { role: 'assistant', content: [
    { type: 'thinking', thinking: 'private' }, { type: 'toolCall', arguments: 'private' }, { type: 'text', text: 'done' },
  ] } })
  emit('message_end', { message: { role: 'toolResult', content: [{ type: 'text', text: 'private' }] } })
  emit('agent_settled')
  emit('before_agent_start', { messageType: 'user', prompt: '你'.repeat(30000) })
  emit('agent_start')
  emit('agent_settled')
  await emit('session_shutdown', { reason: 'quit' })
  expect(rows()).toEqual([
    { hook_event_name: 'SessionStart' }, { hook_event_name: 'UserPromptSubmit', prompt: 'hello' },
    { state: 'running' }, { hook_event_name: 'PreToolUse', tool_name: 'edit' },
    { hook_event_name: 'Stop', last_assistant_message: 'done' },
    { hook_event_name: 'UserPromptSubmit' }, { state: 'running' }, { hook_event_name: 'Stop' },
    { hook_event_name: 'SessionEnd' },
  ].map(row => ({ session_id: 'one', ...row })))
})

it('keeps command failures out of Pi and warns once without paths or event data', async () => {
  const { emit, cleanup } = await setup([], true)
  onTestFinished(cleanup)
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  emit('session_start')
  emit('tool_execution_start', { toolName: 'private-tool' })
  await emit('session_shutdown', { reason: 'quit' })
  expect(stderr).toHaveBeenCalledTimes(1)
  expect(stderr.mock.calls[0]?.[0]).not.toContain('private')
})

it('continues draining after a failed record without forwarding its stderr', async () => {
  const { emit, rows, cleanup } = await setup()
  onTestFinished(cleanup)
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  emit('session_start')
  emit('tool_execution_start', { toolName: 'simulate_error' })
  emit('tool_execution_end', { toolName: 'invalid tool name with private data' })
  await emit('session_shutdown', { reason: 'quit' })
  expect(rows()).toEqual([
    { session_id: 'one', hook_event_name: 'SessionStart' },
    { session_id: 'one', hook_event_name: 'PostToolUse' },
    { session_id: 'one', hook_event_name: 'SessionEnd' },
  ])
  expect(stderr).toHaveBeenCalledTimes(1)
  expect(stderr.mock.calls[0]?.[0]).not.toContain('private')
})
