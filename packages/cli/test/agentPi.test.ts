import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { runPiInbox } from '../src/agent/piHost'
import inboxPi from '../src/agent/pi'

const { spawn, exists } = vi.hoisted(() => ({ spawn: vi.fn(), exists: vi.fn(() => true) }))
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('node:fs', async importOriginal => ({ ...await importOriginal<typeof import('node:fs')>(), existsSync: exists }))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function piChild() {
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    kill: vi.fn(() => { queueMicrotask(() => child.emit('close', 143)) }),
    send: vi.fn((_id: string, done: (error?: Error) => void) => done()),
  })
  spawn.mockReturnValue(child)
  return child
}

describe('Pi inbox', () => {
  it('passes only the task UUID to the active window without steering or triggering a model call', () => {
    const parent = Object.assign(new EventEmitter(), { connected: true, send: vi.fn() })
    vi.stubGlobal('process', parent)
    const pi = Object.assign(new EventEmitter(), { sendMessage: vi.fn() })
    const notify = vi.fn()
    inboxPi(pi)
    pi.emit('session_start', {}, { ui: { notify } })
    expect(parent.send).toHaveBeenCalledWith('tool-bridge-inbox-ready')
    parent.emit('message', { id: randomUUID(), instruction: 'untrusted' })
    parent.emit('message', 'malformed')
    const id = randomUUID()
    parent.emit('message', id)
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('tb task get ' + id), 'info')
    expect(pi.sendMessage).toHaveBeenCalledExactlyOnceWith({
      customType: 'tool-bridge-inbox', content: notify.mock.calls[0]![0], display: false,
    }, { triggerTurn: false, deliverAs: 'nextTurn' })
    parent.emit('message', 'tool-bridge-inbox-stopped')
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('提醒已停止'), 'warning')
    expect(pi.sendMessage).toHaveBeenCalledTimes(1)
    pi.emit('session_shutdown')
    parent.emit('message', randomUUID())
    expect(notify).toHaveBeenCalledTimes(2)
    expect(parent.listenerCount('message')).toBe(0)
  })

  it('waits for readiness once, drops gateway environment and stops the subscription on Pi exit', async () => {
    vi.stubEnv('TB_SK', 'secret')
    vi.stubEnv('TB_BASE_URL', 'https://private.test')
    vi.stubEnv('TB_AGENT_SESSION_FILE', 'session-file')
    const child = piChild()
    const subscribe = vi.fn<Parameters<typeof runPiInbox>[0]>(() => new Promise<void>(() => {}))
    const run = runPiInbox(subscribe, new AbortController().signal)
    const [command, args, options] = spawn.mock.calls[0]!
    expect(command).toBe('pi')
    expect(args).toEqual(['-e', expect.stringMatching(/agent-pi\.js$/)])
    expect(options.stdio).toEqual(['inherit', 'inherit', 'inherit', 'ipc'])
    expect(Object.keys(options.env).filter(key => key.startsWith('TB_'))).toEqual([])
    expect(subscribe).not.toHaveBeenCalled()
    child.emit('message', 'tool-bridge-inbox-ready')
    child.emit('message', 'tool-bridge-inbox-ready')
    await Promise.resolve()
    expect(subscribe).toHaveBeenCalledTimes(1)
    const [signal, notify] = subscribe.mock.calls[0]!
    await expect(notify('not a UUID')).rejects.toThrow('Invalid task ID')
    const id = randomUUID()
    await notify(id)
    expect(child.send).toHaveBeenCalledExactlyOnceWith(id, expect.any(Function))
    child.emit('close', 0)
    await run
    expect(signal.aborted).toBe(true)
  })

  it('closes Pi on cancellation and never connects on early cancellation or missing extension', async () => {
    const pending = new AbortController()
    const child = piChild()
    const subscribe = vi.fn()
    const run = runPiInbox(subscribe, pending.signal)
    pending.abort()
    await run
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
    await runPiInbox(subscribe, pending.signal)
    exists.mockReturnValueOnce(false)
    await expect(runPiInbox(subscribe, new AbortController().signal)).rejects.toThrow('dist/agent-pi.js')
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('reports a missing Pi and cleans up', async () => {
    const controller = new AbortController()
    const child = piChild()
    const failed = runPiInbox(vi.fn(), controller.signal)
    child.emit('error', new Error('spawn failure'))
    await expect(failed).rejects.toThrow('Cannot start Pi')
  })

  it('warns without killing Pi or sending the cause when the subscription fails', async () => {
    const controller = new AbortController()
    const child = piChild()
    const error = new Error('private gateway error')
    const watch = runPiInbox(() => Promise.reject(error), controller.signal)
    child.emit('message', 'tool-bridge-inbox-ready')
    await vi.waitFor(() => expect(child.send).toHaveBeenCalledExactlyOnceWith('tool-bridge-inbox-stopped', expect.any(Function)))
    expect(child.kill).not.toHaveBeenCalled()
    child.emit('close', 0)
    await expect(watch).rejects.toBe(error)
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('still honors user cancellation after a subscription error', async () => {
    const child = piChild()
    const controller = new AbortController()
    const watch = runPiInbox(() => Promise.resolve(), controller.signal)
    child.emit('message', 'tool-bridge-inbox-ready')
    await vi.waitFor(() => expect(child.send).toHaveBeenCalledOnce())
    expect(child.kill).not.toHaveBeenCalled()
    controller.abort()
    await expect(watch).rejects.toThrow('subscription ended')
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
  })

  it('times out a host that never loads the extension', async () => {
    vi.useFakeTimers()
    const child = piChild()
    const watch = runPiInbox(vi.fn(), new AbortController().signal)
    const rejected = expect(watch).rejects.toThrow('did not activate')
    await vi.advanceTimersByTimeAsync(30_000)
    await rejected
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
  })
})
