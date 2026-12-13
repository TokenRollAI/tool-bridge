import type { ReadRange } from './contract'

// Keep original line endings, including a final unterminated line. The version
// always covers the whole file, even when the device sends a single line.
export function lineRange(file: { content: string, version: string }, { offset, limit }: ReadRange) {
  const { content, version } = file
  let start = 0
  for (let line = 1; line < offset && start < content.length; line++) {
    const newline = content.indexOf('\n', start)
    start = newline < 0 ? content.length : newline + 1
  }
  let end = start
  for (let count = 0; count < limit && end < content.length; count++) {
    const newline = content.indexOf('\n', end)
    end = newline < 0 ? content.length : newline + 1
  }
  return {
    content: content.slice(start, end), version, offset,
    ...(end < content.length && { nextOffset: offset + limit }),
  }
}
