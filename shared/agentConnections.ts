export interface ConnectionOrganization {
  id: string
  name: string
}

/** The secret is returned once, on creation. Only a short prefix is listed. */
export interface AgentKeyInfo {
  id: string
  name: string
  start: string
  createdAt: number
  lastUsedAt: number | null
  organization?: ConnectionOrganization | null
}

/** One OAuth client with a live access or refresh token for this account. */
export interface McpConnectionInfo {
  clientId: string
  name: string
  connectedAt: number
  lastUsedAt: number | null
  /** OAuth scopes granted to the client's live tokens. Canvas access follows the member's permissions. */
  scopes: string[]
  organization: ConnectionOrganization | null
}
