import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { history, type HistoryOptions, type SessionOptions, sessions } from '../activity/query'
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

// Scope is a host startup choice. Only a remote fact source needs a login.
function pinScope(login?: () => Target, journal = false) {
  const dirs = new Map<string, string>()
  function local() {
    return protect(() => {
      const target = login?.()
      if (login && (!target?.baseUrl || !target.sk)) {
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
      return { target, identity, workspace: manifest.workspace }
    })
  }
  const { target, identity, workspace } = local()
  return {
    workspace, target,
    verify() {
      const now = local()
      if (now.identity !== identity || now.target?.baseUrl !== target?.baseUrl || now.target?.sk !== target?.sk) throw changed()
    },
  }
}

export function activityReader(label: string, context: boolean) {
  const pin = pinScope()
  if (pin.workspace !== label) {
    throw new CliError('The host history label must match the trusted workspace manifest.', 'permission_denied')
  }
  function read<T>(run: () => T) {
    pin.verify()
    const result = run()
    pin.verify()
    return result
  }
  return {
    context,
    sessions: (opts: SessionOptions) => read(() => sessions(label, opts)),
    history: (opts: HistoryOptions) => read(() => {
      if (opts.context && !context) throw new CliError('Context was not enabled by the host.', 'permission_denied')
      return history(label, opts)
    }),
  }
}

export async function factsReader(login: () => Target, { work, tasks, journal }: AllowedFacts): Promise<FactsReader> {
  const sources = ['activity', ...(work ? ['work'] : []), ...(tasks ? ['tasks'] : []), ...(journal ? ['journal'] : [])]
  const pin = pinScope(work || tasks ? login : undefined, journal)
  const { target } = pin
  const scope = journal && journalScope(await resolveRepo())
  async function verify() {
    if (scope && journalScope(await resolveRepo()) !== scope) throw changed()
    pin.verify()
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
