import { inboxSignal, type StateStore } from '@tool-bridge/core'

// Embedded gateways have no PostgreSQL listener. Keep only transient wakes,
// scoped to the store. The inbox itself is the sole source of task data.
const signals = new WeakMap<StateStore, EventTarget>()
export function wakeInbox(store: StateStore, agentId: string) {
  signals.get(store)?.dispatchEvent(new Event(inboxSignal(agentId)))
}

export function localSource(store: StateStore) {
  const events = signals.get(store) ?? new EventTarget()
  signals.set(store, events)
  return {
    watch(path: string, wake: () => void) {
      events.addEventListener(path, wake)
      return () => events.removeEventListener(path, wake)
    },
  }
}
