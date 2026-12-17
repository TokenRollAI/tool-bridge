import { isSensitiveWorkspaceText } from '@tool-bridge/sdk/client'
import { CliError } from '../http'

export type FactSource = 'activity' | 'tasks' | 'work' | 'journal' | 'github' | 'codex' | 'agy' | 'topic'

export function safeLabel(value: string, key?: string) {
  return isSensitiveWorkspaceText(value, key) || /[/\\]|[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i.test(value)
    ? '[redacted]'
    : value
}

// Never expose native errors, upstream messages or arbitrary server error codes.
export function failureCode(error: unknown) {
  if (error instanceof CliError) {
    switch (error.code) {
      case 'permission_denied':
      case 'unauthenticated':
      case 'not_found':
      case 'invalid_argument':
      case 'conflict': return error.code
    }
  }
  return 'unavailable'
}

export function failedSource<S extends FactSource>(source: S, error: unknown) {
  return {
    source, observedAt: new Date().toISOString(), error: failureCode(error),
    coverage: source === 'topic'
      ? { mode: 'cursor' as const, complete: false }
      : { mode: 'snapshot' as const, complete: false, history: false },
  }
}

export async function observe<S extends FactSource, T>(source: S, read: () => Promise<T> | T) {
  try {
    const result = await read()
    return { source, observedAt: new Date().toISOString(), ...result }
  } catch (error) {
    return failedSource(source, error)
  }
}

export function snapshot<T>(items: T[], countsOnly: boolean, complete = true) {
  return {
    coverage: { mode: 'snapshot' as const, complete, history: false },
    counts: { total: items.length },
    ...(!countsOnly && { items }),
  }
}

// Only for validated, finite enums. Free-form labels never become count keys.
export function tally(values: string[]) {
  const counts: Record<string, number> = {}
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1
  return counts
}
