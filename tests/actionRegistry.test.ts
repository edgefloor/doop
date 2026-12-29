// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ElementInfo } from '../src/lib/frameBridge'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { ACTIONS, actionById, dispatchActionKey, isEnabled, runAction, setActionHost } =
  await import('../src/lib/actions/registry')
const { TOOLS } = await import('../src/lib/tools')
const { boundOn } = await import('../src/lib/actions/chords')
const { useStore } = await import('../src/lib/store')
type ActionHost = import('../src/lib/actions/registry').ActionHost
type Chord = import('../src/lib/actions/chords').Chord

/* off a Mac, Ctrl and the mod key are one key */
function chordId(c: Chord, mac: boolean) {
  const ctrl = mac ? c.ctrl : false
  const mod = mac ? c.mod : c.mod || c.ctrl
  return [ctrl && 'ctrl', c.alt && 'alt', c.shift && 'shift', mod && 'mod', c.code ?? c.key?.toLowerCase()]
    .filter(Boolean)
    .join('+')
}

function keyEvent(key: string, mods: Partial<KeyboardEvent> = {}, code = '') {
  return {
    key,
    code,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    preventDefault: vi.fn(),
    ...mods,
  }
}

function stubHost(): ActionHost {
  return {
    canvasId: 'c1',
    guest: false,
    presenting: false,
    hideUiActive: true,
    openPalette: vi.fn(),
    openAgent: vi.fn(),
    openShortcuts: vi.fn(),
    goToFiles: vi.fn(),
    openDocs: vi.fn(),
    contactSupport: vi.fn(),
    openFind: vi.fn(),
    findStep: vi.fn(),
    openExport: vi.fn(),
    openImport: vi.fn(),
    openFrameComparison: vi.fn(),
    openVersionHistory: vi.fn(),
    openLink: vi.fn(),
    placeImage: vi.fn(),
    newCanvas: vi.fn(),
    duplicateCanvas: vi.fn(),
    present: vi.fn(),
    toggleHideUi: vi.fn(),
  }
}

describe('the action list', () => {
  it('names every action once', () => {
    const ids = ACTIONS.map((a) => a.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it.each([true, false])('binds no chord twice, nor a tool’s key (Mac: %s)', (mac) => {
    const seen = new Map<string, string>()
    for (const tool of TOOLS) seen.set(tool.key.toLowerCase(), `tool ${tool.id}`)
    for (const action of ACTIONS) {
      for (const chord of (action.keys ?? []).filter((c) => boundOn(c, mac))) {
        const id = chordId(chord, mac)
        expect(seen.get(id), `${action.id} takes ${id}`).toBeUndefined()
        seen.set(id, action.id)
      }
    }
  })
})

describe('dispatchActionKey', () => {
  let host: ActionHost
  beforeEach(() => {
    host = stubHost()
    setActionHost(host)
    useStore.setState({ canvas: null, role: 'edit' } as never)
  })
  afterEach(() => setActionHost(null))

  it('exports visible frames in reading order unless the user selected specific frames', async () => {
    const pdf = ACTIONS.find((action) => action.id === 'export-pdf')!
    const download = vi.spyOn(await import('../src/lib/frameExport'), 'downloadFramesPdf').mockResolvedValue()
    const cover = {
      id: 'cover',
      name: 'Cover',
      canvasId: 'c1',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      html: '',
      createdAt: 0,
      updatedAt: 0,
      updatedBy: 'Tester',
    }
    const details = { ...cover, id: 'details', x: 200 }
    const draft = { ...cover, id: 'draft', x: 100, hidden: true }
    const canvas = { id: 'c1', name: 'Trip', frames: [details, draft, cover], createdAt: 0, updatedAt: 0 }
    const before = useStore.getState()
    try {
      useStore.setState({ canvas, selectedIds: [] })
      pdf.run()
      expect(download).toHaveBeenLastCalledWith('c1', [cover, details])
      useStore.setState({ canvas: { ...canvas, frames: [draft] } })
      expect(pdf.enabled?.()).toBe(false)
      useStore.setState({ selectedIds: ['draft'] })
      expect(pdf.enabled?.()).toBe(true)
      pdf.run()
      expect(download).toHaveBeenLastCalledWith('c1', [draft])
    } finally {
      download.mockRestore()
      useStore.setState(before)
    }
  })

  it('compares only a complete set of two to four visible frames on this page, including for readers', () => {
    const before = useStore.getState()
    const frame = {
      canvasId: 'c1',
      name: 'Direction',
      width: 400,
      height: 600,
      x: 0,
      y: 0,
      html: '<body></body>',
      createdAt: 0,
      updatedAt: 0,
      updatedBy: 'Tester',
    }
    const frames = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ ...frame, id }))
    const canvas = {
      id: 'c1',
      name: 'Album',
      createdAt: 0,
      updatedAt: 0,
      role: 'view' as const,
      frames: [
        ...frames,
        { ...frame, id: 'draft', hidden: true },
        { ...frame, id: 'other', pageId: 'other' },
        { ...frame, id: 'shape', html: '<body data-tondo-canvas-element="1"></body>' },
      ],
    }
    const compare = (ids: string[]) => {
      useStore.getState().selectMany(ids)
      return dispatchActionKey(keyEvent('#', { shiftKey: true }, 'Digit3'), false)
    }
    try {
      useStore.getState().setCanvas(canvas)
      expect(compare(['a'])).toBe(false)
      expect(compare(['b', 'a'])).toBe(true)
      expect(compare(['a', 'b', 'c', 'd'])).toBe(true)
      expect(compare(['a', 'b', 'c', 'd', 'e'])).toBe(false)
      expect(compare(['a', 'draft'])).toBe(false)
      expect(compare(['a', 'other'])).toBe(false)
      expect(compare(['shape', 'a'])).toBe(false)
      expect(host.openFrameComparison).toHaveBeenCalledTimes(2)
    } finally {
      useStore.setState(before)
    }
  })

  const nestedFrame = {
    id: 'f',
    canvasId: 'c1',
    name: 'Page',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    html: '<div data-tondo-id="abc123"><span>Text</span></div>',
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'Tester',
  }

  it('copies existing layer ids and falls back to the frame without stamping in Inspect', async () => {
    const { api } = await import('../src/lib/api')
    const stamp = vi.spyOn(api, 'ensureElementId').mockResolvedValue({ elementId: 'stamped' })
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const before = useStore.getState()
    try {
      before.setCanvas({ id: 'c1', name: 'Canvas', frames: [nestedFrame], createdAt: 0, updatedAt: 0, role: 'edit' })
      before.select('f')
      before.setTool('inspect')
      before.pickElement({ frameId: 'f', selector: 'span' })
      runAction(actionById('copy-link'))
      expect(write).toHaveBeenLastCalledWith(`${location.origin}/c/c1?frame=f`)
      before.pickElement({ frameId: 'f', selector: 'div' })
      dispatchActionKey(keyEvent('l', { metaKey: true }), false, true)
      expect(write).toHaveBeenLastCalledWith(`${location.origin}/c/c1?frame=f&element=abc123`)
      expect(stamp).not.toHaveBeenCalled()
      await Promise.resolve()
    } finally {
      stamp.mockRestore()
      write.mockRestore()
      useStore.setState(before)
    }
  })

  it('rechecks Inspect after measuring a nested layer and before dispatching a cached edit', async () => {
    const bridge = await import('../src/lib/frameBridge')
    const measure = vi.spyOn(bridge, 'inspectElement').mockResolvedValue({ fontSize: 16 } as ElementInfo)
    const style = vi.spyOn(bridge, 'styleElement').mockResolvedValue(null)
    const before = useStore.getState()
    try {
      before.setCanvas({ id: 'c1', name: 'Canvas', frames: [nestedFrame], createdAt: 0, updatedAt: 0, role: 'edit' })
      before.select('f')
      before.pickElement({ frameId: 'f', selector: 'span' })
      const bigger = actionById('font-bigger')
      expect(isEnabled(bigger)).toBe(true)
      runAction(bigger)
      expect(measure).toHaveBeenCalledOnce()
      before.setTool('inspect')
      await Promise.resolve()
      expect(style).not.toHaveBeenCalled()
      runAction(bigger)
      dispatchActionKey(keyEvent('>', { metaKey: true, shiftKey: true }, 'Period'), false, true)
      expect(measure).toHaveBeenCalledOnce()
      expect(isEnabled(actionById('copy-properties'))).toBe(true)
      expect(isEnabled(actionById('select-parent'))).toBe(true)
      before.setTool('select')
      runAction(bigger)
      await Promise.resolve()
      expect(style).toHaveBeenCalledWith('f', 'span', { 'font-size': '17px' })
    } finally {
      style.mockRestore()
      measure.mockRestore()
      useStore.setState(before)
    }
  })

  it('opens the palette on ⌘K, even from a field', () => {
    const e = keyEvent('k', { metaKey: true })
    expect(dispatchActionKey(e, true, true)).toBe(true)
    expect(host.openPalette).toHaveBeenCalled()
    expect(e.preventDefault).toHaveBeenCalled()
  })

  it('opens the shortcuts sheet on ⌃⇧?', () => {
    expect(dispatchActionKey(keyEvent('?', { ctrlKey: true, shiftKey: true }, 'Slash'), false, true)).toBe(true)
    expect(host.openShortcuts).toHaveBeenCalled()
  })

  it('leaves keys alone while presenting', () => {
    setActionHost({ ...host, presenting: true })
    expect(dispatchActionKey(keyEvent('k', { metaKey: true }), false, true)).toBe(false)
  })

  it('keeps a bare key out of fields', () => {
    expect(dispatchActionKey(keyEvent('n'), true, true)).toBe(false)
  })

  it("toggles the pixel grid on ⇧' by code", () => {
    const before = useStore.getState().viewOptions.pixelGrid
    dispatchActionKey(keyEvent('"', { shiftKey: true }, 'Quote'), false, true)
    expect(useStore.getState().viewOptions.pixelGrid).toBe(!before)
  })

  it('toggles the view on ⇧C and ⌘Y', () => {
    const before = useStore.getState().viewOptions.comments
    dispatchActionKey(keyEvent('C', { shiftKey: true }), false, true)
    expect(useStore.getState().viewOptions.comments).toBe(!before)
    dispatchActionKey(keyEvent('y', { metaKey: true }), false, true)
    expect(useStore.getState().outlines).toBe(true)
  })

  it('swallows a held key for a command that must not repeat', () => {
    const e = keyEvent('k', { metaKey: true, repeat: true })
    expect(dispatchActionKey(e, false, true)).toBe(true)
    expect(host.openPalette).not.toHaveBeenCalled()
  })

  it('keeps ⌘A from the browser when everything is already selected', () => {
    for (let i = 0; i < 2; i++) {
      const e = keyEvent('a', { metaKey: true })
      expect(dispatchActionKey(e, false, true)).toBe(true)
      expect(e.preventDefault).toHaveBeenCalled()
    }
  })

  it('leaves a chord to the browser when its command has nothing to act on', () => {
    /* ⌘G with nothing picked: the group command is disabled */
    const e = keyEvent('g', { metaKey: true }, 'KeyG')
    expect(dispatchActionKey(e, false, true)).toBe(false)
    expect(e.preventDefault).not.toHaveBeenCalled()
  })
})
