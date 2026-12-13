import type { GrepOptions, LiveListOptions, ReadRange } from '../project/contract'
import { type Target, withClient } from '../http'
import { lineRange } from '../project/lineRange'
import { projectPath } from '../project/client'

function address(path: string) {
  const [, deviceId, , name] = projectPath(path).split('/')
  return { deviceId: deviceId!, name: name! }
}

// The reserved endpoint cannot fall through to a generic command, a plugin
// or federation if something else now occupies the same path.
export async function workspaceInfo(target: Target, path: string) {
  return withClient(target, client => client.workspace.info(address(path), {}))
}

export function boundProject(target: Target, path: string, grant: { binding: string, registration: string }) {
  const project = address(path)
  return {
    async list(path: string, options: LiveListOptions = {}) {
      const page = await withClient(target, client => client.workspace.list(project, {
        ...options, offset: options.offset ?? 0, path, ...grant,
      }))
      if (!page.listingVersion && options.limit && page.entries.length > options.limit) {
        return { ...page, entries: page.entries.slice(0, options.limit), truncated: true }
      }
      return page
    },
    grep: (pattern: string, path: string, options: GrepOptions) =>
      withClient(target, client => client.workspace.grep(project, {
        ...options, offset: options.offset ?? 0, path, pattern, ...grant, livePage: true,
      })),
    async read(path: string, range?: ReadRange) {
      const result = await withClient(target, client => client.workspace.read(project, { ...range, path, ...grant }))
      // The gateway omits range arguments for devices that only send whole files.
      return range && result.offset === undefined ? lineRange(result, range) : result
    },
  }
}
