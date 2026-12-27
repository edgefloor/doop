/** A workspace or a folder inside it, besides the fixed Home views. */
export type HomeScope = 'all' | 'mine' | 'shared' | 'trash' | `ws:${string}`

export function isHomeScope(value: unknown): value is HomeScope {
  return (
    value === 'all' ||
    value === 'mine' ||
    value === 'shared' ||
    value === 'trash' ||
    (typeof value === 'string' && /^ws:[\w-]+(?:\/[\w-]+)?$/.test(value))
  )
}
