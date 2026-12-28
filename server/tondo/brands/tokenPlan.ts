import type { BrandConflict, BrandDecisions, BrandTokenChange } from '../../../shared/brands.ts'
import { stableJson } from '../../../shared/components.ts'
import {
  aliasOf,
  MAX_TOKEN_THEMES,
  MAX_TOKENS,
  type DesignToken,
  type DesignTokenInput,
  type TokenEdit,
} from '../../../shared/designTokens.ts'
import { createTokensIn, setTokensIn, type TokenStore } from '../../../shared/tokenCommands.ts'
import { upsertTokens } from '../../tokenState.ts'
import { BrandError, StaleBrandReview } from './errors.ts'

function same(a: DesignTokenInput | undefined, b: DesignTokenInput | undefined) {
  return a?.value === b?.value && a?.type === b?.type && stableJson(a?.themes ?? {}) === stableJson(b?.themes ?? {})
}

function aliases(token: DesignTokenInput) {
  return [token.value, ...Object.values(token.themes ?? {})].map(aliasOf).filter((name) => name !== null)
}

// Local edits can change which of two removed tokens aliases the other.
// Release dependants first, following the canvas rather than the old kit.
function deletions(removed: Map<string, DesignTokenInput>) {
  const ordered = new Set<string>()
  const pending = new Set<string>()
  function visit(name: string) {
    const token = removed.get(name)
    if (!token || ordered.has(name) || pending.has(name)) return
    pending.add(name)
    for (const target of aliases(token)) visit(target)
    pending.delete(name)
    ordered.add(name)
  }
  for (const name of removed.keys()) visit(name)
  return Array.from(ordered, (name) => ({ name, delete: true })).reverse()
}

// A valid kit and a valid canvas can form a broken alias chain when mixed.
// Check the actual command sequence on private data, including theme overrides.
function tokenProblem(live: DesignToken[], themes: string[], create: DesignTokenInput[], edits: TokenEdit[]) {
  const tokens = structuredClone(live)
  const store: TokenStore = {
    tokens: () => tokens,
    themes: () => themes,
    setTokens: (inputs, by) => upsertTokens(tokens, inputs, by, 0),
    setThemes: (names) => {
      themes = names
    },
    deleteToken: (name) => {
      tokens.splice(
        tokens.findIndex((t) => t.name === name),
        1,
      )
    },
    restyleFrames: () => 0,
    components: () => [],
    saveComponent() {},
    renameToken() {},
    renameTheme() {},
  }
  const problem =
    createTokensIn(store, create, '').results.find((r) => r.result === 'error') ??
    setTokensIn(store, edits, '').results.find((r) => r.result === 'error')
  return problem
}

export function planTokens(
  live: DesignToken[],
  themes: string[],
  base: DesignTokenInput[],
  desired: DesignTokenInput[],
  canResolve: boolean,
  decisions: BrandDecisions,
) {
  const current = new Map(live.map((t) => [t.name, t]))
  const prior = new Map(base.map((t) => [t.name, t]))
  const incoming = new Map(desired.map((t) => [t.name, t]))
  const choices = new Map(Object.entries(decisions))
  const changes: string[] = []
  const conflicts: string[] = []
  const otherConflicts: BrandConflict[] = []
  const tokenChanges: BrandTokenChange[] = []
  const create: DesignTokenInput[] = []
  const edits: TokenEdit[] = []
  const removed = new Map<string, DesignTokenInput>()
  const plannedThemes = new Set(themes)

  function block(detail: BrandConflict, message: string) {
    conflicts.push(message)
    otherConflicts.push(detail)
  }

  // Keep the original display order, even when a choice skips a write.
  const names = [...incoming.keys(), ...[...prior.keys()].reverse().filter((name) => !incoming.has(name))]
  for (const name of names) {
    const actual = current.get(name)
    const token = incoming.get(name)
    if (same(token, actual)) continue
    // Edits retain a canvas description, deletion would discard it.
    const changed = !same(prior.get(name), actual) || (!token && !!actual?.description)
    const local = canResolve && changed
    const row: BrandTokenChange = { name, local }
    if (actual) {
      const { type, value, themes, description } = actual
      row.current = { name, type, value, themes, description }
    }
    if (token) row.incoming = token
    tokenChanges.push(row)
    if (changed) {
      const message = token ? `${name} has a local value (${actual?.value ?? 'removed'})` : `${name} has local changes`
      const choice = choices.get(name)
      if (!local) block({ kind: 'tokenConflict', name }, message)
      else if (choice === undefined) conflicts.push(message)
      else {
        choices.delete(name)
        if (choice === 'keep') continue
        if (choice !== 'replace') throw new BrandError(400, 'Invalid token decision')
      }
    }
    if (!token) {
      if (actual) removed.set(name, actual)
      changes.push(`Remove ${name}`)
      continue
    }
    const { type, value } = token
    if (actual) {
      const overrides: Record<string, string | null> = { ...token.themes }
      for (const key of Object.keys(actual.themes ?? {})) {
        if (Object.hasOwn(overrides, key)) continue
        overrides[key] = null
        changes.push(`Remove ${name} override for ${key}`)
      }
      edits.push({ name, type, value, themes: overrides })
      if (actual.value !== value) changes.push(`${name} · ${actual.value} → ${value}`)
      if (actual.type !== type) changes.push(`${name} · ${actual.type} → ${type}`)
    } else {
      create.push(token)
      changes.push(`Add ${name} · ${value}`)
    }
    for (const [theme, override] of Object.entries(token.themes ?? {})) {
      plannedThemes.add(theme)
      if (actual?.themes?.[theme] !== override) changes.push(`${name} (${theme}) → ${override}`)
    }
  }
  if (choices.size) throw new StaleBrandReview()
  if (live.length + create.length > MAX_TOKENS)
    block({ kind: 'tokenLimit' }, 'This would exceed the canvas token limit')
  if (plannedThemes.size > MAX_TOKEN_THEMES) block({ kind: 'themeLimit' }, 'This would exceed the canvas theme limit')
  edits.push(...deletions(removed))
  if (!conflicts.length && [...live, ...desired].some((t) => aliases(t).length)) {
    const problem = tokenProblem(live, themes, create, edits)
    if (problem) block({ kind: 'aliasConflict', name: problem.name }, `${problem.name} · ${problem.message}`)
  }
  return { changes, conflicts, otherConflicts, tokenChanges, create, edits }
}
