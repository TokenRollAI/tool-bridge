import { z } from 'zod/v4'

interface Pi {
  on(event: 'session_start', handler: (event: unknown, ctx: {
    ui: { notify(message: string, type: 'info' | 'warning'): void }
  }) => void): void
  on(event: 'session_shutdown', handler: () => void): void
  sendMessage(
    message: { content: string, customType: string, display: boolean },
    options: { deliverAs: 'nextTurn', triggerTurn: false },
  ): void
}

const id = z.uuid()

// The parent owns the authenticated subscription. A notice is not an
// instruction, so never send a user prompt or steer an in-flight turn.
export default function inboxPi(pi: Pi) {
  let receive: ((value: unknown) => void) | undefined
  pi.on('session_start', (_, ctx) => {
    if (!process.connected || !process.send || receive) return
    receive = (value) => {
      if (value === 'tool-bridge-inbox-stopped') {
        ctx.ui.notify('Tool Bridge 提醒已停止。请核对网关连接与身份后重新订阅。', 'warning')
        return
      }
      const task = id.safeParse(value)
      if (!task.success) return
      const content = `Tool Bridge · 待领取任务。用 tb task get ${task.data} 核对来源与权限。`
      ctx.ui.notify(content, 'info')
      pi.sendMessage({ customType: 'tool-bridge-inbox', content, display: false }, {
        triggerTurn: false, deliverAs: 'nextTurn',
      })
    }
    process.on('message', receive)
    process.send('tool-bridge-inbox-ready')
  })
  pi.on('session_shutdown', () => {
    if (receive) process.off('message', receive)
    receive = undefined
  })
}
