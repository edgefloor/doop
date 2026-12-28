import { useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { useStore, type ComposerSend } from '../lib/store'
import { api, ApiError, type Allowance } from '../lib/api'
import { posthog } from '../lib/posthog'
import { formatMegabytes } from '../lib/planFeatures'
import { PRO_UPLOAD_BYTES } from '../../shared/billing'
import { uploadImageFrames } from '../lib/frameClipboard'
import { arrivedDeliverable } from '../lib/composerFlight'
import { isResidentLimit, meterText, useAllowance } from './TeamAllowance'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Textarea } from './ui/textarea'
import { Note } from './ui/note'
import { Tooltip } from './ui/tooltip'
import { TondoMark } from './Logo'
import { ArrowUpIcon, AttachmentIcon, BookOpenIcon, CopyIcon, PlusIcon, UploadIcon, XIcon } from './ui/icons'
import { cancelReply, editReply, sendReply, useReplyDraft } from './chatReply'
import { focusComposerOnClick } from '../hooks/use-mobile'
import { ModelPicker } from './ModelPicker'
import { navigate } from '../lib/navigate'
import { useSkillMenu } from './SkillMenu'
import { currentRunnerPick, useRunnerPick } from '../lib/runnerPick'
import { resolveRunnerPick, harnessName } from '../../shared/agentRunner'
import { AGENT_ROLES, DEFAULT_ROLE_ID, mentionedRoles } from '../../shared/agents'
import { MAX_ORBIT_REFERENCES, type OrbitContext } from '../../shared/orbitContext'
import { exceedsCardTargetLimit, MAX_CARD_TARGETS, MAX_CARD_CHARS } from '../../shared/cardScope'
import { useOrbitDraft } from '@/lib/orbitContext'
import { copyCanvasPrompt } from '@/lib/canvasPrompt'
import { OrbitContextPicker } from './OrbitContextPicker'
import { OrbitChips, OrbitSuggestions, staleContext } from './OrbitSelection'
import { t as translate, useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/**
 * The canvas's front door to the resident team: the prompt composer
 * docked to the bottom of the Agents tab. It queues a board card without
 * anyone having to discover the board first; the tasks it starts show up in
 * the list above it.
 *
 * Screenshots and images attach via the paperclip (or a paste into the
 * field); on send they land on the canvas as reference frames and the card
 * carries their ids so the agent looks at them before designing.
 */

const MAX_ATTACHMENTS = 4
/* The chips float over this reserved strip so picking a layer doesn't shift chat. */
export const SCOPE_ROW_CLEARANCE = 'pb-12 phone:pb-2'
/** the field grows with the draft up to this many lines, then scrolls */
const MAX_COMPOSER_LINES = 6
/** a ⌘/ older than this is ignored by a composer that mounts later */
const FOCUS_REQUEST_TTL_MS = 2000

/** How long after a submit a newly created frame still gets the camera. */
const FLY_WINDOW_MS = 3 * 60_000

let cancelPendingFlight: (() => void) | null = null

/**
 * After a submit, the first frame that wasn't on the canvas before gets a
 * camera flight — the deliverable must stream in on-screen, never somewhere
 * off-canvas the user has to go find. A store subscription rather than an
 * effect: the composer lives in a panel tab, and switching tabs (or closing
 * the panel) while the agent works must not cancel the flight. Leaving the
 * canvas does: another canvas's frames are all "new" to this watch, and a
 * flight there would land on something unrelated. A newer submit replaces
 * an older watch. A component's main is not the deliverable: the watch
 * keeps waiting past it rather than pulling the person onto the Components
 * page.
 */
function flyToNextFrame(canvasId: string, extraKnown: string[]) {
  cancelPendingFlight?.()
  const known = new Set([...(useStore.getState().canvas?.frames ?? []).map((f) => f.id), ...extraKnown])
  const unsubscribe = useStore.subscribe((s) => {
    /* null while a canvas loads — only a different canvas ends the watch */
    if (!s.canvas) return
    if (s.canvas.id !== canvasId) return stop()
    const arrived = arrivedDeliverable(s.canvas, known)
    if (!arrived) return
    stop()
    s.requestFlyTo(arrived.id)
  })
  const timer = window.setTimeout(stop, FLY_WINDOW_MS)
  function stop() {
    unsubscribe()
    window.clearTimeout(timer)
    if (cancelPendingFlight === stop) cancelPendingFlight = null
  }
  cancelPendingFlight = stop
}

/** How long the "on it" confirmation stays up after a send. */
const SENT_NOTE_MS = 5000

function setSend(send: ComposerSend | null) {
  useStore.getState().setComposerSend(send)
}

/**
 * The send itself, detached from the component: the composer unmounts with
 * its tab, and a send that fails after the user switched away must still
 * report back when the tab returns. Progress and outcome go to the store;
 * the draft is cleared only once the card is queued, so a failure leaves
 * the text in place for a retry.
 */
async function sendPrompt(args: {
  canvasId: string
  text: string
  files: File[]
  context: OrbitContext
  allowance: Allowance | null
}): Promise<void> {
  const { canvasId, text, files, context, allowance } = args
  const { scope } = context
  const store = useStore.getState()
  if (store.composerSend?.status === 'busy') return
  /* Check before uploading files when the allowance looks exhausted. Text alone
     can go straight to the server, which can recognise work already in progress
     even when the last free task was just spent. */
  if (files.length && allowance && !allowance.byoModel && allowance.used >= allowance.limit) {
    setSend({ canvasId, status: 'busy' })
    const fresh = await api.agentAllowance().catch(() => null)
    setSend(null)
    if (useStore.getState().canvas?.id !== canvasId) return
    if (fresh && !fresh.byoModel && fresh.used >= fresh.limit) {
      store.setLimitWall(true)
      return
    }
  }
  setSend({ canvasId, status: 'busy' })
  try {
    /* attachments first: each becomes a reference frame on the canvas, and
       the card carries the frame ids so the agent views them before
       designing. Known-ids include them so the camera saves its flight for
       the agent's deliverable, not the user's own screenshots. */
    const refFrames = await uploadImageFrames(canvasId, files, { fallbackName: 'Attached image' })
    if (staleContext(useStore.getState().canvas, canvasId, context)) throw new Error(translate('panels.orbitStale'))
    /* the composer's pick rides on the card, so the task runs on what the
       picker beside the send button shows */
    const runner = currentRunnerPick()
    /* "@copy tighten the hero" goes to the Copywriter, "@copy @a11y …" to
       both in that order; no mention is Tondo's */
    const mentioned = mentionedRoles(text, store.canvas?.team ?? AGENT_ROLES).map((role) => role.id)
    const card = await api.addCard(
      canvasId,
      text,
      mentioned.length > 0 ? mentioned : [DEFAULT_ROLE_ID],
      refFrames.map((f) => f.id),
      scope,
      runner,
      context,
    )
    if (card.failedAt) throw new Error(card.failureReason || translate('panels.promptSendFailed'))
    if (card.submission === 'existing') {
      setSend(null)
      store.pushNotice(translate(card.endedAt ? 'panels.chatDone' : 'panels.promptAlreadyQueued'))
      return
    }
    posthog.capture('prompt_bar_submitted', {
      retried: card.submission === 'retry',
      attachments: refFrames.length,
      agents: mentioned.length,
      scope: scope ? (scope.selector ? 'element' : 'frame') : 'none',
      targets: scope ? 1 + (scope.additionalTargets?.length ?? 0) : 0,
      runner: runner?.provider ?? 'default',
    })
    if (useStore.getState().canvas?.id === canvasId)
      flyToNextFrame(
        canvasId,
        refFrames.map((f) => f.id),
      )
    store.setComposerDraft(canvasId, '')
    const sent: ComposerSend = { canvasId, status: 'sent', at: Date.now() }
    setSend(sent)
    window.setTimeout(() => {
      if (useStore.getState().composerSend === sent) setSend(null)
    }, SENT_NOTE_MS)
  } catch (err) {
    if (isResidentLimit(err)) {
      store.setLimitWall(true)
      setSend(null)
    } else {
      console.error(err)
      setSend({
        canvasId,
        status: 'error',
        message:
          err instanceof ApiError && err.status === 409
            ? translate('panels.orbitStale')
            : err instanceof Error
              ? err.message
              : translate('panels.promptSendFailed'),
        at: Date.now(),
      })
    }
  } finally {
    /* every meter on screen re-reads the allowance, mounted or not */
    useStore.getState().allowanceChanged()
  }
}

/** Size the field to its draft, up to MAX_COMPOSER_LINES. */
function autosize(ta: HTMLTextAreaElement) {
  ta.style.height = 'auto'
  if (!ta.scrollHeight) return // not laid out (hidden, or a DOM without layout)
  const line = parseFloat(getComputedStyle(ta).lineHeight) || 20
  ta.style.height = `${Math.min(ta.scrollHeight, Math.round(line * MAX_COMPOSER_LINES))}px`
}

interface Attachment {
  file: File
  /** object URL for the thumbnail, revoked on removal/submit */
  preview: string
}

export function PromptBar({ canvasId }: { canvasId: string }) {
  const workspaceId = useStore((s) => s.canvas?.workspaceId)
  return <CanvasComposer key={JSON.stringify([canvasId, workspaceId])} canvasId={canvasId} />
}

function CanvasComposer({ canvasId }: { canvasId: string }) {
  const t = useT()
  const { context, setContext, reset } = useOrbitDraft(canvasId)
  const { scope, references = [] } = context
  const [picker, setPicker] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [copying, setCopying] = useState(false)
  const focusAt = useStore((s) => s.composerFocusAt)
  const reply = useReplyDraft(canvasId)
  const replyLabel = useId()
  const draft = useStore((s) => s.composerDrafts[canvasId] ?? '')
  const text = reply?.text ?? draft
  const setDraft = useStore((s) => s.setComposerDraft)
  /* this canvas's send only: another canvas's outcome is not ours to show */
  const send = useStore((s) => (s.composerSend?.canvasId === canvasId ? s.composerSend : null))
  const busy = reply?.busy || send?.status === 'busy' || uploading || copying
  const sent = !reply && send?.status === 'sent'
  const sendError = send?.status === 'error' ? send.message : null
  const { allowance } = useAllowance()
  /* the meter names the connection the next task goes to: the composer's pick */
  const runnerStore = useRunnerPick()
  const picked = resolveRunnerPick(runnerStore.runners, runnerStore.stored)
  const pickedProvider = picked?.pick.provider
  const harness = harnessName(pickedProvider ?? runnerStore.runners?.default)
  const ask = harness ? t('panels.askHarness', { name: harness }) : t('panels.promptAria')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  /* attachment slips (too big, too many) — local and brief, unlike a failed
     send, which the store keeps until the draft changes */
  const [attachError, setAttachError] = useState<string | null>(null)
  /* an image file is being dragged over the composer */
  const [dropping, setDropping] = useState(false)
  const error = reply ? reply.error : (attachError ?? sendError)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const skillMenu = useSkillMenu({
    from: { canvasId },
    text,
    setText: (value) => (reply ? editReply(reply, value) : setDraft(canvasId, value)),
    inputRef,
    /* the store keeps the draft per canvas, so leaving to add a skill loses nothing */
    offerNew: !reply,
  })
  const meter = reply ? null : meterText(allowance, t, pickedProvider, picked?.runner.name)

  const replying = !!reply
  useLayoutEffect(() => {
    if (inputRef.current) autosize(inputRef.current)
  }, [text])

  /* On phones the sheet listens on document capture. Reserve Escape for
     the field (or its skill menu) before the sheet dismisses itself. */
  useEffect(() => {
    if (!replying) return
    function reserveEscape(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape' && event.target === inputRef.current && !event.isComposing) event.preventDefault()
    }
    window.addEventListener('keydown', reserveEscape, true)
    return () => window.removeEventListener('keydown', reserveEscape, true)
  }, [replying])

  const focusReply = reply?.focus
  useLayoutEffect(() => {
    if (focusReply) inputRef.current?.focus({ preventScroll: true })
  }, [focusReply])

  /* ⌘/: the page has opened the panel on this tab — take the keyboard. The
     request is a timestamp so a composer mounted later (a tab switch some
     minutes on) does not re-run an old one. */
  useEffect(() => {
    if (focusAt && Date.now() - focusAt < FOCUS_REQUEST_TTL_MS) inputRef.current?.focus({ preventScroll: true })
  }, [focusAt])

  /* previews are object URLs — release whatever is still held on unmount
     (via a ref: an empty-deps cleanup would close over the first render) */
  const attachmentsRef = useRef(attachments)
  useEffect(() => {
    attachmentsRef.current = attachments
  }, [attachments])
  useEffect(() => () => attachmentsRef.current.forEach((a) => URL.revokeObjectURL(a.preview)), [])

  function showError(msg: string) {
    setAttachError(msg)
    window.setTimeout(() => setAttachError(null), 5000)
  }

  function addFiles(list: Iterable<File>) {
    const images = [...list].filter((f) => f.type.startsWith('image/'))
    if (!images.length) return
    /* Joining a paid workspace also lifts the limit on personal canvases. Only
       the server knows the current membership, so reject just the absolute cap here. */
    const limit = PRO_UPLOAD_BYTES
    const oversize = images.find((f) => f.size > limit)
    const fitting = images.filter((f) => f.size <= limit)
    const room = MAX_ATTACHMENTS - attachments.length
    if (oversize) showError(t('panels.promptTooBig', { name: oversize.name, size: formatMegabytes(limit) }))
    else if (fitting.length > room) showError(t('panels.promptTooMany', { count: MAX_ATTACHMENTS }))
    const ok = fitting.slice(0, Math.max(0, room))
    if (ok.length)
      setAttachments((cur) => [...cur, ...ok.map((file) => ({ file, preview: URL.createObjectURL(file) }))])
  }

  function removeAttachment(preview: string) {
    URL.revokeObjectURL(preview)
    setAttachments((cur) => cur.filter((a) => a.preview !== preview))
  }

  function insert(value: string) {
    setPicker(false)
    setDraft(canvasId, text ? text + '\n' + value : value)
    inputRef.current?.focus({ preventScroll: true })
  }

  function valid() {
    if (exceedsCardTargetLimit(scope)) {
      showError(t('panels.promptTooManyTargets', { count: MAX_CARD_TARGETS }))
      return false
    }
    if (staleContext(useStore.getState().canvas, canvasId, context)) {
      showError(t('panels.orbitStale'))
      return false
    }
    setAttachError(null)
    return true
  }

  function clearFiles() {
    attachments.forEach((a) => URL.revokeObjectURL(a.preview))
    setAttachments([])
  }

  /* Clipboard text cannot refer to a local File. Placing it on the canvas is
     a separate, visible action and does not also copy or submit the draft. */
  async function upload() {
    if (busy || !valid()) return
    if (references.length + attachments.length > MAX_ORBIT_REFERENCES) {
      showError(t('panels.orbitLimit', { count: MAX_ORBIT_REFERENCES }))
      return
    }
    setUploading(true)
    try {
      const frames = await uploadImageFrames(
        canvasId,
        attachments.map((a) => a.file),
      )
      const state = useStore.getState()
      if (state.canvas?.id !== canvasId) return
      for (const frame of frames) state.upsertFrame(frame)
      const current = useStore.getState().orbitDraft
      if (current)
        useStore.setState({
          orbitDraft: {
            ...current,
            context: {
              ...current.context,
              references: [
                ...(current.context.references ?? []),
                ...frames.map((f) => ({ kind: 'image' as const, frameId: f.id })),
              ],
            },
          },
        })
      clearFiles()
    } catch (error) {
      showError(error instanceof Error ? error.message : t('panels.promptSendFailed'))
    } finally {
      setUploading(false)
    }
  }

  async function copy() {
    if (busy || attachments.length || !valid()) return
    setCopying(true)
    try {
      await copyCanvasPrompt(canvasId, [], useStore.getState().pushNotice, { ...context, task: text })
    } finally {
      setCopying(false)
    }
  }

  async function submit(prompt: string) {
    const clean = prompt.trim()
    if (!clean || busy) return
    if (reply) return sendReply(reply)
    if (!valid()) return
    if (clean.length > MAX_CARD_CHARS) {
      showError(t('panels.orbitTaskLength', { count: MAX_CARD_CHARS }))
      return
    }
    const files = attachments.map((a) => a.file)
    await sendPrompt({ canvasId, text: clean, files, context, allowance })
    if (useStore.getState().composerDrafts[canvasId] === '') {
      clearFiles()
      reset()
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || skillMenu.onKeyDown(e)) return
    if (e.key === 'Escape' && reply) {
      e.preventDefault()
      e.stopPropagation()
      cancelReply(reply, true)
      return
    }
    if (e.key === 'Escape' && scope && !busy) {
      e.preventDefault()
      setContext({ ...context, scope: undefined })
      return
    }
    /* Enter sends, ⇧Enter breaks the line; an Enter that commits an IME
       composition is neither */
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (!e.repeat) void submit(text)
    }
  }

  /* dropped images attach like pasted ones; claiming the drag keeps the
     canvas, which listens on the window, from turning it into frames */
  function onDragOver(e: DragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = busy || reply ? 'none' : 'copy'
    if (reply) return
    setDropping(!busy)
  }

  function onDragLeave(e: DragEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    setDropping(false)
    if (!busy && !reply) addFiles(e.dataTransfer.files)
  }

  return (
    <div
      className={cn(
        'relative mx-2 mb-2 flex min-w-0 shrink-0 flex-col gap-2 rounded-panel border border-line-soft bg-sub px-2.5 py-2 shadow-ring has-[textarea:focus]:border-ink-faint',
        /* The skill list opens above the form and must be able to leave the shell. */
        !skillMenu.menu &&
          'phone:max-h-[calc(100%-1rem)] phone:overflow-y-auto phone:overscroll-contain phone:[&>*]:shrink-0',
        dropping && 'bg-paper-deep',
      )}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {reply ? (
        <div className="flex items-center gap-1">
          <span
            id={replyLabel}
            className="line-clamp-2 min-w-0 flex-1 text-label break-words text-ink-soft"
            title={reply.prompt}
          >
            {t('panels.chatReplyTo', { prompt: reply.prompt })}
          </span>
          <Button
            variant="bare"
            size="icon-sm"
            className="phone:size-9"
            aria-label={t('panels.chatCancelReply')}
            title={t('panels.chatCancelReply')}
            disabled={reply.busy}
            onClick={(event) => cancelReply(reply, focusComposerOnClick(event))}
          >
            <XIcon />
          </Button>
        </div>
      ) : (
        <>
          {(scope || references.length > 0) && <OrbitChips context={context} setContext={setContext} disabled={busy} />}
          <OrbitSuggestions scope={scope} disabled={busy} onInsert={insert} />
          {picker && (
            <OrbitContextPicker
              canvasId={canvasId}
              references={references}
              onChange={(next) => setContext({ ...context, references: next })}
              onClose={() => setPicker(false)}
              onInsert={insert}
            />
          )}
          {attachments.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {attachments.map((a) => (
                <div key={a.preview} className="relative h-11 w-11 overflow-hidden rounded-row bg-paper shadow-ring">
                  <img src={a.preview} alt={a.file.name} className="block h-full w-full object-cover" />
                  <Button
                    variant="bare"
                    className="absolute right-0.5 top-0.5 size-4 justify-center rounded-full bg-black/55 p-0 text-label leading-none text-white hover:bg-black/70 hover:text-white phone:size-6"
                    aria-label={t('panels.promptRemoveAttachment', { name: a.file.name })}
                    disabled={busy}
                    onClick={() => removeAttachment(a.preview)}
                  >
                    <XIcon size={10} />
                  </Button>
                </div>
              ))}
              <Button
                size="sm"
                variant="bare"
                className="max-w-full whitespace-normal text-left"
                disabled={busy}
                onClick={() => void upload()}
              >
                <UploadIcon />
                {t('panels.orbitUpload')}
              </Button>
            </div>
          )}
        </>
      )}
      <form
        className="relative rounded-pill"
        onSubmit={(e) => {
          e.preventDefault()
          void submit(text)
        }}
      >
        {!reply && (
          <Input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
            multiple
            hidden
            className="hidden"
            aria-label={t('panels.promptAttach')}
            onChange={(e) => {
              addFiles(e.target.files ?? [])
              e.target.value = '' // same file can be re-picked after removal
            }}
          />
        )}
        {skillMenu.menu}
        <Textarea
          ref={inputRef}
          variant="bare"
          rows={1}
          aria-label={reply ? t('panels.chatReply') : ask}
          aria-describedby={reply ? replyLabel : undefined}
          className="block overflow-y-auto phone:max-h-[max(3rem,calc(var(--app-height)*0.15))] px-0.5 placeholder:text-ink-faint desktop:text-copy/5"
          value={text}
          disabled={busy}
          placeholder={
            reply
              ? t('panels.chatReplyPlaceholder')
              : scope
                ? !scope.selector
                  ? t('panels.promptPlaceholderFrame')
                  : t('panels.promptPlaceholderElement')
                : harness
                  ? t('panels.harnessPlaceholder', { name: harness })
                  : t('panels.promptPlaceholder')
          }
          {...skillMenu.inputProps}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            const images = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'))
            if (images.length) {
              e.preventDefault()
              if (!reply) addFiles(images)
            }
          }}
        />
        {!reply && (
          <div className="mt-2 flex items-center gap-1">
            <Button
              size="sm"
              variant="bare"
              className="min-w-0 shrink gap-1 px-1.5 phone:min-h-9"
              disabled={busy}
              onClick={() => setPicker(true)}
            >
              <PlusIcon className="size-3.5" />
              <span className="truncate">{t('panels.orbitContext')}</span>
            </Button>
            <Button
              variant="bare"
              size="icon-sm"
              className="size-7 rounded-row text-ink-soft phone:size-9"
              aria-label={t('panels.promptAttach')}
              title={t('panels.promptAttachTitle')}
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              <AttachmentIcon className="size-3.5" />
            </Button>
            <Button
              variant="bare"
              size="icon-sm"
              className="size-7 rounded-row text-ink-soft phone:size-9"
              aria-label={t('skills.menuLabel')}
              title={t('skills.menuButton')}
              disabled={busy}
              /* keep the field's caret: the / goes where the person was typing */
              onMouseDown={(e) => e.preventDefault()}
              onClick={skillMenu.openMenu}
            >
              <BookOpenIcon className="size-3.5" />
            </Button>
            <span className="flex-1" />
            <ModelPicker disabled={busy} />
          </div>
        )}
        <div className="mt-2 flex items-center justify-end gap-2 border-t border-line-soft pt-2">
          {!reply && (
            <Button
              size="sm"
              className="min-h-8 min-w-0 flex-1 gap-1 rounded-control px-1.5 phone:min-h-10 sm:flex-initial sm:px-3"
              disabled={busy || attachments.length > 0}
              onClick={() => void copy()}
              title={attachments.length ? t('panels.orbitUpload') : t('panels.orbitCopy')}
            >
              <CopyIcon className="size-3.5" />
              <span className="truncate">{t('panels.orbitCopy')}</span>
            </Button>
          )}
          {/* the meter rides on the send button; a disabled button takes no
              pointer events, so the span under it is what the tooltip hangs on */}
          <Tooltip label={meter ?? t('panels.promptSendTooltip')} side="top" align="end">
            <span
              className="inline-flex min-w-0 rounded-row focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-faint"
              /* while the button is disabled the wrapper takes its tab stop,
                 so the meter can be reached and read without a pointer */
              tabIndex={busy || !text.trim() ? 0 : -1}
              aria-label={meter ?? undefined}
            >
              <Button
                variant="primary"
                size="sm"
                className="min-h-8 min-w-0 rounded-control px-2 phone:min-h-10"
                type="submit"
                // A fast reply can restore a nonempty ordinary draft between clicks.
                onClick={(event) => {
                  if (event.detail > 1) event.preventDefault()
                }}
                aria-label={t(reply ? 'panels.chatSendReply' : 'panels.promptSend')}
                disabled={busy || !text.trim()}
              >
                <span className="truncate">{reply ? t('panels.chatSendReply') : ask}</span>
                {reply?.busy || send?.status === 'busy' ? (
                  <span aria-hidden>…</span>
                ) : (
                  <ArrowUpIcon className="size-3.5" strokeWidth={1.6} />
                )}
              </Button>
            </span>
          </Tooltip>
        </div>
      </form>
      {/* the picked connection's sign-in lapsed: whatever is sent fails until it is reconnected */}
      {!reply && picked?.runner.signedOut && (
        <div className="flex items-center gap-2">
          <Note tone="error" size="sm" className="min-w-0 text-caption">
            {t('panels.promptSignedOut', { name: picked.runner.name })}
          </Note>
          <Button
            size="inline"
            variant="link"
            className="ml-auto flex-none"
            onClick={() => navigate('/settings?pane=agent')}
          >
            {t('panels.promptReconnect')}
          </Button>
        </div>
      )}
      {(error || sent) && (
        <div className="text-caption">
          {error ? (
            <Note role="alert" tone="error" size="sm" className="text-caption">
              {error}
            </Note>
          ) : (
            <Note size="sm" className="text-caption text-ink-soft">
              <TondoMark size={11} /> {t('panels.promptSent')}
            </Note>
          )}
        </div>
      )}
    </div>
  )
}
