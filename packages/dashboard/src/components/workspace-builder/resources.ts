import {
  type DiscoverInput, type DiscoverResult, formatResourceUri, parseResourceUri, type ResourceHit,
} from '@tool-bridge/sdk/client'

export const filters = {
  all: '全部资源', tool: 'Tool', context: 'Context', project: '设备项目', agent: 'Agent', skill: 'Skill',
}
export type Filter = keyof typeof filters
export const limit = 24
const projectName = /^[a-z0-9][a-z0-9._-]{0,62}$/
const credential = /tbk_|(?:^|[^a-z0-9])(?:sk-|sk_(?:live|test)_|gh[pousr]_|github_pat_|xox[baprs]-|(?:AKIA|ASIA)[a-z0-9]{16}|eyJ[\w-]+\.eyJ[\w-]+\.|bearer\s|(?:token|password|secret|access_token|api_key)=)|\/~store\/(?:refs|shares|uploads)\//i

function sensitive(value: string, sk: string) {
  return /\p{Cf}/u.test(value) || credential.test(value) || (!!sk && value.toLowerCase().includes(sk.toLowerCase()))
}

export function validWorkspace(name: string, sk: string) {
  return projectName.test(name) && !sensitive(name, sk)
}

function publicUri(value: string, sk: string) {
  const ref = parseResourceUri(value)
  if (!ref) return
  const uri = formatResourceUri(ref.kind, ref.name, ref.selector)
  if (uri.length <= 512 && !sensitive(uri, sk) && !sensitive(decodeURIComponent(uri), sk)) return uri
}

export function searchInput(query: string, scope: Filter, sk: string): DiscoverInput | undefined {
  try {
    if (sensitive(query, sk) || /[?#\\]/.test(query)) return
    const input: DiscoverInput = { limit: 100 }
    if (query.includes('://')) {
      const uri = publicUri(query, sk)
      if (!uri) return
      input.query = uri
    } else if (query) input.query = query
    if (scope === 'project') {
      input.kind = 'context'
      input.project = true
    } else if (scope !== 'all') input.kind = scope
    return input
  } catch {
    return
  }
}

// The gateway advertises projects as Contexts. Only the registered device
// path is portable, and a selector must never be widened to a whole project.
function address(hit: ResourceHit, sk: string) {
  if (hit.kind === 'device') return
  if (hit.project) {
    if (hit.kind !== 'context' || hit.selector !== undefined || !hit.deviceId
      || !/^[a-z0-9_][a-z0-9._-]*$/.test(hit.deviceId) || !projectName.test(hit.name)
      || hit.path !== `device/${hit.deviceId}/projects/${hit.name}`) return
    return publicUri(formatResourceUri('device', hit.deviceId, 'projects/' + hit.name), sk)
  }
  if (hit.kind === 'agent' ? !hit.keyId : !hit.path) return
  return publicUri(hit.uri, sk)
}

export function candidates(result: DiscoverResult, sk: string) {
  const rows = result.items.flatMap((hit) => {
    const uri = address(hit, sk)
    return uri ? [{ uri, hit }] : []
  })
  const counts = new Map<string, number>()
  for (const { uri } of rows) counts.set(uri, (counts.get(uri) ?? 0) + 1)
  return rows.map(({ uri, hit }) => {
    const ambiguous = counts.get(uri)! > 1 || (!hit.project && result.state === 'ambiguous')
    const offline = hit.presence && hit.presence !== 'online'
      && !(hit.kind === 'agent' && hit.agentId && hit.presence === 'offline')
    const reason = ambiguous
      ? '同一地址有多个来源'
      : offline || (hit.project && hit.presence !== 'online') ? '设备或会话未在线' : ''
    return { uri, hit, reason }
  })
}

export type Candidate = ReturnType<typeof candidates>[number]

export function exactInput({ uri, hit }: Candidate): DiscoverInput {
  return hit.project
    ? { query: uri, exact: true, path: hit.path, project: true, kind: 'context' }
    : { query: uri, exact: true }
}

// A keyword may match just one description among several nodes sharing a URI.
// Re-resolve as the CLI will, without pinning a path the manifest cannot carry.
export function checkMatch(row: Candidate, result: DiscoverResult, sk: string) {
  if (result.partial) return '结果不完整，无法确认地址唯一。请稍后重试。'
  if (result.state === 'ambiguous' || result.items.length > 1) return '同一地址有多个来源，清单无法区分。请使用唯一地址。'
  const match = candidates(result, sk)[0]
  if (!match || match.uri !== row.uri || match.hit.path !== row.hit.path || match.hit.keyId !== row.hit.keyId
    || match.hit.agentId !== row.hit.agentId || match.hit.deviceId !== row.hit.deviceId) {
    return '资源已变化，请重新查找。'
  }
  return match.reason
}
