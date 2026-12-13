import { execFile } from 'node:child_process'
import { TBError } from '@tool-bridge/core'
import type { GrepOptions } from './contract'

interface Match {
  line: number
  path: string
  text: string
}

interface Source {
  path: string
  text: string
}

const BATCH_BYTES = 512 * 1024
const MAX_OUTPUT_BYTES = 128 * 1024

// Only send checked UTF-8 snapshots to rg. It never gets a directory, filename,
// user-supplied flags or ripgreprc. A later symlink swap cannot change its input.
async function run(input: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('rg', args, { timeout, maxBuffer: BATCH_BYTES + 32 * 1024 }, (error, stdout) => {
      if (!error) resolve(stdout)
      else if (error.code === 1) resolve('')
      else if (error.code === 2) reject(new TBError('invalid_argument', 'Invalid search pattern'))
      else if (error.killed) reject(new TBError('unavailable', 'Project search timed out'))
      else reject(new TBError('unavailable', 'Project search requires ripgrep (rg) on the device'))
    })
    // No matches, bad patterns and --max-count may all close the input early.
    child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') reject(new TBError('unavailable', 'Project search input failed'))
    })
    child.stdin?.end(input)
  })
}

export async function searchText(sources: AsyncIterable<Source>, pattern: string, opts: GrepOptions) {
  const limit = opts.limit ?? 100
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new TBError('invalid_argument', 'Search limit must be between 1 and 200')
  }
  if (!pattern || pattern.length > 2048 || /[\n\r]/.test(pattern) || pattern.includes('\0')) {
    throw new TBError('invalid_argument', 'Expected a single-line search pattern of at most 2048 characters')
  }
  const args = ['--no-config', '--no-heading', '--no-filename', '--color=never', '--line-number', '--column', '--crlf']
  if (opts.literal) args.push('--fixed-strings')
  if (opts.ignoreCase) args.push('--ignore-case')

  const deadline = Date.now() + 10_000
  const matches: Match[] = []
  let output = 0
  let batchBytes = 0
  let batch: Source[] = []
  let truncated = false

  // rg is line-oriented. Keep only one bounded batch and map its line numbers
  // back to project-relative paths, even when a file lacks a trailing newline.
  async function flush(): Promise<boolean> {
    const timeout = deadline - Date.now()
    if (timeout <= 0) throw new TBError('unavailable', 'Project search timed out')
    let lines = 0
    const starts = batch.map((source) => {
      const start = { path: source.path, offset: lines }
      for (const char of source.text) if (char === '\n') lines++
      return start
    })
    const text = batch.map(source => source.text).join('')
    const result = await run(text, [
      ...args, '--max-count', String(limit - matches.length + 1), '--regexp=' + pattern, '-',
    ], timeout)
    let index = 0
    for (const row of result.split('\n')) {
      if (!row) continue
      if (matches.length >= limit) return false
      const first = row.indexOf(':')
      const second = row.indexOf(':', first + 1)
      const line = Number(row.slice(0, first))
      const column = Number(row.slice(first + 1, second))
      while (index + 1 < starts.length && starts[index + 1]!.offset < line) index++
      const file = starts[index]!
      let fragment = row.slice(second + 1).replace(/\r$/, '')
      if (Buffer.byteLength(fragment) > 1024) {
        const bytes = Buffer.from(fragment)
        let left = Math.max(0, column - 201)
        while (left > 0 && (bytes[left]! & 0xc0) === 0x80) left--
        let right = Math.min(bytes.length, left + 1024)
        while (right < bytes.length && (bytes[right]! & 0xc0) === 0x80) right--
        fragment = bytes.subarray(left, right).toString()
        truncated = true
      }
      const match = { path: file.path, line: line - file.offset, text: fragment }
      output += Buffer.byteLength(JSON.stringify(match)) + 1
      if (output > MAX_OUTPUT_BYTES) return false
      matches.push(match)
    }
    batch = []
    batchBytes = 0
    return true
  }

  for await (const source of sources) {
    if (!source.text) continue
    const text = source.text.endsWith('\n') ? source.text : source.text + '\n'
    const size = Buffer.byteLength(text)
    if (batchBytes + size > BATCH_BYTES && !await flush()) return { matches, truncated: true }
    batch.push({ path: source.path, text })
    batchBytes += size
  }
  const complete = await flush()
  return { matches, truncated: truncated || !complete }
}
