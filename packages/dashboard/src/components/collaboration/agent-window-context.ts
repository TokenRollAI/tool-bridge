import type { AgentSession, TaskCreateInput } from '@tool-bridge/sdk/client'
import { createContext, type RefObject, useContext } from 'react'

interface WindowState {
  attempt: RefObject<TaskCreateInput | undefined>
  beforeChangingIdentity: (action: () => void) => void
  expired: boolean
  session?: AgentSession
  setSession: (session?: AgentSession) => void
}

export const AgentWindowContext = createContext<WindowState | null>(null)
export function useAgentWindow() {
  const state = useContext(AgentWindowContext)
  if (!state) throw new Error('Missing AgentWindowProvider')
  return state
}

export const sessionEndImpact = '进行中的任务将转为待核查，不会自动重派。仅发给此会话且还未领取的委托将失效。'
