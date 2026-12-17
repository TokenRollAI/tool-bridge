import type { ToolBridgeClient } from '@tool-bridge/sdk/client'
import { useEffect, useRef, useState } from 'react'
import { ApiError, withClient } from '@/lib/api'
import { useConn } from '@/lib/session-context'

type CollaborationStep = 'claim' | 'complete' | 'create' | 'materials'

export function collaborationError(error: unknown, step?: CollaborationStep) {
  if (error instanceof ApiError) {
    if (error.status === 401) return '请使用有效的访问密钥连接网关。'
    if (step === 'materials') {
      if (error.code === 'conflict') return '材料来源、版本或委托状态已变化。请先核对委托记录，再确认引用和项目版本。'
      if ([403, 404].includes(error.status)) return '无法核验委托，请检查当前身份的材料读取权限和任务授权。'
      if (error.code === 'unavailable') return '暂时无法核验，请检查材料格式和网关支持情况。'
    } else if (step) {
      if (error.code === 'conflict') {
        if (step === 'complete') return '项目版本或委托状态已变化。请刷新状态。若版本已变，可填写原因并拒绝任务，再请委托方按新版本重发。'
        if (step === 'claim') return '项目版本或委托状态已变化。请刷新状态。若版本已变，请联系委托方取消原任务并按新版本重发。'
        return '项目版本或请求状态已变化。请先核对已发出的委托，再重新查找项目。'
      }
      if (error.code === 'permission_denied') return '无法核验项目。请核对 Agent 权限和设备上的目录授权，委托不会自动开放目录。'
      if (error.status === 404 || error.code === 'unavailable') return '暂时无法核验项目，请检查设备在线状态、项目地址和访问权限后重试。'
    }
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
    step?: CollaborationStep,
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
      if (!signal.aborted) setError(collaborationError(cause, step))
    } finally {
      current.current = null
      if (!signal.aborted) setBusy(false)
    }
  }

  return { run, busy, error, clearError: () => setError('') }
}

export function localTime(iso: string) {
  return new Date(iso).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
}
