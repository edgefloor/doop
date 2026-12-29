import { describe, expect, it } from 'vitest'
import { AGENT_ROLES } from '../shared/agents'
import {
  DEFAULT_DRAFTS,
  DRAFTS_STORAGE_KEY,
  canvasNameFromPrompt,
  draftsCardTitle,
  parseDraftCount,
  promptPipeline,
  requestedDrafts,
  readStoredDrafts,
} from '../src/lib/homePrompt.ts'

describe('home composer', () => {
  it('names the canvas after the prompt, cut at a word', () => {
    expect(canvasNameFromPrompt('  Landing page for a bakery  ')).toBe('Landing page for a bakery')
    expect(canvasNameFromPrompt('first line\nsecond line')).toBe('first line')
    expect(canvasNameFromPrompt('')).toBe('Untitled canvas')
    const long = 'Design a pricing page with three tiers, annual toggle, FAQ and a comparison table'
    const name = canvasNameFromPrompt(long)
    expect(name.endsWith('…')).toBe(true)
    expect(name.length).toBeLessThanOrEqual(49)
    expect(name).toBe('Design a pricing page with three tiers, annual…')
  })

  it('passes one draft through and asks for several otherwise', () => {
    expect(draftsCardTitle(' a hero ', readStoredDrafts(undefined))).toBe('a hero')
    expect(draftsCardTitle(' a hero ', 1)).toBe('a hero')
    expect(draftsCardTitle('a hero', 3)).toMatch(/^Make 3 distinct drafts .*\n\na hero$/s)
  })

  it('routes Home briefs in mention order, including a workspace handle shadowing Orbit', () => {
    const team = [
      ...AGENT_ROLES,
      { id: 'orbit', custom: true, name: 'Team designer', color: '#333', blurb: '', brief: '' },
    ]
    expect(promptPipeline('@orbit @copy @polish @copy', team).agents).toEqual(['orbit', 'copy', 'polish'])
    expect(promptPipeline('@orbit @copy').agents).toEqual(['doop', 'copy'])
    expect(promptPipeline('Design the cover')).toEqual({ agents: ['doop'], mentions: 0 })
  })

  it('only counts drafts from the composer header', () => {
    expect(requestedDrafts(draftsCardTitle('sample', 2))).toBe(2)
    expect(requestedDrafts('Make 3 distinct drafts into one page')).toBeUndefined()
    expect(requestedDrafts('Make 100 icons')).toBeUndefined()
  })

  it('reads the stored draft count and falls back to the default', () => {
    const store = (value: string | null) => ({ getItem: () => value })
    expect(readStoredDrafts(store('2'))).toBe(2)
    expect(readStoredDrafts(store('9'))).toBe(9)
    expect(readStoredDrafts(store('99'))).toBe(99)
    expect(readStoredDrafts(store('2.5'))).toBe(DEFAULT_DRAFTS)
    expect(readStoredDrafts(store('0'))).toBe(DEFAULT_DRAFTS)
    expect(readStoredDrafts(store(null))).toBe(DEFAULT_DRAFTS)
    expect(readStoredDrafts(undefined)).toBe(DEFAULT_DRAFTS)
    expect(DRAFTS_STORAGE_KEY).toBe('tondo-home-drafts')
  })

  it('reads a typed draft count', () => {
    expect(parseDraftCount(' 7 ')).toBe(7)
    expect(parseDraftCount('40')).toBe(40)
    expect(parseDraftCount('0')).toBeNull()
    expect(parseDraftCount('')).toBeNull()
    expect(parseDraftCount('2.5')).toBeNull()
    expect(parseDraftCount('-3')).toBeNull()
  })
})
