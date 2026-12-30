import { FrameUpdates } from './frameUpdates'
import { FrameRenderer } from './frameRenderer'
import { CanvasViews } from './canvasViews'
import type { WireFrame } from '../../shared/types'
import type { MappedText } from '../../shared/frameMap'
import type { PropertyCommand } from '../../shared/componentPropertyCommand'
import { nanoid } from 'nanoid'
import { createStore } from 'zustand/vanilla'
import type { HistoryEntry } from './history'
import type { Direction } from './history/entries'
import type { FlagQueue } from './frameMutations'
import type { Flags } from './theirSaves'
import type { Notice } from './store'

export interface StylePriority {
  selector: string
  fallback: string | null
}

export interface HtmlSource {
  html: string
  updatedAt: number
}

interface DraftHistory {
  undo: boolean
  redo: boolean
  step(direction: Direction): void
}

export interface HtmlChange {
  html: string
  state: 'dirty'
  name?: string
  base?: HtmlSource
  /** Keep replay conditional through further typing while a review save is unresolved. */
  recovered?: true
  failure?: 'conflict' | 'retry'
  /** The version returned by the refused save, pinned while comparing. */
  remote?: HtmlSource
  notice?: Notice | null
}

type HtmlDraft = HtmlChange | { state: 'saved' }

/** One visit to a canvas. Already submitted writes may finish after navigation,
 *  but they cannot publish into a later visit, even to the same canvas. */
function createSession(canvasId?: string, userId?: string) {
  return {
    canvasId,
    views: new CanvasViews(canvasId, userId),
    /** Mounted frames still waiting for their first document, by mount time. */
    startingFrames: new Map<string, number>(),
    frameUpdates: new FrameUpdates(),
    /** Frames as the server sent them, to save them without the instances an edit left alone. */
    references: new Map<string, MappedText>(),
    disposed: false,
    history: {
      undo: [] as HistoryEntry[],
      redo: [] as HistoryEntry[],
      busy: false,
      draft: null as DraftHistory | null,
    },
    saves: new Set<Promise<unknown>>(),
    // A listing write can outlive the Share dialog that submitted it.
    listingPending: createStore<boolean>(() => false),
    htmlDrafts: createStore<Record<string, HtmlDraft>>(() => ({})),
    flags: new Map<string, FlagQueue>(),
    // Presence uses localStorage across tabs. Only this visit can safely
    // ignore the room echo of an instance PATCH when building undo history.
    instanceEditClientId: 'instance-' + nanoid(12),
    propertyRenderer: new FrameRenderer(),
    instanceEdits: new Map<string, Promise<void>>(),
    propertyDrafts: createStore<
      Record<
        string,
        {
          command: Extract<
            PropertyCommand,
            {
              type:
                | 'set-component-property'
                | 'set-component-part-field'
                | 'set-component-slot-text'
                | 'edit-component-overrides'
            }
          >
          priority?: StylePriority
          group?: string[]
          state: 'editing' | 'saving' | 'retry' | 'conflict'
        }
      >
    >(() => ({})),
    /** The revision a guarded history step knew before requesting a missing page.
     *  A timed-out read can still arrive after the step has returned to the stack. */
    guardedPageReads: new Map<string, { expected: number; confirm(saved: WireFrame): void }>(),
    theirSaves: new Map<string, number>(),
    flagWatchers: new Map<string, Set<Flags[]>>(),
    dispose() {
      if (this.disposed) return
      this.disposed = true
      this.history.undo.length = this.history.redo.length = 0
      this.history.draft = null
      this.saves.clear()
      this.startingFrames.clear()
      this.frameUpdates.clear()
      this.references.clear()
      this.htmlDrafts.setState({}, true)
      this.flags.clear()
      this.propertyRenderer.stop()
      this.instanceEdits.clear()
      this.propertyDrafts.setState({}, true)
      this.guardedPageReads.clear()
      this.theirSaves.clear()
      for (const observers of this.flagWatchers.values()) {
        for (const saves of observers) saves.length = 0
        observers.clear()
      }
      this.flagWatchers.clear()
      if (current === this) current = undefined
    },
  }
}

export type EditorSession = ReturnType<typeof createSession>
let current: EditorSession | undefined

/** Standalone editors and test fixtures can also use history without CanvasPage. */
export function editorSession(): EditorSession {
  return (current ??= createSession())
}

export function openEditorSession(canvasId: string, userId?: string): EditorSession {
  current?.dispose()
  current = createSession(canvasId, userId)
  return current
}

export function editorViews(canvasId: string) {
  return current?.canvasId === canvasId ? current.views : undefined
}

/** Both the room join and the first paint need to ask for the same page.
 *  An explicit destination always uses the usual link and fallback rules. */
export function editorOpeningSearch(canvasId: string, search: string) {
  const page = editorViews(canvasId)?.lastPageId
  if (!page) return search
  const params = new URLSearchParams(search)
  if (['page', 'frame', 'element', 'comment'].some((key) => params.has(key))) return search
  params.set('page', page)
  return '?' + params.toString()
}
