// Generate install.sh only after all four binaries have passed their smoke tests.
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import pkg from '../package.json' with { type: 'json' }

const dir = process.argv[2]
if (!dir) throw new Error('Usage: node render-installer.mjs <release-directory>')
if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(pkg.version)) throw new Error('Invalid CLI version')
let script = readFileSync(new URL('./install.sh', import.meta.url), 'utf8').replace('@VERSION@', pkg.version)
for (const asset of ['tb-linux-x64', 'tb-linux-arm64', 'tb-darwin-arm64', 'tb-darwin-x64']) {
  const data = readFileSync(join(dir, asset))
  if (!data.length) throw new Error(`Empty release asset: ${asset}`)
  const digest = createHash('sha256').update(data).digest('hex')
  script = script.replace(`@${asset}@`, digest)
}
writeFileSync(join(dir, 'install.sh'), script, { mode: 0o755 })
