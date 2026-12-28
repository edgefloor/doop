import { choiceDefault, type WireComponentDef } from '../../shared/components'

export function matchesComponent(query: string, ...fields: string[]) {
  const searchable = fields.join(' ').toLowerCase()
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => searchable.includes(word))
}

/** A precise state search can open that choice directly. A component's
 * own name (e.g. "Boarding pass") must not change its initial state. */
export function matchingChoices(def: WireComponentDef, query: string): Record<string, string> {
  const words = query.toLowerCase().trim().split(/\s+/)
  return Object.fromEntries(
    def.props.flatMap((prop) => {
      if (prop.type !== 'enum' || choiceDefault(prop, undefined) === undefined) return []
      const matches = prop.options?.filter(
        (option) => words.includes(option.toLowerCase()) && !def.name.toLowerCase().includes(option.toLowerCase()),
      )
      const match = matches?.length === 1 && matches[0]
      return match && match !== prop.default ? [[prop.name, match]] : []
    }),
  )
}
