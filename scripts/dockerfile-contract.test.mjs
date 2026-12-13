import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'

const root = join(import.meta.dirname, '..')
const railwayVolumeMarker = '# RAILWAY: /data 由平台在运行时挂载；Metal builder 不接受 Dockerfile VOLUME 指令。'

test('Railway Dockerfile only differs by omitting the unsupported VOLUME instruction', async () => {
  const [genericDockerfile, railwayDockerfile] = await Promise.all([
    readFile(join(root, 'Dockerfile'), 'utf8'),
    readFile(join(root, 'Dockerfile.railway'), 'utf8'),
  ])

  assert.match(genericDockerfile, /^VOLUME \/data$/m)
  assert.doesNotMatch(railwayDockerfile, /^\s*VOLUME\b/m)
  assert.match(railwayDockerfile, new RegExp(`^${railwayVolumeMarker}$`, 'm'))
  assert.equal(
    railwayDockerfile.replace(railwayVolumeMarker, 'VOLUME /data'),
    genericDockerfile,
    'shared image behavior must stay identical across generic and Railway Dockerfiles',
  )
})

test('CLI image compiles the same SDK-aware tsup artifact as the npm binary', async () => {
  const dockerfile = await readFile(join(root, 'Dockerfile.cli'), 'utf8')

  assert.match(dockerfile, /--filter @tool-bridge\/sdk/)
  assert.match(dockerfile, /pnpm --filter @tool-bridge\/cli build/)
  assert.match(dockerfile, /bun build packages\/cli\/dist\/index\.js/)
  assert.doesNotMatch(dockerfile, /bun build packages\/cli\/src\/index\.ts/)
})

test('device project search has ripgrep in the CLI runtime and both CLI test jobs', async () => {
  const image = await readFile(join(root, 'Dockerfile.cli'), 'utf8')
  assert.match(image.slice(image.lastIndexOf('\nFROM ')), /apk add [^\n]*\bripgrep\b/)
  for (const workflow of ['ci', 'publish-cli']) {
    const yaml = await readFile(join(root, '.github/workflows', workflow + '.yml'), 'utf8')
    const start = yaml.indexOf(workflow === 'ci' ? '\n  test-unit:' : '\n  publish-npm:')
    const job = yaml.slice(start).split(/\n {2}[\w-]+:\n/)[1]
    assert.match(job, /apt-get install [^\n]*\bripgrep\b[\s\S]*\btest\s*$/m)
  }
})
