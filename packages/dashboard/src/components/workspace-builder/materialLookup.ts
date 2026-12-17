import {
  isSensitiveWorkspaceText, pairingOrigin, parseResourceUri, parseWorkspaceMaterial, type WorkspaceMaterial,
} from '@tool-bridge/sdk/client'
import { useContext, useEffect, useRef, useState } from 'react'
import { AgentWindowContext } from '@/components/collaboration/agent-window-context'
import { useConn, useSession } from '@/lib/session-context'
import { withClient } from '@/lib/api'
import { physicalPath, publicUri } from './resources'
import { verifySource } from './manifest'

export const lookupError = '无法核对唯一来源。请检查具体条目地址、权限和网关支持情况。'

// Resolve metadata only on an explicit action. Never substitute today's version for a pasted reference.
export function useMaterialLookup() {
  const conn = useConn()
  const { revision } = useSession()
  const token = useContext(AgentWindowContext)?.session?.token
  const [loading, setLoading] = useState(false)
  const pending = useRef<AbortController | null>(null)

  function sensitive(text: string) {
    return isSensitiveWorkspaceText(text, conn.sk) || (!!token && text.includes(token))
  }

  function checked(input: unknown) {
    const ref = parseWorkspaceMaterial(input)
    const parsed = parseResourceUri(ref.uri)
    if (!parsed || !physicalPath(ref.path, parsed.name, conn.sk)
      || [ref.path, decodeURIComponent(ref.uri), ref.version, ref.sourceId].some(sensitive)) throw new Error()
    return ref
  }

  function cancel() {
    pending.current?.abort()
    pending.current = null
    setLoading(false)
  }

  useEffect(() => () => {
    if (pending.current) cancel()
  }, [revision, conn.baseUrl, conn.sk, token])

  async function read(uri: string, receive: (value: WorkspaceMaterial) => void, fail: () => void) {
    if (pending.current) return
    const controller = new AbortController()
    const { signal } = controller
    pending.current = controller
    setLoading(true)
    try {
      const address = publicUri(uri.trim(), conn.sk)
      const ref = address && parseResourceUri(address)
      if (!pairingOrigin(conn.baseUrl) || !address || !ref || ref.kind !== 'context' || !ref.selector
        || sensitive(decodeURIComponent(address))) throw new Error()
      const hit = await verifySource(conn, address, signal)
      if (signal.aborted) return
      const path = hit.path
      if (!path || hit.kind !== 'context' || hit.project || !physicalPath(path, ref.name, conn.sk)) throw new Error()
      const result = await withClient(conn, client => client.workspace.material({ path, uri: address }, { signal }))
      if (!signal.aborted) receive(checked(result))
    } catch {
      if (!signal.aborted) fail()
    } finally {
      if (pending.current === controller) {
        pending.current = null
        if (!signal.aborted) setLoading(false)
      }
    }
  }

  return { loading, read, cancel, checked, sensitive }
}
