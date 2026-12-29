import { AGENT_ROLES, DEFAULT_ROLE_ID, mentionedRoles, type Roster } from '../../shared/agents'

/** The same ordered team for a brief submitted from Home or from its canvas. */
export function promptPipeline(text: string, roster: Roster = AGENT_ROLES) {
  const ids = mentionedRoles(text, roster).map((role) => role.id)
  return { agents: ids.length ? ids : [DEFAULT_ROLE_ID], mentions: ids.length }
}

/**
 * The home composer's pure parts: it starts a fresh canvas from a prompt and
 * queues that prompt as the first board card, optionally asking for several
 * drafts of the same brief so there is something to iterate between.
 */

/** One draft passes the original brief through unchanged. */
export const DRAFT_OPTIONS = [1, 2, 3, 4] as const
/** a whole number of drafts, at least one */
export type DraftCount = number
export const DEFAULT_DRAFTS: DraftCount = 1
export const DRAFTS_STORAGE_KEY = 'tondo-home-drafts'

const MAX_CANVAS_NAME = 48

export function isDraftCount(value: unknown): value is DraftCount {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

/** A count typed into the menu's field: a whole number of at least one; null when nothing usable was typed. */
export function parseDraftCount(text: string): DraftCount | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const n = Number(trimmed)
  return isDraftCount(n) ? n : null
}

/** The canvas takes its name from the prompt's first line, cut at a word
 *  boundary so a long brief does not become a long tab title. */
export function canvasNameFromPrompt(text: string): string {
  const line = text.trim().split(/\r?\n/)[0]?.replace(/\s+/g, ' ').trim()
  if (!line) return 'Untitled canvas'
  if (line.length <= MAX_CANVAS_NAME) return line
  const cut = line.slice(0, MAX_CANVAS_NAME)
  const space = cut.lastIndexOf(' ')
  return `${(space > MAX_CANVAS_NAME / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/** The card the agent picks up. One draft is the prompt as written; more
 *  than one asks for that many distinct takes, each in its own frame. */
export function draftsCardTitle(text: string, drafts: DraftCount): string {
  const prompt = text.trim()
  if (drafts <= 1) return prompt
  return `Make ${drafts} distinct drafts of this, each as its own frame side by side, so they can be compared:\n\n${prompt}`
}

/** Only count the composer's own header. Ordinary prompts can mention any number. */
export function requestedDrafts(status: string): number | undefined {
  const count = /^Make (\d+) distinct drafts /.exec(status)?.[1]
  const drafts = count && parseDraftCount(count)
  return drafts && drafts > 1 && status.startsWith(draftsCardTitle('', drafts)) ? drafts : undefined
}

export function readStoredDrafts(storage: Pick<Storage, 'getItem'> | undefined): DraftCount {
  try {
    const raw = storage?.getItem(DRAFTS_STORAGE_KEY)
    const n = raw === null || raw === undefined ? NaN : Number(raw)
    return isDraftCount(n) ? n : DEFAULT_DRAFTS
  } catch {
    return DEFAULT_DRAFTS
  }
}
