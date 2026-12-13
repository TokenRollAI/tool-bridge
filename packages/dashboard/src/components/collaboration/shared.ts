import type { ToolBridgeClient } from '@tool-bridge/sdk/client'
import { useEffect, useRef, useState } from 'react'
import { ApiError, withClient } from '@/lib/api'
import { useConn } from '@/lib/session-context'

export function collaborationError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return '请使用有效的访问密钥连接网关。'
    if (error.code === 'permission_denied') return '当前身份没有权限，请检查 Agent 的访问范围或切换连接。'
    if (error.code === 'invalid_argument') return '请检查 Agent 名称、目标地址和输入内容。'
    if (error.code === 'rate_limited') return '操作过于频繁，请稍后再试。'
    if (error.status === 404) return '目标不存在或不可见，请核对地址或刷新列表。'
    if (error.status === 409) return '目标已存在或状态已变更，请刷新后核对。'
  }
  return '无法确认结果，请检查连接后刷新或重试。'
}

// Writes with private proof bypass the query and mutation caches entirely.
export function useCollaborationAction() {
  const conn = useConn()
  const current = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => current.current?.abort(), [])

  async function run<T>(
    send: (client: ToolBridgeClient, options: { signal: AbortSignal }) => Promise<T>,
    receive: (result: T) => void,
  ) {
    if (current.current) return
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setError('')
    setBusy(true)
    try {
      const result = await withClient(conn, client => send(client, { signal }))
      if (!signal.aborted) receive(result)
    } catch (cause) {
      if (!signal.aborted) setError(collaborationError(cause))
    } finally {
      current.current = null
      if (!signal.aborted) setBusy(false)
    }
  }

  return { run, busy, error }
}

export function localTime(iso: string) {
  return new Date(iso).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
}
