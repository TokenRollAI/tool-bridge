import type { DeviceCallContext } from '@tool-bridge/sdk/device'
import {
  type DeviceAbortSignal,
  type DeviceExpose,
  isTBError,
  OperationRegistry,
  TBError,
} from '@tool-bridge/core'
import { createStructuredCommandRuntime } from '@tool-bridge/core/node'
import { listProjectGrants, type ProjectGrant, requireProjectGrant } from './grants'
import { devicePairing } from '../pairingCredentials'
import { projectInputs } from './contract'
import { projectOrigin } from './address'
import { lineRange } from './lineRange'
import { ProjectFiles } from './files'

interface Invocation {
  authorize: () => void
  grant: ProjectGrant
  signal: DeviceAbortSignal
}

function projectOperations(first: ProjectGrant) {
  const files = new ProjectFiles(first.root)
  // These are literal, operator-approved presets. Neither the client nor the model supplies argv or cwd.
  const runner = createStructuredCommandRuntime({
    path: 'project',
    version: 1,
    description: 'Bound project commands',
    commands: [
      {
        name: 'diff',
        description: 'Summarize unstaged changes',
        executable: 'git',
        argv: ['--no-pager', '-c', 'core.fsmonitor=false', 'diff', '--no-ext-diff', '--no-textconv', '--stat', '--', '.'],
        cwd: first.root,
        effect: 'read',
      },
      {
        name: 'test',
        description: 'Execute project code locally as the device user',
        // A standalone Bun build's execPath is tb itself, not a Node test runner.
        executable: process.versions.bun ? 'node' : process.execPath,
        argv: ['--test'],
        cwd: first.root,
        effect: 'write',
      },
    ],
  })

  return new OperationRegistry<Invocation>()
    .register('info', {
      description: 'Get your current project binding and granted operations. No local paths.',
      effect: 'read', confirm: false, inputSchema: projectInputs.info,
    }, (_, { grant }) => ({
      name: grant.name, deviceId: grant.deviceId, binding: grant.binding, editable: grant.editable,
      commands: grant.commands, ...(grant.expiresAt ? { expiresAt: grant.expiresAt } : {}),
    }))
    .register('revision', {
      description: 'Identify the current visible UTF-8 project tree for a read-only review. No content is returned.',
      effect: 'read', confirm: false, inputSchema: projectInputs.revision,
    }, (_, { grant, authorize }) => files.review(grant, undefined, authorize, view => view.summary, { action: 'summary' }))
    .register('list', {
      description: 'List one directory in this project',
      effect: 'read', confirm: false, inputSchema: projectInputs.list,
    }, ({ path, revision, offset, limit, listingVersion }, { grant, authorize }) => {
      if (revision && listingVersion) throw new TBError('invalid_argument', 'Use only one directory version')
      if (revision) return files.review(grant, revision, authorize, view => view.list(path, { offset, limit }), { action: 'list' })
      return files.list(path, { offset, limit, listingVersion })
    })
    .register('read', {
      description: 'Read a visible UTF-8 project file with its content version',
      effect: 'read', confirm: false, inputSchema: projectInputs.read,
    }, async ({ path, revision, offset, limit }, { grant, authorize }) => {
      const ranged = offset !== undefined || limit !== undefined
      if (revision) {
        if (ranged) throw new TBError('invalid_argument', 'Line ranges are for live reads only')
        return files.review(grant, revision, authorize, view => view.read(path), { action: 'read', path })
      }
      const file = await files.read(path)
      return ranged ? lineRange(file, { offset: offset ?? 1, limit: limit ?? 200 }) : file
    })
    .register('grep', {
      description: 'Search visible project file contents on the device',
      effect: 'read', confirm: false, inputSchema: projectInputs.grep,
    }, ({ pattern, path, revision, glob, literal, ignoreCase, limit, offset, livePage }, { grant, authorize }) => {
      if (revision && livePage) throw new TBError('invalid_argument', 'Live paging cannot use a review revision')
      const options = { glob, literal, ignoreCase, limit, offset }
      return revision
        ? files.review(grant, revision, authorize, view => view.grep(pattern, path, options), { action: 'grep', path, glob })
        : files.grep(pattern, path, options)
    })
    .register('edit', {
      description: 'Apply exact edits to an existing file at its last read version, if granted',
      effect: 'write', inputSchema: projectInputs.edit,
    }, ({ path, version, edits }, { grant, authorize }) => {
      if (!grant.editable) throw new TBError('permission_denied', 'This project grant is read-only')
      return files.edit(path, version, edits, authorize)
    })
    .register('run', {
      description: 'Run a preset listed in info in the project directory. Tests execute project code.',
      effect: 'destructive', confirm: true, inputSchema: projectInputs.run,
    }, ({ command }, { grant, signal }) => {
      if (!grant.commands.includes(command)) throw new TBError('permission_denied', 'Command not granted for this project')
      return runner.invoke(command === 'node --test' ? 'test' : 'diff', {}, { signal })
    })
}

export function createProjectRuntime(baseUrl: string, deviceId: string, deviceKey?: string) {
  const origin = projectOrigin(baseUrl)
  const pairing = devicePairing(origin, deviceId)
  if (pairing && pairing.secret !== deviceKey) throw new TBError('permission_denied', 'Projects require the current device pairing.')
  const grants = listProjectGrants(origin, deviceId)
  if (grants.some(g => g.pairingKeyId !== pairing?.keyId)) throw new TBError('conflict', 'Device pairing changed. Reconnect.')
  if (!grants.length) throw new TBError('not_found', 'No active shares for this gateway and device. Run tb share first.')
  const projects = new Map<string, { first: ProjectGrant, name: string, ops: ReturnType<typeof projectOperations> }>()
  const nodes: NonNullable<DeviceExpose['nodes']> = []
  for (const grant of grants) {
    const path = `projects/${grant.name}`
    if (projects.has(path)) continue
    const ops = projectOperations(grant)
    projects.set(path, { first: grant, ops, name: grant.name })
    nodes.push({
      path, kind: 'tool', description: `Remote project ${grant.name}. Call info to check your grant.`,
      cmds: ops.list(),
    })
  }

  return {
    nodes,
    async invoke(
      mount: string,
      command: string,
      call: { arguments: Record<string, unknown>, context?: DeviceCallContext, signal: DeviceAbortSignal },
    ) {
      const project = projects.get(mount)
      if (!project) throw TBError.notFound('Project is not available')
      // Check the trusted caller both on entry and after any wait for an edit lock.
      const authorize = () => {
        const ctx = call.context
        if (call.signal.aborted || !ctx?.caller.keyId || !(Date.parse(ctx.expiresAt) > Date.now())) {
          throw new TBError('permission_denied', 'A current authenticated device call is required')
        }
        const grant = requireProjectGrant(origin, deviceId, project.name, ctx.caller.keyId)
        const { first } = project
        if (grant.pairingKeyId !== first.pairingKeyId || grant.root !== first.root || grant.ino !== first.ino || grant.dev !== first.dev
          || grant.birthtimeNs !== first.birthtimeNs || (command !== 'info' && grant.binding !== call.arguments.binding)) {
          throw new TBError('conflict', 'Project binding changed. Inspect the project and reopen it.')
        }
        return grant
      }
      try {
        const result = await project.ops.invoke(command, call.arguments, { grant: authorize(), signal: call.signal, authorize })
        if (command !== 'edit' && command !== 'run') authorize()
        return result
      } catch (error) {
        if (isTBError(error)) throw error
        throw new TBError('unavailable', 'Project operation failed on the device')
      }
    },
  }
}
