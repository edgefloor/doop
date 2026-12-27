/** Only return to a canvas in this instance. Never forward a supplied URL. */
export function canvasReturnPath(search: string) {
  const from = new URLSearchParams(search).get('from')
  return from && /^\/c\/[A-Za-z0-9_-]+$/.test(from) ? from : null
}

export function connectionsPath(search: string, section: 'clients' | 'keys' = 'clients') {
  const params = new URLSearchParams()
  if (section !== 'clients') params.set('section', section)
  const from = canvasReturnPath(search)
  if (from) params.set('from', from)
  return params.size ? `/connections?${params}` : '/connections'
}

/** Old setup guides and desktop clients open the former combined keys pane. */
export function legacyConnectionsPath(path: string, search: string) {
  if (path !== '/settings' && path !== '/settings/') return null
  const pane = new URLSearchParams(search).get('pane')
  if (pane === 'keys') return connectionsPath(search, 'keys')
  if (pane === 'connections') return connectionsPath(search)
  return null
}
