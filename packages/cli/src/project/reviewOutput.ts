// Device pages may exceed the host's output budget. Count only the rows
// actually displayed when continuing, including on the zero-based first page.
function visibleRows(rows: string[]) {
  const output: string[] = []
  let remaining = 32 * 1024 - 128 // Leave room for the continuation hint.
  for (const row of rows) {
    const line = row.length > 2000 ? row.slice(0, 2000).replace(/[\uD800-\uDBFF]$/, '') + ' … [line truncated]' : row
    remaining -= Buffer.byteLength(line) + 1
    if (remaining < 0) break
    output.push(line)
  }
  return output
}

export function renderLegacyListing(rows: string[], truncated: boolean) {
  const output = visibleRows(rows)
  if (truncated || output.length < rows.length) {
    output.push('[Partial listing. Use tb workspace ls or upgrade the device.]')
  }
  return output.join('\n') || '[Empty directory]'
}

export function renderReviewRows(rows: string[], empty: string, offset: number, more: boolean, partial = false): string {
  const output = visibleRows(rows)
  if (more || output.length < rows.length) {
    output.push(`[Truncated. Continue with offset=${offset + output.length}.${partial ? ' Matches may be excerpts.' : ''}]`)
  } else if (partial) {
    output.push('[Match text shortened. Use read for the complete line.]')
  }
  return output.join('\n') || empty
}

export function renderNumberedText(content: string, offset: number, limit: number, range?: { nextOffset?: number }) {
  const lines = content.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const start = range ? 0 : offset - 1
  const rows = lines.slice(start, start + limit).map((line, i) => `${offset + i}\t${line}`)
  return renderReviewRows(rows, '[End of file]', offset, range?.nextOffset !== undefined || start + limit < lines.length)
}
