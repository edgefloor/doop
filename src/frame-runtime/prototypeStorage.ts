import { applyStorageChange, type StorageChange } from '../../shared/prototypeStorage'
import { postToEditor } from './channel'

let values: Map<string, string> | undefined

// Installed only on the player's private bootstrap, before the first design
// script runs. Never open up same-origin access or touch real browser storage.
export function installPrototypeStorage(entries: [string, string][]) {
  if (values) return
  const data = new Map(entries)
  function write(change: StorageChange) {
    if (!applyStorageChange(data, change)) throw new DOMException('Prototype storage is full', 'QuotaExceededError')
    postToEditor({ type: 'tondo:storage-change', change })
  }
  const storage: Storage = {
    get length() {
      return data.size
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (key: string) => data.get(String(key)) ?? null,
    setItem: (key: string, value: string) => write({ key: String(key), value: String(value) }),
    removeItem: (key: string) => write({ key: String(key), value: null }),
    clear: () => write({ key: null }),
  }
  Object.defineProperty(window, 'sessionStorage', { value: storage, configurable: true })
  values = data
}

export function receiveStorageChange(change: StorageChange) {
  if (values) applyStorageChange(values, change)
}
