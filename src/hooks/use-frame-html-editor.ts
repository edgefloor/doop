import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore as useDraftStore } from 'zustand'
import type { Frame } from '../../shared/types'
import { noteRoomHtml } from '../lib/actorReads'
import { api, ApiError, errorMessage } from '../lib/api'
import { editorSession, type EditorSession, type HtmlChange, type HtmlSource } from '../lib/editorSession'
import { beginFrameSave } from '../lib/frameSaves'
import { recordUpdate, trackSave } from '../lib/history'
import { guardEarlierHtml } from '../lib/history/frameCommands'
import { t } from '../lib/i18n'
import { frameHtmlReady } from '../lib/pages'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { frameConflict } from '../lib/frameMutations'
import { hasLocalEdit } from '../lib/localEdits'

/* Rewriting the textarea for a large frame can cost 25ms per streamed chunk. */
const HTML_PULL_MS = 250

/* A second save of the same frame must reach the server after the first,
   even if the Inspector closed and reopened while the first was in flight. */
const writes = new Map<string, Promise<void>>()

function submit(session: EditorSession, id: string, change: HtmlChange & { base: HtmlSource }, finish: () => void) {
  const { htmlDrafts } = session
  const { html: value, base, recovered } = change
  function markSaved() {
    if (htmlDrafts.getState()[id] !== change) return
    const saved = { state: 'saved' as const }
    htmlDrafts.setState({ [id]: saved })
    window.setTimeout(() => {
      if (htmlDrafts.getState()[id] !== saved) return
      const { [id]: _expired, ...rest } = htmlDrafts.getState()
      htmlDrafts.setState(rest, true)
    }, 1500)
  }

  /* The HTTP answer can be all we get while the room is reconnecting.
     Never revive a removed frame or cover a newer broadcast or local edit. */
  function receive(frame: Frame) {
    const state = useStore.getState()
    const current = state.canvas?.frames.find((f) => f.id === id)
    if (!current || current.canvasId !== frame.canvasId || frame.id !== id) return 'missing'
    if (current.updatedAt > frame.updatedAt) return 'stale'
    if (!hasLocalEdit(id) && !state.streams[id]) {
      if (state.canvas?.frameStore === 'actor') noteRoomHtml(frame)
      if (current.updatedAt < frame.updatedAt) state.upsertFrame(frame)
      // Actor metadata can arrive first, carrying the revision but no HTML.
      // Keep the room's fields and let the store prefer a newer rendering.
      else if (state.canvas?.frameStore === 'actor' && current.html !== frame.html)
        state.upsertFrame({ ...current, html: frame.html, rendered: frame.rendered })
    }
    return 'current'
  }

  async function save() {
    try {
      const state = useStore.getState()
      if (state.canvasNotFound || !canEditOpenCanvas(state) || !state.canvas?.frames.some((frame) => frame.id === id)) {
        htmlDrafts.setState({ [id]: { ...change, failure: 'retry' } })
        return
      }
      const prior = writes.get(id)
      const savedFrame = await api.updateFrame(id, { html: value }, base.updatedAt, {
        requireCommit: true,
        after: prior?.then(() => base.updatedAt),
      })
      const before = base.html
      // Keystrokes made during this request share this base. A room update,
      // including one already newer than our reply, must never advance it.
      base.html = savedFrame.html
      base.updatedAt = savedFrame.updatedAt
      // Already queued saves still need this revision after navigation, but
      // their undo steps and notices must never enter a new visit.
      // A late reply from before deletion no longer proves the draft is accessible.
      if (session.disposed || useStore.getState().canvasNotFound) return
      if (receive(savedFrame) === 'missing') {
        if (htmlDrafts.getState()[id] === change) htmlDrafts.setState({ [id]: { ...change, failure: 'retry' } })
        return
      }
      const entry = recordUpdate(id, { html: before }, { html: savedFrame.html }, recovered)
      if (entry) {
        entry.version = savedFrame.updatedAt
        if (recovered) entry.recoveredHtml = 'confirmed'
      }
      markSaved()
    } catch (err) {
      if (session.disposed || useStore.getState().canvasNotFound) return
      const conflict = err instanceof ApiError && err.status === 409
      const frame = frameConflict(err)
      // Further typing can supersede this draft while its receipt is in flight.
      if (conflict && (err.body.currentOnly || frame?.html === value)) guardEarlierHtml(id)
      if (htmlDrafts.getState()[id] !== change) return
      const remote =
        frame &&
        typeof frame.html === 'string' &&
        Number.isSafeInteger(frame.updatedAt) &&
        frame.updatedAt > base.updatedAt &&
        receive(frame) === 'current'
          ? { html: frame.html, updatedAt: frame.updatedAt }
          : undefined
      /* The first request may have landed without a reply. Equality proves
         the draft is there, but not who saved it. Don't invent an undo step. */
      if (remote?.html === value) {
        markSaved()
        useStore.getState().pushNotice(t('inspector.alreadySaved'))
        return
      }
      useStore
        .getState()
        .pushNotice(conflict ? t('inspector.htmlConflict') : errorMessage(err, t('inspector.draftFailed')))
      htmlDrafts.setState({
        [id]: { ...change, failure: conflict ? 'conflict' : 'retry', remote, notice: useStore.getState().notice },
      })
    } finally {
      finish()
    }
  }

  const pending = save().finally(() => {
    if (writes.get(id) === pending) writes.delete(id)
  })
  writes.set(id, pending)
  trackSave(pending, session)
  return pending
}

/** A retry uses the original revision. Only a confirmed comparison may
 *  replace the revision the person reviewed, even if a newer one is visible. */
export function saveHtmlDraft(id: string, draft: HtmlChange) {
  const session = editorSession()
  const state = useStore.getState()
  const base = draft.remote ?? draft.base
  if (
    !base ||
    !draft.failure ||
    session.htmlDrafts.getState()[id] !== draft ||
    state.canvasNotFound ||
    !canEditOpenCanvas(state) ||
    !state.canvas?.frames.some((frame) => frame.id === id) ||
    !frameHtmlReady(state, id) ||
    state.streams[id]
  )
    return
  const change = { state: 'dirty' as const, html: draft.html, name: draft.name, base, recovered: true as const }
  session.htmlDrafts.setState({ [id]: change })
  return submit(session, id, change, beginFrameSave(id))
}

export function discardHtmlDraft(id: string, draft: HtmlChange) {
  const { htmlDrafts } = editorSession()
  if (!draft.failure || htmlDrafts.getState()[id] !== draft) return
  const { [id]: _discarded, ...rest } = htmlDrafts.getState()
  htmlDrafts.setState(rest, true)
}

export function useFrameHtmlEditor({ id, name, html, updatedAt }: Frame) {
  const session = editorSession()
  const { htmlDrafts } = session
  const edit = useDraftStore(htmlDrafts, (drafts) => drafts[id])
  const htmlReady = useStore((s) => frameHtmlReady(s, id))
  const [editing, setEditing] = useState(false)
  const dirty = edit?.state === 'dirty' ? edit : undefined
  const initial = () => ({ text: dirty?.html ?? html, base: dirty?.base ?? { html, updatedAt } })
  const [field, setField] = useState(initial)
  const [source, setSource] = useState({ id, htmlReady })
  const lastPull = useRef(0)
  const queued = useRef<{ flush: () => void; cancel: () => void } | null>(null)

  /* A page can arrive while the field has focus. Never edit its placeholder. */
  if (source.id !== id || source.htmlReady !== htmlReady) {
    setSource({ id, htmlReady })
    setField(initial)
  } else if (dirty?.base && (dirty.html !== field.text || dirty.base !== field.base)) {
    // Review can edit the same draft while the Inspector stays mounted.
    setField({ text: dirty.html, base: dirty.base })
  }

  /* Focus defers remote changes until blur. A failed or pending draft also
     survives closing the Inspector and returning to the same frame. */
  useEffect(() => {
    if (!htmlReady || editing || dirty || (html === field.text && updatedAt === field.base.updatedAt)) return
    const pull = () => {
      lastPull.current = performance.now()
      setField({ text: html, base: { html, updatedAt } })
    }
    const wait = lastPull.current + HTML_PULL_MS - performance.now()
    if (wait <= 0) return pull()
    const timer = window.setTimeout(pull, wait)
    return () => window.clearTimeout(timer)
  }, [id, html, updatedAt, field, editing, dirty, htmlReady])

  /* Hand off the old draft before the next frame can reuse the timer, and
     before CanvasPage tears down the room on navigation. */
  useLayoutEffect(() => () => queued.current?.flush(), [id, session])

  function onHtmlChange(value: string) {
    if (session.disposed || !frameHtmlReady(useStore.getState(), id)) return
    /* A rejected revision cannot autosave. Keep edits local until review. */
    if (dirty?.failure === 'conflict') {
      htmlDrafts.setState({ [id]: { ...dirty, html: value } })
      return
    }
    queued.current?.cancel()
    const finish = beginFrameSave(id)
    const change = {
      html: value,
      name,
      state: 'dirty' as const,
      base: dirty?.base ?? field.base,
      recovered: dirty?.recovered,
    }
    htmlDrafts.setState({ [id]: change })
    setField({ text: value, base: change.base })

    function flush() {
      window.clearTimeout(timer)
      queued.current = null
      void submit(session, id, change, finish)
    }
    const timer = window.setTimeout(flush, 700)
    queued.current = {
      flush,
      cancel: () => {
        window.clearTimeout(timer)
        finish()
      },
    }
  }

  function discard() {
    if (dirty) discardHtmlDraft(id, dirty)
    setField({ text: html, base: { html, updatedAt } })
  }

  return {
    draft: field.text,
    htmlReady,
    saveState: edit?.state ?? 'idle',
    failure: dirty?.failure,
    discard,
    retry: () => {
      if (dirty?.failure === 'retry') void saveHtmlDraft(id, dirty)
    },
    onHtmlChange,
    setEditing,
  }
}
