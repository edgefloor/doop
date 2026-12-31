// One transient string store per player. Treat every update from a design
// as untrusted, including updates from frames that bypass the runtime.
export type StorageChange = { key: string; value: string | null } | { key: null }
export function applyStorageChange(values: Map<string, string>, change: StorageChange): boolean {
  if (!change || typeof change !== 'object') return false
  if (Object.keys(change).length !== (change.key === null ? 1 : 2)) return false
  if (change.key === null) values.clear()
  else if (typeof change.key !== 'string' || change.key.length > 32768) return false
  else if (change.value === null) values.delete(change.key)
  else {
    if (typeof change.value !== 'string' || (!values.has(change.key) && values.size >= 128)) return false
    let size = change.key.length + change.value.length
    for (const [k, v] of values) if (k !== change.key) size += k.length + v.length
    if (size > 32768) return false
    values.set(change.key, change.value)
  }
  return true
}
