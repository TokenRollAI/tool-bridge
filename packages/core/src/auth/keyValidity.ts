import type { SecretKey, Timestamp } from '../types'

/** 认证层有效性:disabled 或 expiresAt 已过 → 视同禁用。 */
export function isKeyActive(key: Pick<SecretKey, 'disabled' | 'expiresAt'>, now: Timestamp): boolean {
  if (key.disabled) return false
  const nowTimestamp = Date.parse(now)
  if (!Number.isFinite(nowTimestamp)) return false
  if (key.expiresAt !== undefined) {
    const expiresTimestamp = Date.parse(key.expiresAt)
    if (!Number.isFinite(expiresTimestamp) || expiresTimestamp <= nowTimestamp) return false
  }
  return true
}
