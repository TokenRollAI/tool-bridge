import { applyEdits, createScanner, findNodeAtLocation, getNodeValue, modify, type Node, type ParseError, parseTree, stripComments } from 'jsonc-parser'
import { isDeepStrictEqual } from 'node:util'
import { parse, stringify } from 'smol-toml'

type Hook = { event: string, kind: 'hook', value: Record<string, unknown> }
type Json = { kind: 'json', path: string[], value: Record<string, unknown> }
type Toml = { kind: 'toml', value: { args: string[], command: string } }
export type Fragment = Hook | Json | Toml | { kind: 'file', value: string }

type Action = 'install' | 'inspect' | 'repair' | 'uninstall'
type Result = { state: 'absent' | 'partial' | 'present' | 'conflict', text: string | undefined }

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Configuration conflict')
}

function uniqueKeys(node: Node) {
  if (node.type === 'object') {
    const keys = node.children?.map(prop => prop.children?.[0]?.value)
    check(new Set(keys).size === keys?.length)
  }
  node.children?.forEach(uniqueKeys)
}

function readJson(text: string) {
  const errors: ParseError[] = []
  const root = parseTree(text, errors, { allowEmptyContent: true, allowTrailingComma: true })
  check(!errors.length)
  if (root) {
    check(root.type === 'object')
    uniqueKeys(root)
  }
  return root
}

function isRecorder(node: Node): boolean {
  if (node.type === 'string') {
    // Both the standalone binary and the npm launcher (node .../index.js)
    // can appear here. Arguments may be individually quoted.
    const command = node.value.replace(/['"]/g, '')
    return /\btb[-_ ]harness(?:\b|_)/i.test(command)
      || /(?:\btb(?:\.exe)?|\.[cm]?[jt]s)\s+activity\s+(?:record|announce)\b/i.test(command)
      || (/\bactivity\s+record\b/.test(command) && command.includes('--history'))
      || /\bactivity\s+announce\s+--source\b/.test(command)
  }
  return node.children?.some(isRecorder) ?? false
}

function locate(root: Node, fragment: Json | Hook, hooks: Hook[]) {
  const path = fragment.kind === 'hook' ? ['hooks', fragment.event] : fragment.path
  check(path.length)
  let node: Node | undefined = root
  for (const key of path) {
    if (!node) return
    check(node.type === 'object')
    node = findNodeAtLocation(node, [key])
  }
  if (!node) return
  // jsonc-parser returns null-prototype objects. Normalize prototypes without
  // serializing the user's document or depending on property order.
  if (fragment.kind === 'json') {
    check(isDeepStrictEqual(structuredClone(getNodeValue(node)), fragment.value))
    return node.parent
  }
  check(node.type === 'array')
  let match: Node | undefined
  for (const entry of node.children ?? []) {
    const value = structuredClone(getNodeValue(entry))
    if (isDeepStrictEqual(value, fragment.value)) {
      check(!match)
      match = entry
    } else if (isRecorder(entry)) {
      check(hooks.some(h => h.event === fragment.event && isDeepStrictEqual(value, h.value)))
    }
  }
  return match
}

function end(node: Node) {
  return node.offset + node.length
}

// modify(..., undefined) also consumes adjacent comments. Remove only the
// matched property/array element and one separator, including a trailing comma.
function removeEntry(text: string, entry: Node): string {
  const parent = entry.parent
  check(parent?.children)
  const index = parent.children.indexOf(entry)
  const previous = parent.children[index - 1]
  const scanner = createScanner(text, true)
  scanner.setPosition(previous ? end(previous) : end(entry))
  scanner.scan()
  const offset = scanner.getTokenOffset()
  const edits = [{ offset: entry.offset, length: entry.length, content: '' }]
  if (text[offset] === ',') edits.push({ offset, length: 1, content: '' })
  return applyEdits(text, edits)
}

type Range = [offset: number, length: number]

function isJsonFragment(fragment: Fragment): fragment is Hook | Json {
  return fragment.kind === 'hook' || fragment.kind === 'json'
}

function editJson(raw: string | undefined, fragments: (Hook | Json)[], action: Action, ranges?: Range[]): Result {
  const bom = raw?.startsWith('\uFEFF') ? '\uFEFF' : ''
  let text = raw?.slice(bom.length) ?? ''
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  let root = readJson(text)
  if (!root) {
    const container = (text && !text.endsWith('\n') ? eol : '') + '{}' + eol
    ranges?.push([bom.length + text.length, container.length])
    text += container
    root = readJson(text)
    check(root)
  }
  const hooks = fragments.filter((f): f is Hook => f.kind === 'hook')
  const found: Node[] = []
  const missing: (Json | Hook)[] = []
  for (const fragment of fragments) {
    const entry = locate(root, fragment, hooks)
    if (entry) {
      // An annotation inside the managed value would be lost on removal.
      const managed = text.slice(entry.offset, end(entry))
      check(stripComments(managed) === managed)
      found.push(entry)
    } else {
      missing.push(fragment)
    }
  }
  const state = !found.length ? 'absent' : !missing.length ? 'present' : 'partial'
  if (action === 'inspect' || (action === 'uninstall' && !found.length)) return { state, text: raw }
  if (action === 'uninstall') {
    // Work backwards so earlier node offsets stay valid. Empty containers
    // may predate the installation and do not belong to the fragment.
    for (const entry of found.sort((a, b) => b.offset - a.offset)) text = removeEntry(text, entry)
  } else {
    for (const fragment of missing) {
      const path = fragment.kind === 'hook' ? ['hooks', fragment.event, -1] : fragment.path
      const edits = modify(text, path, fragment.value, {})
      if (ranges) {
        const insertion = edits[0]
        check(edits.length === 1 && insertion && insertion.length === 0 && insertion.content.length)
        ranges.push([bom.length + insertion.offset, insertion.content.length])
      }
      text = applyEdits(text, edits)
    }
  }
  const result = readJson(text)
  check(result)
  for (const f of fragments) check(!!locate(result, f, hooks) === (action !== 'uninstall'))
  return { state, text: bom + text }
}

const begin = '# BEGIN tb harness tb_workspace'
const finish = '# END tb harness tb_workspace'

function editToml(raw: string | undefined, fragment: Toml, action: Action): Result {
  const text = raw ?? ''
  const start = text.indexOf(begin)
  const present = start !== -1
  const crlf = present ? text.startsWith(begin + '\r\n', start) : text.includes('\r\n')
  const eol = crlf ? '\r\n' : '\n'
  const body = stringify({ mcp_servers: { tb_workspace: fragment.value } }).replaceAll('\n', eol)
  const block = begin + eol + body + finish + eol
  let without = text
  if (present) {
    check(text.startsWith(block, start))
    const before = text.slice(0, start)
    const after = text.slice(start + block.length)
    check(!before || before.endsWith(eol))
    // We append one separator. Keep it if later user text needs a line break.
    const prefix = before.slice(0, -eol.length)
    const separate = prefix && after && !prefix.endsWith('\n') && !/^\r?\n/.test(after)
    without = (separate ? before : prefix) + after
  }
  check(!without.includes(begin) && !without.includes(finish))
  const withBlock = present ? text : text + (text ? eol : '') + block
  // Compare both parses so a marker inside a string, an unmarked existing
  // server or extra keys attached to our table cannot change other settings.
  const base = parse(without, { integersAsBigInt: 'asNeeded' })
  const servers = base.mcp_servers ?? {}
  check(typeof servers === 'object' && !Array.isArray(servers) && !Object.hasOwn(servers, 'tb_workspace'))
  check(isDeepStrictEqual(parse(withBlock, { integersAsBigInt: 'asNeeded' }), {
    ...base, mcp_servers: { ...servers, tb_workspace: fragment.value },
  }))
  if (present) return { state: 'present', text: action === 'uninstall' ? without : raw }
  return { state: 'absent', text: action === 'install' || action === 'repair' ? withBlock : raw }
}

// UTF-16 offsets refer to the text at each insertion. Undo in reverse order
// only after checking the installed digest, then verify the original digest.
// Restoring a partial installation would leave already-present hooks behind.
export function insertions(raw: string, fragments: Fragment[]): Range[] | undefined {
  try {
    const ranges: Range[] = []
    if (!fragments.length || !fragments.every(isJsonFragment)) return
    const result = editJson(raw, fragments, 'install', ranges)
    if (result.state === 'absent' && ranges.length) return ranges
  } catch {
    return undefined
  }
}

// State always describes the original input. Ownership and file deletion are
// decided by the caller, including for exact matches found on first install.
export function edit(raw: string | undefined, fragments: Fragment[], action: Action): Result {
  try {
    const first = fragments[0]
    if (first?.kind === 'file') {
      check(fragments.length === 1 && (raw === undefined || raw === first.value))
      if (raw === undefined) return { state: 'absent', text: action === 'install' || action === 'repair' ? first.value : raw }
      // No shared container survives removing a whole extension. The caller
      // may install a new version against this result in the same plan.
      return { state: 'present', text: action === 'uninstall' ? undefined : raw }
    }
    if (first?.kind === 'toml') {
      check(fragments.length === 1)
      return editToml(raw, first, action)
    }
    check(first && fragments.every(isJsonFragment))
    return editJson(raw, fragments, action)
  } catch {
    // Parser errors can include excerpts of private configuration.
    return { state: 'conflict', text: raw }
  }
}
