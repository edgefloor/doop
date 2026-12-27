import { describe, expect, it } from 'vitest'
import { canvasReturnPath, connectionsPath, legacyConnectionsPath } from '../src/lib/connectionPaths'

describe('AI connections links', () => {
  it('lands old key setup links on developer keys and keeps the originating canvas', () => {
    expect(legacyConnectionsPath('/settings', '?pane=keys&from=%2Fc%2Fa_B-3')).toBe(
      '/connections?section=keys&from=%2Fc%2Fa_B-3',
    )
    expect(legacyConnectionsPath('/settings/', '?pane=connections')).toBe('/connections')
    expect(connectionsPath('?pane=account&from=%2Fc%2Fexisting')).toBe('/connections?from=%2Fc%2Fexisting')
  })

  it('leaves Orbit, skills, account and non-settings links alone', () => {
    expect(legacyConnectionsPath('/settings', '?pane=agent&skill=new')).toBeNull()
    expect(legacyConnectionsPath('/settings', '?pane=account')).toBeNull()
    expect(legacyConnectionsPath('/w/studio', '?pane=keys')).toBeNull()
  })

  it.each(['//other.host', 'https://other.host', '/c/../admin', '/c/a?query', '/organization'])(
    'drops unsafe or unrelated return targets such as %s',
    (target) => {
      const search = '?pane=keys&from=' + encodeURIComponent(target) + '&unrelated=drop'
      expect(canvasReturnPath(search)).toBeNull()
      expect(legacyConnectionsPath('/settings', search)).toBe('/connections?section=keys')
    },
  )
})
