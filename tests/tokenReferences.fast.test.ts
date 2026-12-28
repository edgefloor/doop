import { expect, it } from 'vitest'
import type { Frame } from '../shared/types'
import type { DesignToken } from '../shared/designTokens'
import { frameTokenNames, tokenConsumers } from '../src/lib/tokenReferences'

function token(name: string, value: string, themes?: Record<string, string>): DesignToken {
  return { name, type: 'color', value, themes, order: 0, updatedAt: 0, updatedBy: 'Designer' }
}

it('reads exact var() names in frame and composed component CSS, excluding generated declarations and stale styles', () => {
  const component = {
    id: 'button',
    name: 'Button',
    template: '<button></button>',
    css: '.button { color:var(--ink, var( --fallback )); }',
    head: [],
  }
  const namesOf = frameTokenNames([component])
  const frame: Frame = {
    id: 'card',
    canvasId: 'c',
    name: 'Card',
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'Designer',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    html: `<head>
      <style data-tondo-tokens>:root{--ink:var(--generated)}</style>
      <style data-tondo-component-css="button">button{color:var(--stale)}</style>
    </head><button data-tondo-instance="button" style="border-color:var(--ink-dark); background:var(--ink-dark)"></button>`,
  }
  expect(namesOf(frame)).toEqual(new Set(['--ink', '--fallback', '--ink-dark']))
  expect(namesOf({ ...frame, html: '<p style="color:var(--ink-dark);--ink:#111">Ink</p>' })).toEqual(
    new Set(['--ink-dark']),
  )
  expect(frameTokenNames([{ ...component, css: '' }])(frame)).toEqual(new Set(['--ink-dark']))
})

it('terminates on cycles, includes expressions and fallbacks, and marks only whole-value aliases as deletion blockers', () => {
  const { readers } = tokenConsumers(
    '--ink',
    [
      token('--ink', '#000'),
      token('--action', 'var(--ink-dark)', { dark: 'var( --ink )' }),
      token('--border', 'var(--other, var(--ink))'),
      token('--blend', 'color-mix(in srgb, var(--border), var(--edge))'),
      token('--edge', 'var(--blend)'),
      token('--case', 'var(--Ink)'),
      token('--broken', 'var(--ink.5)'),
    ],
    ['dark'],
  )
  expect(readers.map((reader) => reader.name)).toEqual(['--action', '--blend', '--border', '--edge'])
  expect(readers.filter((reader) => reader.alias).map((reader) => reader.name)).toEqual(['--action'])
  expect(readers.find((reader) => reader.name === '--action')?.themes).toEqual(['dark'])
  expect(readers.find((reader) => reader.name === '--border')?.direct).toBe(true)
})
