export type Isolation = 'runsc' | 'runc'

export type WorkspaceOperation =
  | { op: 'exec'; command: string; wait: number; interactive: boolean }
  | { op: 'poll'; id: string; wait: number; input?: string; eof?: boolean; stop?: boolean }
  | { op: 'read'; path: string; limit: number }
  | { op: 'write'; path: string; data: string }
  | { op: 'browse'; options: { url?: string; path?: string; script?: string; width?: number; height?: number } }

export interface ExecutionScope {
  /** Diagnostic correlation only. Never part of workspace identity or a credential. */
  attempt?: string
  user: string
  canvas: string
  team: string
  thread: string
}

export interface Environment {
  id: string
  user: string
  canvas: string
  team: string
  thread: string
  bytes: number
  updated: number
  state: 'queued' | 'starting' | 'running' | 'stopping' | 'suspended'
  blocked: boolean
  started: number | null
  runs: number
  runtimeMs: number
  lastEvent: string
  files: string[]
}

export interface UserQuota {
  concurrency: number
  workspaces: number
}

export interface ExecutionEvent {
  attempt?: string | null
  seq: number
  at: number
  user: string
  environment: string | null
  action: string
  actor: string | null
  duration: number | null
}

export interface WorkerStatus {
  draining?: boolean
  history: ExecutionEvent[]
  capacity?: { cpus: number; freeMemory: number; freeDisk: number; maxWorkspaces: number }
  quotas?: (UserQuota & { user: string })[]
  assignedUsers?: string[]
  perUserWorkspaces: number
  runtime: Isolation
  image: string
  slots: number
  memoryMB: number
  cpus: number
  storageMB: number
  perUser: number
  retentionDays: number
  environments: Environment[]
  blockedUsers: string[]
}

export interface ExecutionOverview {
  admin: boolean
  workers: { id: string; status: WorkerStatus | null }[]
}
