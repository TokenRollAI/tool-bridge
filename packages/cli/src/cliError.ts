import type { ClientErrorKind } from '@tool-bridge/sdk/client'

/** CLI 错误:携带可选 TBError code/retryable,统一由 output.reportError 落地为退出码 1。 */
export class CliError extends Error {
  readonly code?: string
  /** 服务端的 retryable 标记；传输失败无法判断重试安全性，留空。 */
  readonly retryable?: boolean
  kind?: ClientErrorKind
  outcome?: 'unknown'
  /** Caller-generated idempotency key for recovering a task receipt. */
  requestId?: string
  /** 附加提示(如 ~feedback 已知坑),reportError 在主错误后落地。 */
  hint?: string
  /** 该 path 的 feedback 头部条目(--json 时结构化输出)。 */
  feedback?: Array<{ id: string, score: number, title: string }>
  constructor(message: string, code?: string, retryable?: boolean) {
    super(message)
    this.name = 'CliError'
    this.code = code
    this.retryable = retryable
  }
}
