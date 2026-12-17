import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { directory, privateStorage, protect, stat } from './files'
import { resolveRepo } from '../journal/github'
import { journalScope } from '../journal/store'
import { CliError, type Target } from '../http'
import { findManifest } from './manifest'
import { workspaceFacts } from './facts'
import { configDir } from '../config'

interface AllowedFacts {
  journal?: boolean
  tasks?: boolean
  work?: boolean
}

export interface FactsReader {
  read(countsOnly: boolean): Promise<string>
  sources: string[]
}

function changed() {
  return new CliError('Fact sources changed. Restart the host to select a new scope.', 'conflict')
}

// Scope is a host startup choice. Never accept paths, credentials, selectors,
// remote account switches or an expanded source list as model arguments.
export async function factsReader(login: () => Target, { work, tasks, journal }: AllowedFacts): Promise<FactsReader> {
  const sources = ['activity', ...(work ? ['work'] : []), ...(tasks ? ['tasks'] : []), ...(journal ? ['journal'] : [])]
  const dirs = new Map<string, string>()
  function local() {
    return protect(() => {
      const target = work || tasks ? login() : undefined
      if ((work || tasks) && (!target?.baseUrl || !target.sk)) {
        throw new CliError('Configure the account before enabling remote sources.', 'permission_denied')
      }
      const cwd = realpathSync(process.cwd())
      const root = configDir()
      for (const path of [root, join(root, 'activity'), ...(journal ? [join(root, 'journal')] : [])]) {
        const current = stat(path)
        if (current) privateStorage(current, true)
        const id = current && directory(path)
        if (dirs.has(path) && dirs.get(path) !== id) throw changed()
        if (id) dirs.set(path, id)
      }
      const manifest = findManifest(target?.sk)
      const identity = JSON.stringify([root, cwd, directory(cwd), manifest, directory(manifest.root)])
      return { target, identity }
    })
  }
  const { target, identity } = local()
  const scope = journal && journalScope(await resolveRepo())
  async function verify() {
    if (scope && journalScope(await resolveRepo()) !== scope) throw changed()
    const now = local()
    if (now.identity !== identity || now.target?.baseUrl !== target?.baseUrl || now.target?.sk !== target?.sk) throw changed()
  }
  await verify()
  return {
    sources,
    async read(countsOnly) {
      await verify()
      const facts = await workspaceFacts({ work, tasks, journal, countsOnly }, target)
      await verify()
      if (facts.sources.length !== sources.length || facts.sources.some((entry, i) => entry.source !== sources[i])) throw changed()
      const text = JSON.stringify(facts)
      if (target?.sk && text.includes(target.sk)) throw changed()
      return text
    },
  }
}
