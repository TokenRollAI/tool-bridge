/** Device only. Use a disposable login directory, synthetic files, and no network. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProjectRuntime } from '../src/project/runtime'
import { saveProjectGrant } from '../src/project/grants'

const dir = mkdtempSync(join(tmpdir(), 'tb-verify-speed-'))
process.env.XDG_CONFIG_HOME = join(dir, 'config')

async function bench(count: number) {
  const root = join(dir, 'project-' + count)
  const name = 'files-' + count
  const url = 'https://benchmark.invalid'
  const keyId = randomUUID()
  const filename = (i: number) => 'src' + Math.floor(i / 100) + '/file-' + i + '.ts'
  mkdirSync(root)
  for (let i = 0; i < count; i++) {
    if (!(i % 100)) mkdirSync(join(root, 'src' + Math.floor(i / 100)))
    writeFileSync(join(root, filename(i)), ('export const id = ' + i + '\n').padEnd(4096))
  }
  const { binding } = await saveProjectGrant(url, 'mac', {
    name, root, keyId, editable: false, commands: [],
  }, async () => {})
  const runtime = createProjectRuntime(url, 'mac')
  const call = async (command: string, args: object) => runtime.invoke('projects/' + name, command, {
    arguments: { binding, ...args }, signal: new AbortController().signal,
    context: {
      caller: { owner: 'agent:test', keyId }, traceId: 'bench', createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  }) as Promise<{ content: string, files: number, revision: string }>
  const start = performance.now()
  const { revision, files } = await call('revision', {})
  const firstMs = Math.round(performance.now() - start)
  assert.equal(files, count)
  const times: number[] = []
  for (let i = 0; i < 9; i++) {
    const path = filename(i * 19)
    const t = performance.now()
    const result = await call('read', { revision, path })
    times.push(Math.round(performance.now() - t))
    assert.equal(result.revision, revision)
    assert(result.content.startsWith('export const id = ' + i * 19 + '\n'))
  }
  writeFileSync(join(root, filename(count - 1)), 'changed'.padEnd(4096))
  await assert.rejects(call('read', { revision, path: filename(1) }), { code: 'conflict' })
  console.log(JSON.stringify({ files, firstMs, medianReadMs: [...times].sort((a, b) => a - b)[4], times, conflict: true }))
}

try {
  for (const count of [200, 2000, 6000]) await bench(count)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
