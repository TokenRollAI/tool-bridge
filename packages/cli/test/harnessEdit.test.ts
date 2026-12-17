import { parse, type ParseError } from 'jsonc-parser'
import { describe, expect, it } from 'vitest'
import { parse as toml } from 'smol-toml'
import { edit, type Fragment, insertions } from '../src/harness/edit'

function hook(event: string, command = '/bin/tb activity record dev --history --source codex') {
  return { kind: 'hook' as const, event, value: { hooks: [{ type: 'command', command, timeout: 5 }] } }
}

const stop = hook('Stop')
const start = hook('SessionStart')
const server = { command: '/bin/tb', args: ['workspace', 'mcp'] }
const mcp = { kind: 'json' as const, path: ['mcpServers', 'tb_workspace'], value: server }
const codex = { kind: 'toml' as const, value: server }
const agy = { kind: 'json' as const, path: ['tb_workspace'], value: { Stop: stop.value.hooks } }
const pi = { kind: 'file' as const, value: 'export default function extension() {}\n' }

function conflict(raw: string, fragments: Fragment[]) {
  for (const action of ['install', 'inspect', 'repair', 'uninstall'] as const) {
    expect(edit(raw, fragments, action)).toEqual({ text: raw, state: 'conflict' })
  }
}

function json(text: string) {
  const errors: ParseError[] = []
  const result = parse(text, errors, { allowTrailingComma: true })
  expect(errors).toEqual([])
  return result
}

describe('harness fragment ownership', () => {
  it.each([[stop, start], [mcp], [agy], [codex], [pi]].map(fragments => ({ fragments })))('reports pre-edit state for $fragments', ({ fragments }) => {
    for (const action of ['inspect', 'uninstall'] as const) {
      expect(edit(undefined, fragments, action)).toEqual({ text: undefined, state: 'absent' })
    }
    const installed = edit(undefined, fragments, 'install')
    expect(installed.state).toBe('absent')
    expect(installed.text).toBeTruthy()
    expect(edit(undefined, fragments, 'repair')).toEqual(installed)
    for (const action of ['install', 'inspect', 'repair'] as const) {
      expect(edit(installed.text, fragments, action)).toEqual({ text: installed.text, state: 'present' })
    }
    const removed = edit(installed.text, fragments, 'uninstall')
    expect(removed.state).toBe('present')
    expect(edit(removed.text, fragments, 'inspect').state).toBe('absent')
  })

  it('never replaces an existing Pi extension unless the entire file matches', () => {
    conflict(pi.value + '// keep\n', [pi])
    conflict('', [pi])
    const removed = edit(pi.value, [pi], 'uninstall')
    expect(removed).toEqual({ state: 'present', text: undefined })
    const next = { ...pi, value: pi.value + '// new version\n' }
    expect(edit(removed.text, [next], 'repair')).toEqual({ state: 'absent', text: next.value })
  })
})

describe('exact JSONC restoration', () => {
  it.each([
    '{"unrelatedKey":"private"}',
    '{"hooks":{}, "mcpServers":{}}',
    '{"hooks":{"Stop":[ /* reserved */ ], "SessionStart":[]}, "other":true}',
    '{"hooks":{"Stop":[{"user":true},]},\n/*keep this\n comment*/ "other":1,}',
    '\uFEFF{\r\n  "unrelatedKey":"🦊",\r\n  "hooks": {"Stop": []}\r\n}\r\n',
    '// settings only',
    '',
  ])('undoes only recorded insertions, restoring %j verbatim', (raw) => {
    const parts = [mcp, stop, start, agy]
    const installed = edit(raw, parts, 'install')
    expect(installed.state).toBe('absent')
    expect(edit(raw, parts, 'repair')).toEqual(installed)
    const ranges = insertions(raw, parts)!
    expect(ranges.length).toBeGreaterThanOrEqual(parts.length)
    let text = installed.text!
    for (const range of ranges.toReversed()) {
      expect(range).toEqual([expect.any(Number), expect.any(Number)])
      const [offset, length] = range
      expect(offset).toBeGreaterThanOrEqual(0)
      expect(length).toBeGreaterThan(0)
      expect(offset + length).toBeLessThanOrEqual(text.length)
      text = text.slice(0, offset) + text.slice(offset + length)
    }
    expect(text).toBe(raw)
  })

  it('omits ranges for partial, present, conflicting or unsupported inputs', () => {
    const partial = edit('{}', [stop], 'install').text!
    expect(insertions(partial, [stop, start])).toBeUndefined()
    expect(insertions(partial, [stop])).toBeUndefined()
    expect(insertions('{"mcpServers":{"tb_workspace":{}}}', [start, mcp])).toBeUndefined()
    expect(insertions('{"bad"', [stop])).toBeUndefined()
    expect(insertions('{}', [])).toBeUndefined()
    expect(insertions('', [pi])).toBeUndefined()
  })
})

describe('local JSONC edits', () => {
  it('keeps a comment-only file and empty parent containers', () => {
    const raw = '// local settings'
    expect(edit(raw, [mcp], 'inspect')).toEqual({ state: 'absent', text: raw })
    const installed = edit(raw, [mcp], 'install').text!
    expect(installed.startsWith(raw + '\n')).toBe(true)
    expect(json(installed)).toEqual({ mcpServers: { tb_workspace: server } })
    const empty = '{"hooks":{"Stop":[/* reserved */]},"mcpServers":{}}'
    const added = edit(empty, [stop, mcp], 'install').text!
    expect(edit(added, [stop, mcp], 'uninstall').text).toBe(empty)
  })

  it('compares complete objects independently of key order and preserves the original text', () => {
    const raw = '{"mcpServers":{"tb_workspace":{"args":["workspace","mcp"],"command":"/bin/tb"},}}'
    expect(edit(raw, [mcp], 'repair')).toEqual({ state: 'present', text: raw })
    expect(edit(raw, [mcp], 'uninstall').text).toBe('{"mcpServers":{}}')
    conflict(raw.replace('"args"', '"enabled":true,"args"'), [mcp])
  })

  it('preserves comments, whitespace, large numbers, trailing commas, BOM and unrelated hooks', () => {
    const raw = '\uFEFF{\r\n  // user\r\n  "id": 9007199254740993, "hooks":{"Stop":[{"hooks":[]}, /*keep*/],},\r\n}\r\n'
    const installed = edit(raw, [stop], 'install').text!
    expect(json(installed.slice(1)).hooks.Stop).toEqual([{ hooks: [] }, stop.value])
    expect(edit(installed, [stop], 'uninstall')).toEqual({ text: raw, state: 'present' })
  })

  it('preserves comments around a deleted element and any later entries', () => {
    const raw = '{"hooks":{"Stop":[/*a*/' + JSON.stringify(stop.value) + '/*b*/,//c\n {"user":true}]}}'
    const out = edit(raw, [stop], 'uninstall').text!
    expect(out).toContain('/*a*//*b*///c')
    expect(json(out).hooks.Stop).toEqual([{ user: true }])
  })

  it('keeps hooks added before and after installation, including comments spanning the separator', () => {
    const first = hook('Stop', 'notify --url https://example.invalid').value
    const last = hook('Stop', 'local-log').value
    const raw = JSON.stringify({ hooks: { Stop: [first] } })
    const installed = edit(raw, [stop], 'install').text!
    const note = '/* keep this comma ,\n   and this ] */'
    const updated = installed.replace(JSON.stringify(first), JSON.stringify(first) + note)
      .replace(JSON.stringify(stop.value), JSON.stringify(stop.value) + ',\n' + JSON.stringify(last))
    expect(json(updated).hooks.Stop).toEqual([first, stop.value, last])
    for (const action of ['inspect', 'install', 'repair'] as const) {
      expect(edit(updated, [stop], action)).toEqual({ state: 'present', text: updated })
    }
    const removed = edit(updated, [stop], 'uninstall')
    expect(removed.state).toBe('present')
    expect(removed.text).toContain(note)
    expect(json(removed.text!).hooks.Stop).toEqual([first, last])
    expect(edit(removed.text, [stop], 'uninstall')).toEqual({ state: 'absent', text: removed.text })
  })

  it('blocks a changed command in an installed event without touching the other events', () => {
    const installed = edit(undefined, [start, stop], 'install').text!
    const changed = installed.replace('record dev --history', 'record dev --context --history')
    conflict(changed, [start, stop])
    conflict(installed.replace('"timeout"', '/* keep\n this */"timeout"'), [start, stop])
  })

  it('distinguishes comments inside an MCP entry from literal comment delimiters in its arguments', () => {
    const part = { ...mcp, value: { ...server, args: ['https://example.invalid', '/* literal */'] } }
    const installed = edit(undefined, [part], 'install').text!
    expect(edit(installed, [part], 'repair')).toEqual({ state: 'present', text: installed })
    conflict(installed.replace('"args"', '/* user\n annotation */ "args"'), [part])
    conflict(installed.replace('"args"', '"env":{"LOCAL":"keep"},"args"'), [part])
  })

  it('repairs only missing fragments across multiple events and one shared event', () => {
    const second = hook('Stop', '/bin/tb activity record dev --source codex --project web')
    const parts = [start, stop, second, mcp]
    const partial = edit('{"hooks":{"Stop":[{"user":true}]}}', [stop], 'install').text!
    expect(edit(partial, parts, 'inspect')).toEqual({ text: partial, state: 'partial' })
    const repaired = edit(partial, parts, 'repair')
    expect(repaired.state).toBe('partial')
    expect(json(repaired.text!)).toEqual({
      hooks: { Stop: [{ user: true }, stop.value, second.value], SessionStart: [start.value] },
      mcpServers: { tb_workspace: server },
    })
    expect(edit(repaired.text, parts, 'install')).toEqual({ state: 'present', text: repaired.text })
    expect(json(edit(repaired.text, parts, 'uninstall').text!).hooks.Stop).toEqual([{ user: true }])
    expect(edit(partial, parts, 'uninstall').state).toBe('partial')
  })

  it('preserves arbitrary keys and user additions alongside managed JSON entries', () => {
    const raw = '{"mcpServers":{"__proto__":1, /*local*/}, "other":1}'
    const installed = edit(raw, [mcp, agy], 'install').text!
    const appended = installed.replace('"other":1', '"other":2, "user":true')
    expect(edit(appended, [mcp, agy], 'uninstall').text).toBe(raw.replace('"other":1', '"other":2, "user":true'))
    const annotated = installed.replace('"command"', '/*private*/"command"')
    conflict(annotated, [mcp, agy])
  })

  it('reports duplicate keys, malformed documents, scalar parents and occupied slots without a partial write', () => {
    for (const raw of [
      '{"x":{"a":0,"\\u0061":1}}', '{"hooks":{},"hooks":{}}', '{"secret":"private"', '[{}]', 'null',
      '{"hooks":[]}', '{"hooks":{"Stop":false}}', '{"mcpServers":null}', '{"mcpServers":{"tb_workspace":{}}}',
      '{"tb_workspace":{"custom":true}}',
    ]) conflict(raw, [start, stop, mcp, agy])
  })

  it('refuses exact duplicates and changes to the recorder even if another event matches', () => {
    for (const entry of [
      { ...stop.value, matcher: 'custom' },
      hook('Stop', '\'/bin/tb\' \'activity\' \'record\' team').value,
      hook('Stop', '/bin/node /opt/cli/dist/index.js activity record dev --context').value,
      hook('Stop', '/tools/local-build activity record dev --history --context').value,
      hook('Stop', 'changed # tb-harness').value,
    ]) conflict(JSON.stringify({ hooks: { SessionStart: [start.value], Stop: [entry] } }), [start, stop])
    conflict(JSON.stringify({ hooks: { Stop: [stop.value, stop.value] } }), [stop])
  })
})

describe('marked TOML sections', () => {
  it.each(['', '# personal', 'model = "a"\n', '[mcp_servers]\n', '# keep\r\n[mcp_servers.other]\r\ncommand = "tool"\r\n'])('round trips %j exactly', (raw) => {
    const installed = edit(raw, [codex], 'install').text!
    expect(installed.startsWith(raw)).toBe(true)
    expect(installed).toContain('[mcp_servers.tb_workspace]')
    expect(toml(installed)).toMatchObject({ mcp_servers: { tb_workspace: server } })
    expect(edit(installed, [codex], 'uninstall')).toEqual({ state: 'present', text: raw })
  })

  it('keeps later tables and uses the TOML serializer for arbitrary arguments', () => {
    const part = { kind: 'toml' as const, value: { command: 'a"b', args: ['a\\b', '#c', '雪'] } }
    const raw = 'model = "a"'
    const installed = edit(raw, [part], 'install').text!
    const after = '[user]\nflag = true\n'
    expect(edit(installed + after, [part], 'uninstall').text).toBe(raw + '\n' + after)
    expect(edit(installed + '\n' + after, [part], 'uninstall').text).toBe(raw + '\n' + after)
    expect(edit(installed + '\r\n' + after, [part], 'uninstall').text).toBe(raw + '\r\n' + after)
  })

  it('refuses forged, edited, unmarked or malformed sections', () => {
    const installed = edit(undefined, [codex], 'install').text!
    for (const raw of [
      installed.replace('/bin/tb', '/bin/other'), installed.replace('BEGIN', 'changed'),
      installed + 'enabled = true\n', installed + '[mcp_servers.tb_workspace.env]\nLOCAL = "keep"\n', installed + installed,
      'x = """\n' + installed + '"""\n', 'x = "secret', 'mcp_servers = false',
      '[mcp_servers."tb_workspace"]\ncommand="/bin/tb"\nargs=["workspace","mcp"]',
    ]) conflict(raw, [codex])
  })
})
