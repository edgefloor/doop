import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore as useDraftStore } from 'zustand'
import type { Frame } from '../../shared/types'
import { api, ApiError, errorMessage } from '../lib/api'
import { editorSession, type EditorSession, type HtmlSource } from '../lib/editorSession'
import { beginFrameSave } from '../lib/frameSaves'
import { recordUpdate, trackSave } from '../lib/history'
import { t } from '../lib/i18n'
import { frameHtmlReady } from '../lib/pages'
import { useStore } from '../lib/store'

/* Rewriting the textarea for a large frame can cost 25ms per streamed chunk. */
const HTML_PULL_MS = 250

/* A second save of the same frame must reach the server after the first,
   even if the Inspector closed and reopened while the first was in flight. */
const writes = new Map<string, Promise<void>>()

function submit(
  session: EditorSession,
  id: string,
  change: { html: string; state: 'dirty'; base: HtmlSource },
  finish: () => void,
) {
  const { htmlDrafts } = session
  const { html: value, base } = change
  async function save() {
    try {
      const prior = writes.get(id)
      const savedFrame = prior
        ? await api.updateFrame(
            id,
            { html: value },
            base.updatedAt,
            prior.then(() => base.updatedAt),
          )
        : await api.updateFrame(id, { html: value }, base.updatedAt)
      const before = base.html
      // Keystrokes made during this request share this base. A room update,
      // including one already newer than our reply, must never advance it.
      base.html = savedFrame.html
      base.updatedAt = savedFrame.updatedAt
      // Already queued saves still need this revision after navigation, but
      // their undo steps and notices must never enter a new visit.
      if (session.disposed) return
      const entry = recordUpdate(id, { html: before }, { html: savedFrame.html })
      if (entry) entry.version = savedFrame.updatedAt
      if (htmlDrafts.getState()[id] !== change) return
      const saved = { state: 'saved' as const }
      htmlDrafts.setState({ [id]: saved })
      window.setTimeout(() => {
        if (htmlDrafts.getState()[id] !== saved) return
        const { [id]: _expired, ...rest } = htmlDrafts.getState()
        htmlDrafts.setState(rest, true)
      }, 1500)
    } catch (err) {
      if (htmlDrafts.getState()[id] === change) {
        const conflict = err instanceof ApiError && err.status === 409
        htmlDrafts.setState({ [id]: { ...change, failure: conflict ? 'conflict' : 'retry' } })
        useStore
          .getState()
          .pushNotice(conflict ? t('inspector.htmlConflict') : errorMessage(err, t('inspector.saveFailed')))
      }
    } finally {
      finish()
    }
  }

  const pending = save().finally(() => {
    if (writes.get(id) === pending) writes.delete(id)
  })
  writes.set(id, pending)
  trackSave(pending, session)
}

export function useFrameHtmlEditor({ id, html, updatedAt }: Frame) {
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
    queued.current?.cancel()
    const finish = beginFrameSave(id)
    const change = { html: value, state: 'dirty' as const, base: field.base }
    htmlDrafts.setState({ [id]: change })
    setField({ text: value, base: field.base })

    function flush() {
      window.clearTimeout(timer)
      queued.current = null
      submit(session, id, change, finish)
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
    if (!dirty?.failure || htmlDrafts.getState()[id] !== dirty) return
    const { [id]: _discarded, ...rest } = htmlDrafts.getState()
    htmlDrafts.setState(rest, true)
    setField({ text: html, base: { html, updatedAt } })
  }

  return {
    draft: field.text,
    htmlReady,
    saveState: edit?.state ?? 'idle',
    failure: dirty?.failure,
    discard,
    onHtmlChange,
    setEditing,
  }
}
