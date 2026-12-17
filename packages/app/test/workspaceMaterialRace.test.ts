import { workspaceMaterialSchema } from '@tool-bridge/core/protocol'
import { describe, expect, it, vi } from 'vitest'
import { TEST_ADMIN_SK } from './fixtures'
import { createTestApp } from './harness'

describe('workspace material consistency', () => {
  it.each(['resolve', 'open'])('rejects a same-size replacement between HEAD and GET during %s', async (action) => {
    const tb = await createTestApp()
    const path = 'team/specs'
    const selection = { path, uri: 'context://specs/Report' }
    async function post(route: string, body: object, status = 200) {
      const response = await tb.request('https://tb.test/' + route, {
        method: 'POST', body: JSON.stringify(body),
        headers: { 'authorization': 'Bearer ' + TEST_ADMIN_SK, 'content-type': 'application/json', 'accept': 'application/json' },
      })
      const data: unknown = await response.json()
      expect(response.status, JSON.stringify(data)).toBe(status)
      return data
    }
    await post(path + '/~register', {
      path, kind: 'context', description: 'fixture', config: { kind: 'context', provider: 'storage' },
    })
    await post(path + '/write', { path: 'Report', entry: { contentType: 'text/plain', content: 'first' } })
    const route = '~workspace/materials/'
    const ref = workspaceMaterialSchema.parse(await post(route + 'resolve', selection))
    const store = tb.objects!
    const get = store.get.bind(store)
    const read = vi.spyOn(store, 'get').mockImplementationOnce(async (key) => {
      await store.put(key, 'later', { contentType: 'text/plain' })
      return get(key)
    })
    const result = await post(route + action, action === 'open' ? ref : selection, 409)
    expect(result).toMatchObject({ code: 'conflict' })
    expect(JSON.stringify(result)).not.toContain('later')
    expect(read).toHaveBeenCalledOnce()
    const current = workspaceMaterialSchema.parse(await post(route + 'resolve', selection))
    expect(current.sourceId).toBe(ref.sourceId)
    expect(current.version).not.toBe(ref.version)
    expect(await post(route + 'open', current)).toEqual({ ...current, content: 'later', contentType: 'text/plain' })
  })
})
