import type { AgentTask } from './protocol/collaborationWire'
import type { SecretKey } from './types'
import { isKeyActive } from './auth/keyValidity'
import { checkScopes } from './auth/scope'

export const AGENT_PREFIX = 'agent:profile:'
// Reserved paths cannot be registered as user-controlled event topics.
export const inboxSignal = (agentId: string) => '~tasks/' + agentId
export const TASK_PREFIX = 'agent:task:'
export const taskRequestKey = (senderId: string, requestId: string) => 'agent:request:' + senderId + ':' + requestId
export const taskBoxPrefix = (box: 'inbox' | 'sent', keyId: string) => 'agent:' + box + ':' + keyId + ':'
export const agentPath = (name: string) => 'system/agent/' + name

/** The previous lease is checked at the write, after any wait for the profile lock. */
export interface AgentProfileCommit {
  before?: string
  next: {
    description: string
    id: string
    keyId: string
    name: string
    revision: number
    sessions: { expiresAt: string, hash: string, id: string }[]
  }
}

export function agentPrincipalActive({ next }: AgentProfileCommit, key: SecretKey | undefined, now: string) {
  return key?.id === next.keyId && isKeyActive(key, now) && checkScopes(key.scopes, agentPath(next.name), 'register')
}

export interface AgentTaskRecord {
  /** Pinned registration and receiver grant are private to the gateway. */
  projectBinding?: string
  projectDeviceKeyId?: string
  recipientKeyId: string
  revision: number
  task: AgentTask
}

/** Exact destinations are the agent URI and, only after proof, a single session URI. */
export interface PendingTaskQuery {
  limit: number
  now: string
  recipientId: string
  recipientKeyId: string
  targets: string[]
}

/** No session proof is saved on a task. Holding the profile revision stable
 * serializes close/renew with the decision made against its session leases. */
export interface AgentTaskCommit {
  agentName: string
  agentRevision: number
  before: string
  next: AgentTaskRecord
}

/** Recheck the paired principals while committing, including a sender whose
 * permission may have been withdrawn while the task was waiting offline. */
export function taskPrincipalsActive(change: AgentTaskCommit, keys: SecretKey[], now: string): boolean {
  const { task, recipientKeyId } = change.next
  const path = agentPath(change.agentName)
  const sender = keys.find(key => key.id === task.senderId)
  const recipient = keys.find(key => key.id === recipientKeyId)
  // Verification can outlive a Context grant. Check only the references
  // being disclosed by this commit, using the store's current principals.
  // Later transitions retain the original inputs without sharing them anew.
  if (change.next.revision === 1 && task.inputs?.some(ref => !sender || !checkScopes(sender.scopes, ref.path, 'read'))) return false
  if (task.state === 'completed' && task.artifacts?.some(ref => !recipient || !checkScopes(recipient.scopes, ref.path, 'read'))) return false
  if (task.project && task.state !== 'cancelled' && task.state !== 'declined') {
    const caller = task.state === 'pending' ? sender : recipient
    const project = task.project.uri.replace('device://', 'device/')
    if (!caller || !checkScopes(caller.scopes, project, 'read') || !checkScopes(caller.scopes, project, 'call')) return false
  }
  return !!sender && isKeyActive(sender, now)
    && checkScopes(sender.scopes, path, 'read') && checkScopes(sender.scopes, path, 'call')
    && (task.state === 'cancelled' || (!!recipient && isKeyActive(recipient, now)
      && checkScopes(recipient.scopes, path, 'register')))
}

/** Only immutable IDs are indexed. The task body and state have a single owner. */
export function taskIndexKeys({ task, recipientKeyId }: AgentTaskRecord): [string, string, string] {
  const suffix = String(9_999_999_999_999 - Date.parse(task.createdAt)).padStart(13, '0') + ':' + task.id
  return [
    taskRequestKey(task.senderId, task.requestId),
    taskBoxPrefix('sent', task.senderId) + suffix,
    taskBoxPrefix('inbox', recipientKeyId) + suffix,
  ]
}
