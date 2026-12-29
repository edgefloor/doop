import { elementIdSelector } from '../../../shared/elementId'
import type { StackWrite } from '../../../shared/frameStack'
import { canvasPages } from '../../../shared/pages'
import type { Frame, WireFrame } from '../../../shared/types'
import { api, ApiError } from '../api'
import { actorHtmlCurrent, noteRoomHtml, rereadFrames } from '../actorReads'
import { frameHtmlReady } from '../pages'
import { hasLocalEdit } from '../localEdits'
import { remapFrameTargets } from '../../../shared/prototype'
import { discardCopies, relinkCopies } from '../copiedFrames'
import { t } from '../i18n'
import { editorSession } from '../editorSession'
import { requestFrame } from '../frameBridge'
import { clearElementId, elementIdAt, elementName, setElementName } from '../layers'
import { useStore } from '../store'
import { noteTheirSave, savedByOthersSince } from '../theirSaves'
import { loadFramePages } from '../ws'
import { historyChanged } from './push'
import {
  isConflict,
  type Command,
  type Direction,
  type Entry,
  type Patch,
  type Replacement,
  type Snapshot,
} from './entries'

/** A name is metadata, not an HTML snapshot. Undo and rollback must update
 *  the live attribute even while the frame is being text-edited.
 *  `stamp` is the `data-tondo-id` the first rename gives the element it
 *  reaches by position; undo and redo pass the id's own selector and no
 *  stamp, so a layer whose id is gone is refused, never a neighbour renamed. */
export async function saveLayerName(frameId: string, selector: string, name: string | null, stamp?: string) {
  const store = useStore.getState()
  const frame = store.canvas?.frames.find((f) => f.id === frameId)
  if (!frame) throw new Error('Frame removed')
  const before = elementName(frame.html, selector)
  const stamping = !!stamp && elementIdAt(frame.html, selector) === null
  const html = setElementName(frame.html, selector, name, stamp)
  if (html === null) throw new Error('Layer removed')
  const session = editorSession()
  store.patchFrameLocal(frameId, { html })
  const mirrored = requestFrame(frameId, 'tondo:rename', { selector, name, ...(stamping ? { elementId: stamp } : {}) })
  try {
    await api.updateFrame(frameId, { html })
    await mirrored
  } catch (err) {
    const s = useStore.getState()
    const current = s.canvas?.frames.find((f) => f.id === frameId)
    if (
      s.canvas?.id === frame.canvasId &&
      !session.disposed &&
      current &&
      elementName(current.html, selector) === name
    ) {
      /* a stamp this write made goes with it, in the saved and the live document */
      const named = setElementName(current.html, selector, before)
      const rollback = named !== null && stamping ? clearElementId(named, selector) : named
      if (rollback !== null) {
        s.patchFrameLocal(frameId, { html: rollback })
        await requestFrame(frameId, 'tondo:rename', {
          selector,
          name: before,
          ...(stamping ? { elementId: null } : {}),
        })
      }
    }
    throw err
  }
}

/** Write a stacking order: locally at once, then to the server as one
 *  request; a refusal puts every frame back, so the order is never half
 *  changed. Rejects with the server's error after rolling back. */
export async function saveStack(canvasId: string, before: StackWrite[], after: StackWrite[]) {
  const session = editorSession()
  const set = (writes: StackWrite[]) => {
    const s = useStore.getState()
    if (session.disposed || s.canvas?.id !== canvasId) return
    for (const { id, z } of writes) s.patchFrameLocal(id, { z })
  }
  set(after)
  try {
    await api.restackFrames(canvasId, after)
  } catch (err) {
    set(before)
    throw err
  }
}

/* undoing a delete recreates the frame under a fresh server id — every
   other entry that pointed at the old id must follow it */
function remapId(oldId: string, newId: string) {
  const visit = (e: Entry) => {
    if (e.type === 'group' || e.type === 'transfer') e.entries.forEach(visit)
    else if (e.type === 'stack') {
      for (const w of [...e.before, ...e.after]) if (w.id === oldId) w.id = newId
    } else if (e.type !== 'pages' && e.type !== 'guide' && e.type !== 'page-background' && e.frameId === oldId)
      e.frameId = newId
  }
  const { undo, redo } = editorSession().history
  for (const e of [...undo, ...redo]) visit(e)
}

export function relinkHistory(ids: ReadonlyMap<string, string>) {
  const recreated = new Set(ids.values())
  function visit(e: Entry) {
    if (e.type === 'group' || e.type === 'transfer') e.entries.forEach(visit)
    else if (e.type === 'update' && recreated.has(e.frameId)) {
      for (const patch of [e.before, e.after]) {
        if (patch.html) patch.html = remapFrameTargets(patch.html, ids)
      }
    } else if ((e.type === 'create' || e.type === 'delete') && recreated.has(e.frameId)) {
      e.snapshot.html = remapFrameTargets(e.snapshot.html, ids)
    }
  }
  const { undo, redo } = editorSession().history
  for (const entry of [...undo, ...redo]) visit(entry)
}

function createFromSnapshot(e: { snapshot: Snapshot }) {
  const { canvasId, ...rest } = e.snapshot
  const canvas = useStore.getState().canvas
  if (!canvas || canvas.id !== canvasId) throw new Error('ClientCanvas changed')
  const pages = canvasPages(canvas)
  if (!rest.pageId || !pages.some((p) => p.id === rest.pageId)) rest.pageId = pages[0]!.id
  return api.createFrame(canvasId, rest)
}

function acceptFrame(e: Command<'create' | 'delete'>, f: Frame) {
  const store = useStore.getState()
  const live = store.canvas?.frames.find((frame) => frame.id === f.id)
  if (!live || live.updatedAt <= f.updatedAt) store.upsertFrame(f)
  remapId(e.frameId, f.id)
  e.frameId = f.id
  e.version = f.updatedAt
}

export async function recreateReplacements(entries: Command<'create' | 'delete'>[], replacement: Replacement) {
  const session = editorSession()
  const copies: { sourceId: string; frame: Frame; entry: Command<'create' | 'delete'> }[] = []
  try {
    for (const entry of entries) {
      const frame = await createFromSnapshot(entry)
      copies.push({ entry, sourceId: entry.frameId, frame })
      if (session.disposed) throw new Error('ClientCanvas changed')
    }
    const { ids, saved, failed } = await relinkCopies(copies)
    for (const copy of copies) copy.frame = saved.get(copy.frame.id) ?? copy.frame
    if (failed || session.disposed) throw new Error(t('inspector.saveFailed'))
    for (const { entry, frame } of copies) {
      acceptFrame(entry, frame)
      entry.snapshot.html = frame.html
    }
    relinkHistory(ids)
  } catch (error) {
    replacement.cleanup = await discardCopies(copies.map(({ frame }) => ({ id: frame.id, updatedAt: frame.updatedAt })))
    throw error
  }
}

/* The version a guarded write expects the server to hold: the newest this
   browser knows of, its own saves included, so a save by someone else that
   lands meanwhile makes the write a conflict rather than overwrite it. */
function expectedVersion(e: { frameId: string; version?: number }, guarded: boolean): number | undefined {
  if (!guarded || e.version === undefined) return undefined
  const frame = useStore.getState().canvas?.frames.find((f) => f.id === e.frameId)
  return Math.max(e.version, frame?.updatedAt ?? 0)
}

export async function applyStack(e: Command<'stack'>, direction: Direction) {
  const forward = direction === 'redo'
  if (useStore.getState().canvas?.id !== e.canvasId) throw new Error('ClientCanvas changed')
  await saveStack(e.canvasId, forward ? e.before : e.after, forward ? e.after : e.before)
}

export async function applyLayerName(e: Command<'layer-name'>, direction: Direction) {
  const session = editorSession()
  const forward = direction === 'redo'
  /* the name is written into the frame's HTML: its page is read first if this browser has not */
  await loadFramePages([e.frameId])
  if (session.disposed) return null
  await saveLayerName(
    e.frameId,
    e.elementId ? elementIdSelector(e.elementId) : e.selector,
    forward ? e.after : e.before,
  )
  return e
}

// Two tabs can share a room client ID. Only a response to this session's
// own write can advance the guard. Even a confirmed move can carry another
// tab's new HTML, so the fields replay would replace must still match.
function guardPageRead(frameId: string, expected: number, source: Patch) {
  return {
    expected,
    confirm(saved: WireFrame) {
      if (saved?.id !== frameId || saved.updatedAt <= this.expected || saved.html === undefined) return
      const fields = Object.keys(source) as (keyof Patch)[]
      if (fields.every((key) => saved[key] === source[key])) this.expected = saved.updatedAt
    },
  }
}

function conflictFrame(error: unknown) {
  return (error as { body?: { frame?: Frame } }).body?.frame
}

export const changedNotice = (direction: Direction) =>
  useStore.getState().pushNotice(t(direction === 'undo' ? 'actions.undoChanged' : 'actions.redoChanged'))

// A restored document can only be deleted again at its recreated revision.
const protectedRestores = new WeakSet<Entry>()

function protectedRestoreChanged(entry: Command<'create' | 'delete'>) {
  if (!protectedRestores.has(entry)) return false
  const current = useStore.getState().canvas?.frames.find((f) => f.id === entry.frameId)
  return !current || entry.version === undefined || current.updatedAt !== entry.version || hasLocalEdit(entry.frameId)
}

/* A snapshot doesn't earn a new history entry. Older HTML edits can now
   be reached across that gap, so check their source before replay and
   don't merge the next typing burst into one of them. */
export function guardEarlierHtml(frameId: string) {
  // Existence steps can delete the whole document. A transfer depends on
  // every child landing, so never allow it to run only its other half.
  const affected = new Set([frameId])
  function includeDocuments(entry: Entry) {
    if (entry.type === 'group' || entry.type === 'transfer') entry.entries.forEach(includeDocuments)
    else if (
      entry.type === 'create' ||
      entry.type === 'delete' ||
      (entry.type === 'update' && entry.after.html !== undefined)
    )
      affected.add(entry.frameId)
  }

  function keep(entry: Entry, direction: Direction, inTransfer = false): boolean {
    if (entry.type === 'group' || entry.type === 'transfer')
      return entry.entries.every((child) => keep(child, direction, inTransfer || entry.type === 'transfer'))
    if (entry.type === 'create' || entry.type === 'delete') {
      if (!affected.has(entry.frameId)) return true
      // An independent restoration holds the only copy of a deleted frame.
      if (inTransfer || entry.type !== (direction === 'undo' ? 'delete' : 'create')) return false
      protectedRestores.add(entry)
      return true
    }
    if (entry.type !== 'update' || !affected.has(entry.frameId) || entry.after.html === undefined) return true
    if (inTransfer) return false
    entry.recoveredHtml ??= 'confirmed'
    entry.discrete = true
    return true
  }
  const { history } = editorSession()
  const { undo, redo } = history
  // Dropping a transfer also exposes the destination's earlier history.
  // Follow connected documents on both stacks until no new ones appear.
  function retain(entry: Entry, direction: Direction): Entry[] {
    if (keep(entry, direction)) return [entry]
    includeDocuments(entry)
    // The creation side of an invalidated transfer is no longer safe to
    // delete. Keep its missing originals as an independent restoration.
    if (entry.type !== 'transfer' && entry.type !== 'group') return []
    const snapshots: Entry[] = []
    const cleanup: Entry[] = []
    function collect(child: Entry) {
      if (child.type === 'transfer' || child.type === 'group') {
        if (child.type === 'transfer' && child.replacement?.cleanup.length) cleanup.push({ ...child, entries: [] })
        child.entries.forEach(collect)
      } else if (child.type === (direction === 'undo' ? 'delete' : 'create')) {
        protectedRestores.add(child)
        snapshots.push(child)
      }
    }
    collect(entry)
    return snapshots.length ? [{ type: 'group', entries: snapshots }, ...cleanup] : cleanup
  }
  let count: number
  do {
    count = affected.size
    history.undo = history.undo.flatMap((entry) => retain(entry, 'undo'))
    history.redo = history.redo.flatMap((entry) => retain(entry, 'redo'))
  } while (affected.size > count)
  if (undo.length !== history.undo.length || redo.length !== history.redo.length) historyChanged()
}

/* Replaying a recovered draft replaces the entire document. Wait for the
   conditional write before showing it, just as when applying the draft. */
async function applyRecoveredHtml(e: Command<'update'>, direction: Direction) {
  const session = editorSession()
  const state = useStore.getState()
  const frame = state.canvas?.frames.find((f) => f.id === e.frameId)
  const source = direction === 'redo' ? e.before : e.after
  const target = direction === 'redo' ? e.after : e.before
  // The write may have landed despite a lost reply. Seeing its target
  // doesn't tell us who saved it. Offer the removed text for review without
  // granting a Redo that would replace someone else's edit.
  function changed() {
    const live = useStore.getState()
    const current = live.canvas?.frames.find((f) => f.id === e.frameId)
    if (e.recoveredHtml !== 'unconfirmed' || !current || typeof e.after.html !== 'string') {
      changedNotice(direction)
      return null
    }
    // Room metadata may advance ahead of the actual HTML. The old source
    // can't tell us whether the interrupted write landed.
    if (
      live.streams[e.frameId] ||
      !frameHtmlReady(live, e.frameId) ||
      !actorHtmlCurrent(current) ||
      hasLocalEdit(e.frameId)
    )
      throw new Error('Cannot compare recovered HTML yet')
    guardEarlierHtml(e.frameId)
    if (current.html !== e.after.html) {
      if (session.htmlDrafts.getState()[e.frameId]?.state === 'dirty') throw new Error('Draft already in review')
      const remote = { html: current.html, updatedAt: current.updatedAt }
      live.pushNotice(t('inspector.htmlConflict'))
      session.htmlDrafts.setState({
        [e.frameId]: {
          state: 'dirty',
          name: current.name,
          html: e.after.html,
          base: remote,
          remote,
          failure: 'conflict',
          notice: useStore.getState().notice,
        },
      })
    } else changedNotice(direction)
    return null
  }

  if (
    !frame ||
    frame.html !== source.html ||
    !Number.isSafeInteger(frame.updatedAt) ||
    state.streams[e.frameId] ||
    !frameHtmlReady(state, e.frameId) ||
    !actorHtmlCurrent(frame)
  )
    return changed()

  function receive(reply: Frame) {
    const live = useStore.getState()
    const current = live.canvas?.frames.find((f) => f.id === e.frameId)
    if (
      current &&
      typeof reply.html === 'string' &&
      reply.id === current.id &&
      reply.canvasId === current.canvasId &&
      current.updatedAt <= reply.updatedAt &&
      current.html === source.html &&
      !live.streams[e.frameId] &&
      !hasLocalEdit(e.frameId)
    ) {
      noteRoomHtml(reply)
      live.upsertFrame(reply)
    }
  }

  try {
    const saved = await api.updateFrame(e.frameId, target, frame.updatedAt, { requireCommit: true })
    if (session.disposed) return null
    receive(saved)
    target.html = saved.html
    e.recoveredHtml = 'confirmed'
    e.version = saved.updatedAt
    return e
  } catch (error) {
    if (session.disposed) return null
    if (!isConflict(error)) {
      if (!(error instanceof ApiError) || error.status >= 500 || error.status === 429 || error.status === 408) {
        e.recoveredHtml = 'unconfirmed'
        // Our own committed event won't trigger a read if its answer was lost.
        rereadFrames([e.frameId])
        throw error
      }
      useStore.getState().pushNotice(t('inspector.saveFailed'))
      return null
    }
    if (error instanceof ApiError && error.body.currentOnly) e.recoveredHtml = 'unconfirmed'
    const remote = conflictFrame(error)
    if (remote) receive(remote)
    return changed()
  }
}

export async function applyUpdate(e: Command<'update'>, direction: Direction, guarded: boolean) {
  const session = editorSession()
  const forward = direction === 'redo'
  const patch = { ...(forward ? e.after : e.before) }
  let expected = expectedVersion(e, guarded)
  /* an HTML step on a frame whose page this browser has not read: read it
       first, so the save is not refused and the page shows the result */
  if ('html' in patch) {
    // A retry must reuse the pre-timeout revision, even if a room update
    // has already changed the frame while its page is still missing.
    const read =
      expected === undefined
        ? undefined
        : (session.guardedPageReads.get(e.frameId) ?? guardPageRead(e.frameId, expected, forward ? e.before : e.after))
    if (read) session.guardedPageReads.set(e.frameId, read)
    await loadFramePages([e.frameId])
    if (read) {
      expected = read.expected
      session.guardedPageReads.delete(e.frameId)
    }
  }
  if (session.disposed) return null
  if (e.recoveredHtml) return applyRecoveredHtml(e, direction)
  /* a frame that was straight has no rotation to go back to: JSON drops
       an undefined field, so the server is told 0 to clear the turn */
  if ('rotation' in patch && patch.rotation === undefined) patch.rotation = 0
  const canvas = useStore.getState().canvas
  if (patch.pageId !== undefined && canvas) {
    const pages = canvasPages(canvas)
    if (!pages.some((page) => page.id === patch.pageId)) patch.pageId = pages[0]!.id
  }
  const frame = canvas?.frames.find((frame) => frame.id === e.frameId)
  // A peer may have saved while the page was loading. Check again before
  // even showing the optimistic patch, and never advance the write on a read.
  if (guarded && e.version !== undefined && (!frame || savedByOthersSince(e.frameId, e.version)))
    throw new Error('Changed since')
  if (expected !== undefined && frame && frame.updatedAt > expected) {
    // A snapshot can arrive before the room identifies its author. Remember
    // that advance so retrying the same step still protects the new revision.
    noteTheirSave(frame)
    throw new Error('Changed since')
  }
  const rollback = frame
    ? (Object.fromEntries(Object.keys(patch).map((key) => [key, frame[key as keyof Frame]])) as Patch)
    : forward
      ? e.before
      : e.after
  useStore.getState().patchFrameLocal(e.frameId, patch)
  try {
    /* a save that answers with no frame leaves the step unguarded */
    const saved: Frame | undefined = await (expected === undefined
      ? api.updateFrame(e.frameId, patch)
      : api.updateFrame(e.frameId, patch, expected))
    e.version = saved?.updatedAt
    // Remember the actual fallback so the opposite operation stays reversible.
    if (forward) e.after = patch
    else e.before = patch
  } catch (err) {
    if (session.disposed) return null
    /* the server kept the old value — put the local copy back in step
         with it rather than leave a client-only position behind. A
         conflict brings the server's frame; a newer one already here (the
         save that caused it) stays as it is. */
    const s = useStore.getState()
    const remote = isConflict(err) ? conflictFrame(err) : null
    const current = s.canvas?.frames.find((f) => f.id === e.frameId)
    if (!current) throw err // A deletion beats a late conflict response.
    if (remote?.id === e.frameId) {
      // The conflict may arrive before the room event. A retry of this
      // guarded step must not take the winner's revision as its own.
      if (guarded) noteTheirSave(remote)
      if (current.updatedAt <= remote.updatedAt) s.upsertFrame(remote)
    } else if (!frame || current.updatedAt <= frame.updatedAt) s.patchFrameLocal(e.frameId, rollback)
    throw err
  }
  return e
}

export async function applyExistence(e: Command<'create' | 'delete'>, direction: Direction, guarded: boolean) {
  const session = editorSession()
  if ((e.type === 'create') === (direction === 'redo')) {
    /* deleted by someone else before undo could read it: there is nothing to make again */
    if (e.type === 'create' && e.unread) return e
    const frame = await createFromSnapshot(e)
    if (!session.disposed) acceptFrame(e, frame)
  } else {
    if (e.type === 'create' && e.unread) {
      await loadFramePages([e.frameId])
      if (session.disposed) return e
      const frame = useStore.getState().canvas?.frames.find((f) => f.id === e.frameId)
      if (frame) {
        e.snapshot = { ...e.snapshot, html: frame.html }
        e.unread = false
      }
    }
    if (protectedRestoreChanged(e)) {
      if (guarded) throw new Error('Changed since')
      changedNotice(direction)
      return null
    }
    const expected = protectedRestores.has(e) ? e.version : expectedVersion(e, guarded)
    await (expected === undefined ? api.deleteFrame(e.frameId) : api.deleteFrame(e.frameId, expected))
    if (!session.disposed) useStore.getState().removeFrame(e.frameId)
  }
  return e
}
