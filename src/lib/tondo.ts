import { createContext, useContext } from 'react'
export type Config = { hosted: boolean; source: string; join: string; manage: string; support: string; mcp: string }
export type Organization = { id: string; name: string; capacity: number; role: string }
export const Hosted = createContext<{ config: Config; org: Organization } | null>(null)
export const useTondo = () => useContext(Hosted)
