import { expect, it } from 'vitest'
import type { BrandDecisions, BrandTokenChange } from '../shared/brands'
import type { DesignToken } from '../shared/designTokens'
import { composeFrameHtml, type FrameResources } from '../shared/frameCompose'
import { TONDO_ATTR } from '../shared/tondoAttrs'
import type { Frame } from '../shared/types'
import { artworkFrames, reviewedResources } from '../src/components/brands/artwork'

function token(name: string, value: string, themes?: Record<string, string>): DesignToken {
  return { name, type: 'color', value, themes, order: 1, updatedAt: 1, updatedBy: 'Designer' }
}

function frame(id: string, html: string): Frame {
  return {
    id,
    name: id,
    canvasId: 'c',
    html,
    x: 0,
    y: 0,
    width: 400,
    height: 200,
    createdAt: 1,
    updatedAt: 1,
    updatedBy: 'Designer',
  }
}

const ink = token('--ink', 'red', { dark: 'white' })
const accent = token('--accent', 'var(--ink)')
const old = token('--old', 'gray')
const resources: FrameResources = {
  tokens: [ink, accent, old],
  themes: ['dark'],
  components: [
    { id: 'button', name: 'Button', template: '<button></button>', css: 'button{color:var(--accent)}', head: [] },
  ],
}
const changes: BrandTokenChange[] = [
  { name: ink.name, current: ink, incoming: token('--ink', 'blue', { print: 'black' }), local: true },
  { name: old.name, current: old, local: false },
  { name: '--new', incoming: token('--new', 'purple'), local: false },
]
const button = frame('button', `<button ${TONDO_ATTR.instance}="button">Submit</button>`)

it('finds alias references in component styles and prioritizes frames that change before a local decision', () => {
  const unrelated = frame('other', '<div style="background:var(--ink-dark)"></div>')
  const card = frame('card', '<div style="background:var(--new, var(--old))"></div>')
  expect(artworkFrames([unrelated, button, card], resources, changes)).toEqual([card, button])
  expect(artworkFrames([unrelated], resources, changes)).toEqual([])
})

it('preserves local overrides until replaced and composes both sides with the original component', () => {
  const before = composeFrameHtml(button.html, resources)
  expect(before).toContain('--ink:white')
  const keep: BrandDecisions[] = [{}, { '--ink': 'keep' }]
  for (const decisions of keep) {
    expect(composeFrameHtml(button.html, reviewedResources(resources, changes, decisions))).toBe(before)
  }
  const after = reviewedResources(resources, changes, { '--ink': 'replace' })
  const html = composeFrameHtml(button.html, after)
  expect(html).toContain('button{color:var(--accent)}')
  expect(html).toContain('--ink:blue')
  expect(html).toContain('--ink:black')
  expect(html).not.toContain('--ink:white')
  expect(after.themes).toEqual(['dark', 'print'])
  expect(composeFrameHtml(button.html, resources)).toBe(before)
})

it('adds and removes tokens automatically and keeps locally removed tokens absent by default', () => {
  const next = reviewedResources(resources, changes, {})
  expect(next.tokens.map((item) => item.name)).toEqual(['--ink', '--accent', '--new'])
  const restore = [{ name: '--old', incoming: old, local: true }]
  expect(reviewedResources(next, restore, {}).tokens).toEqual(next.tokens)
  expect(reviewedResources(next, restore, { '--old': 'replace' }).tokens.at(-1)?.value).toBe('gray')
})

it('declines to compare when the canvas changed a reviewed theme, removed a token or filled a missing one', () => {
  for (const tokens of [[token('--ink', 'red'), old], [ink], [ink, old, token('--new', 'yellow')]]) {
    expect(artworkFrames([button], { ...resources, tokens }, changes)).toBeNull()
  }
})
