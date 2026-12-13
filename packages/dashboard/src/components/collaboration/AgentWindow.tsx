import type { AgentSession, TaskCreateInput } from '@tool-bridge/sdk/client'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ConfirmAction } from '@/components/ConfirmAction'
import { useSession } from '@/lib/session-context'
import { AgentWindowContext, sessionEndImpact } from './agent-window-context'

function WindowScope({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AgentSession>()
  const [expired, setExpired] = useState(false)
  const [leave, setLeave] = useState<() => void>()
  const attempt = useRef<TaskCreateInput | undefined>(undefined)

  useEffect(() => {
    if (!session) return
    const timer = window.setTimeout(() => {
      setSession(undefined)
      setExpired(true)
    }, Math.max(0, Date.parse(session.expiresAt) - Date.now()))
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('beforeunload', warn)
    }
  }, [session])

  return (
    <AgentWindowContext.Provider value={{
      session, expired, attempt,
      setSession(next) {
        setExpired(false)
        setSession(next)
      },
      beforeChangingIdentity(action) {
        if (session) setLeave(() => action)
        else action()
      },
    }}
    >
      {children}
      {leave && (
        <ConfirmAction
          actionLabel="仍要离开"
          description={`离开后无法恢复此窗口的会话凭据。会话到期时，${sessionEndImpact}`}
          onConfirm={leave}
          onOpenChange={next => !next && setLeave(undefined)}
          open
          title="离开当前 Agent 会话？"
        />
      )}
    </AgentWindowContext.Provider>
  )
}

// Keep proof and the last unacknowledged request in this tab only. The shell
// survives in-app navigation, but even changing credentials in place resets it.
export function AgentWindowProvider({ children }: { children: ReactNode }) {
  const { active, revision } = useSession()
  return <WindowScope key={JSON.stringify([active?.id, active?.baseUrl, revision])}>{children}</WindowScope>
}
