import { TBError } from '@tool-bridge/core'
import { z } from 'zod/v4'

export const projectNameSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/)
export const deviceNameSchema = z.string().regex(/^[a-z0-9_][a-z0-9._-]*$/)

/** A grant belongs to one gateway origin. Never silently drop a proxy prefix or downgrade TLS. */
export function projectOrigin(baseUrl: string): string {
  const url = URL.parse(baseUrl)
  if (url && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
    && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    return url.origin
  }
  throw new TBError('invalid_argument', 'Project gateway must be an HTTPS origin (HTTP only on loopback), without credentials, path, query or fragment')
}
