import { describe, expect, it } from 'vitest'
import { matchingGroups, searchScore } from '../src/lib/actions/search'

const entry = { label: 'Másolás képként', group: 'Szerkesztés', alternate: 'Copy as image' }

describe('command search', () => {
  it('keeps the original order for a blank query', () => {
    const score = searchScore('  ', entry)
    expect(score).toBeGreaterThan(0)
    expect(searchScore('', { label: 'Delete', group: 'Edit' })).toBe(score)
  })

  it('finds words across a localized group and either label, ignoring case, spacing and accents', () => {
    for (const query of [' KEP   masol ', 'szerk más', 'image szerkesztes', 'copy as', 'szerkesztés']) {
      expect(searchScore(query, entry), query).toBeGreaterThan(0)
    }
    expect(searchScore('képként missing', entry)).toBe(0)
  })

  it('ranks exact labels, prefixes, words, substrings and group matches in order', () => {
    const score = (label: string) => searchScore('group', { label, group: 'Group' })
    expect(score('Group')).toBeGreaterThan(score('Group selection'))
    expect(score('Group selection')).toBeGreaterThan(score('New group'))
    expect(score('New group')).toBeGreaterThan(score('Ungroup'))
    expect(score('Ungroup')).toBeGreaterThan(score('Rename'))
  })

  it('puts a disabled selection match before a similarly named file operation even during typing', () => {
    const file = { label: 'Duplicate canvas', group: 'File' }
    const selection = { label: 'Duplicate', group: 'Edit', reason: 'Select a layer' }
    for (const text of ['dup', 'duplicate']) {
      expect(matchingGroups([file, selection], text)[0]?.rows).toEqual([selection])
    }
    const layout = { label: 'Add flex layout', group: 'Object', alias: 'auto layout' }
    expect(matchingGroups([layout], 'auto layout')[0]?.rows).toEqual([layout])
  })

  it('does not stitch unrelated prompt fragments into a destructive command', () => {
    const remove = { label: 'Delete', group: 'Edit', keys: [{ key: 'Backspace' }, { key: 'Delete' }] }
    for (const query of ['dlt', 'delete it', 'delete my old file', 'de le te', 'backspace delete']) {
      expect(searchScore(query, remove), query).toBe(0)
    }
  })
})

describe('shortcut search', () => {
  const row = { label: 'Foo', group: 'Bar' }

  it('accepts names, glyphs and reordered modifiers while distinguishing Mac Control from Command', () => {
    const palette = { ...row, keys: [{ mod: true, key: 'k' }] }
    for (const query of ['cmd k', 'Command + K', '⌘K', '⌘'])
      expect(searchScore(query, palette, true)).toBeGreaterThan(0)
    expect(searchScore('ctrl+k', palette, true)).toBe(0)
    expect(searchScore('cmd k', palette, false)).toBe(0)
    const sheet = { ...row, keys: [{ ctrl: true, shift: true, code: 'Slash' }] }
    for (const query of ['ctrl + shift + /', 'Shift Control /', 'ctrl shift slash', 'shift', 'Ctrl+Shift+/']) {
      expect(searchScore(query, sheet, false), query).toBeGreaterThan(0)
    }
    expect(searchScore('⌃⇧/', sheet, true)).toBeGreaterThan(0)
    expect(searchScore('ctrl+/', sheet, false)).toBe(0)
  })

  it('only considers bindings available on the current system, including secondary ones', () => {
    const redo = {
      ...row,
      keys: [
        { mod: true, shift: true, key: 'z' },
        { mod: true, key: 'y', notMac: true },
      ],
    }
    expect(searchScore('ctrl+y', redo, false)).toBeGreaterThan(0)
    expect(searchScore('cmd+y', redo, true)).toBe(0)
    const tidy = { ...row, keys: [{ ctrl: true, alt: true, code: 'KeyT', macOnly: true }] }
    expect(searchScore('ctrl option t', tidy, true)).toBeGreaterThan(0)
    expect(searchScore('ctrl alt t', tidy, false)).toBe(0)
  })

  it('matches tool keys and actual key faces without matching letters inside modifiers', () => {
    const action = { ...row, keys: [{ key: 'd', mod: true }] }
    expect(searchScore('ctrl+d', action, false)).toBeGreaterThan(0)
    expect(searchScore('t', action, false)).toBe(0)
    expect(searchScore('d', { ...row, toolKey: 'D' })).toBeGreaterThan(searchScore('d', action, false))
  })

  it('preserves punctuation and named keys', () => {
    const zoom = { ...row, keys: [{ key: '+', mod: true }] }
    expect(searchScore('Ctrl++', zoom, false)).toBeGreaterThan(0)
    expect(searchScore('⌘+', zoom, true)).toBeGreaterThan(0)
    expect(searchScore('-', zoom, false)).toBe(0)
    const ungroup = { ...row, keys: [{ key: 'Backspace', mod: true }] }
    expect(searchScore('⌘⌫', ungroup, true)).toBeGreaterThan(0)
    expect(searchScore('ctrl backspace', ungroup, false)).toBeGreaterThan(0)
  })
})
