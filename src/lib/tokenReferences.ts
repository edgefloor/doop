import {
  aliasOf,
  DEFAULT_THEME,
  effectiveValue,
  sortTokens,
  tokenDependencyNames,
  type DesignToken,
} from '../../shared/designTokens'
import { composeFrameHtml, type SharedComponent } from '../../shared/frameCompose'
import type { Frame } from '../../shared/types'

type Reader = {
  themes: string[]
  alias: boolean
  direct: boolean
  via: Set<string>
}

/** Follow incoming references separately in each theme. An alias in dark
 * cannot continue along a link that exists only in light. A frame may switch
 * themes in a subtree, so keep every possible route, not just its root theme. */
export function tokenConsumers(name: string, tokens: readonly DesignToken[], themes: readonly string[]) {
  const consumers = new Map<string, Reader>()
  const modes = new Set([DEFAULT_THEME, ...themes])
  for (const token of tokens) for (const theme of Object.keys(token.themes ?? {})) modes.add(theme)
  for (const theme of modes) {
    const incoming = new Map<string, DesignToken[]>()
    for (const token of tokens) {
      for (const ref of tokenDependencyNames(effectiveValue(token, theme), [])) {
        const readers = incoming.get(ref) ?? []
        readers.push(token)
        incoming.set(ref, readers)
      }
    }
    const seen = new Set([name])
    for (const target of seen) {
      for (const token of incoming.get(target) ?? []) {
        if (token.name === name) continue
        const reader: Reader = consumers.get(token.name) ?? {
          themes: [],
          alias: false,
          direct: false,
          via: new Set<string>(),
        }
        if (!seen.has(token.name)) reader.themes.push(theme)
        seen.add(token.name)
        if (target === name) {
          reader.direct = true
          // The delete command blocks a whole-value alias, not a var() inside an expression.
          if (aliasOf(effectiveValue(token, theme)) === name) reader.alias = true
        } else reader.via.add(target)
        consumers.set(token.name, reader)
      }
    }
  }
  const readers = sortTokens(tokens).flatMap((token) => {
    const reader = consumers.get(token.name)
    return reader
      ? [{ ...reader, name: token.name, themes: reader.themes.length === modes.size ? [] : reader.themes }]
      : []
  })
  return { readers, consumers }
}

/** Compose component styles just as a frame does, without injecting the
 * canvas's token declarations. Cache only the direct names, for this modal
 * and component list, so another page arriving doesn't rescan earlier ones. */
export function frameTokenNames(components: readonly SharedComponent[]) {
  const cache = new WeakMap<Frame, Set<string>>()
  return (frame: Frame) => {
    let names = cache.get(frame)
    if (!names) {
      const design = composeFrameHtml(frame.html, { components, tokens: [], themes: [] })
      names = tokenDependencyNames(design, [])
      cache.set(frame, names)
    }
    return names
  }
}
