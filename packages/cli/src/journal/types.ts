export type Source = 'codex' | 'agy'

/** In-memory only. Never persist or print a source row. Timestamps are epoch milliseconds. */
export interface LocalSignal {
  branch?: string
  id: string
  origin?: string
  source: Source
  title?: string
  updatedAt: number
}

export interface LocalPage {
  items: LocalSignal[]
  more: boolean
}

export interface Repo {
  repo: string
  root: string
}

export interface Pull {
  branch: string
  closedAt?: number
  createdAt: number
  fork: boolean
  head: string
  number: number
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  title?: string
  updatedAt: number
  url: string
}

export interface PullPage {
  defaultBranch: string
  items: Pull[]
  login: string
  more: boolean
}
