import { describe, expect, it, vi } from 'vitest'
import { createToolBridgeClient, type WorkspaceInput, type WorkspaceResult, type WorkspaceTarget } from '../../src/client/index'

const baseUrl = 'https://bridge.example'
const sk = 'test-key'
const target: WorkspaceTarget = { deviceId: 'mac', name: 'bridge' }
const approval = {
  binding: '28bbe053-3573-4528-b649-35e38c830d86',
  registration: 'ea1b40f0-5e33-4a21-947b-9912d3c7253d',
}
const info: WorkspaceResult<'info'> = { ...target, ...approval, editable: false, commands: [] }
const read: WorkspaceInput<'read'> = { ...approval, path: 'README.md', offset: 2, limit: 1 }
const listingVersion = 'a'.repeat(64)
const list = { ...approval, listingVersion, offset: 1, limit: 1 }
const grep = { ...approval, pattern: 'hit', offset: 0, livePage: true } as const

describe('workspace SDK', () => {
  it('uses a single dedicated request with only the given body for each operation', async () => {
    const page = { entries: [{ name: 'a.txt', kind: 'file' }], truncated: true, nextOffset: 2, listingVersion }
    const file = { version: 'v1', offset: 2, content: 'second\n', nextOffset: 3 }
    const search = { matches: [{ path: 'a.txt', line: 1, text: 'hit' }], truncated: false }
    const responses = [info, page, file, search]
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
    const { workspace } = createToolBridgeClient({ baseUrl, sk, fetcher })
    const { signal } = new AbortController()
    expect(await workspace.info(target, {})).toEqual(info)
    expect(await workspace.list(target, list)).toEqual(page)
    expect(await workspace.read(target, read, { signal })).toEqual(file)
    expect(await workspace.grep(target, grep)).toEqual(search)
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(
      ['info', 'list', 'read', 'grep'].map(command => baseUrl + '/~workspace/device/mac/projects/bridge/' + command),
    )
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{}, list, read, grep])
    expect(fetcher.mock.calls[2]?.[1]?.signal).toBe(signal)
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + sk)
    }
  })

  it('rejects invalid destinations, missing identity and unversioned continuations locally', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const { workspace } = createToolBridgeClient({ baseUrl, sk, fetcher })
    await expect(workspace.read({ ...target, name: '../other' }, read)).rejects.toMatchObject({ kind: 'invalid' })
    await expect(workspace.list(target, { ...list, listingVersion: undefined })).rejects.toMatchObject({ kind: 'invalid' })
    await expect(createToolBridgeClient({ baseUrl, fetcher }).workspace.info(target, {})).rejects.toMatchObject({ kind: 'invalid' })
    for (const url of ['http://bridge.example', baseUrl + '/prefix']) {
      await expect(createToolBridgeClient({ baseUrl: url, sk, fetcher }).workspace.read(target, read)).rejects.toMatchObject({ kind: 'invalid' })
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('prevents switching projects, mixing revisions, jumping pages and exposing private failures', async () => {
    const responses = [
      { ...info, deviceId: 'other' },
      { entries: [], truncated: false, listingVersion: 'b'.repeat(64) },
      { version: 'v1', content: 'private', revision: 'v1' },
      { version: 'v1', content: 'private', offset: 3 },
      { matches: [], truncated: true, nextOffset: 2 },
    ]
    const fetcher = vi.fn<typeof fetch>(async () => responses.length
      ? Response.json(responses.shift())
      : Response.json({ code: 'conflict', message: 'private ' + approval.binding, retryable: false }, { status: 409 }))
    const { workspace } = createToolBridgeClient({ baseUrl, sk, fetcher })
    await expect(workspace.info(target, {})).rejects.toMatchObject({ code: 'conflict' })
    await expect(workspace.list(target, list)).rejects.toMatchObject({ code: 'conflict' })
    await expect(workspace.read(target, read)).rejects.toMatchObject({ kind: 'protocol' })
    await expect(workspace.read(target, read)).rejects.toMatchObject({ kind: 'protocol' })
    await expect(workspace.grep(target, grep)).rejects.toMatchObject({ kind: 'protocol' })
    await expect(workspace.read(target, read)).rejects.toMatchObject({ message: 'Workspace access failed (conflict)' })
    expect(fetcher).toHaveBeenCalledTimes(6)
  })

  it('passes legacy whole files and first listings through without inventing a range or a continuation', async () => {
    const file = { version: 'v1', content: 'first\nsecond\nthird' }
    const directory = { entries: ['a', 'b'].map(name => ({ kind: 'file', name })), truncated: false }
    const responses = [file, directory]
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
    const { workspace } = createToolBridgeClient({ baseUrl, sk, fetcher })
    expect(await workspace.read(target, read)).toEqual(file)
    expect(await workspace.list(target, { ...approval, offset: 0, limit: 1 })).toEqual(directory)
  })
})
