import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { colorFor, type ElementComment } from '../../shared/types'
import { DEFAULT_ROLE_NAME } from '../../shared/agents'
import { canEditComment } from '../../shared/comments'
import { api, ApiError } from '../lib/api'
import { authClient } from '../lib/auth'
import { useCommentReply, type PostReply } from '../hooks/use-comment-reply'
import { useRoster } from '../hooks/use-roster'
import { cn } from '@/lib/utils'
import { canCommentOpenCanvas, canEditOpenCanvas, useStore } from '../lib/store'
import { useCamera } from '../lib/camera'
import { clientToWorld, dropComment, DRAG_THRESHOLD_PX } from '../lib/commentMove'
import { Button } from './ui/button'
import { Pressable } from './ui/pressable'
import { Textarea } from './ui/textarea'
import { Tooltip } from './ui/tooltip'
import { ArrowDownIcon, CheckIcon, CommentIcon, EditIcon, LinkIcon, SparkIcon, SyncIcon } from './ui/icons'
import { IconButton } from './ui/icon-button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu'
import { MentionText, useAgentMention, useMentionPicker } from './MentionPicker'
import { copyCommentLink } from '../lib/commentLink'
import { RoleMark } from './RoleMark'
import { roleDisplayName, roleHandle, agentDisplayName, commentAuthor } from '../lib/roleDisplayName'
import { useThreadActions } from './useThreadActions'
import { useSkillMenu } from './SkillMenu'
import { useT, type Translate } from '../lib/i18n'
import { usePointerGesture } from './stage/usePointerGesture'
import { isResidentLimit } from './TeamAllowance'
import { fitComposer, placeThread } from './commentPlacement'
import { timeAgo } from '../lib/time'
import { CommentThreadLayer } from './FrameLabelLayer'

/* The comment UI — pins, the composer, an open thread — is shared by the
   frames (element comments, FrameView) and the canvas itself (canvas
   comments, CanvasComments). It is not capped like other counter-scaled
   chrome: it is screen UI the user reads and types in, so it keeps its size
   at every zoom. Only the icon animates, so the pin's measured box stays put. */
export const PIN_SCALE = '-translate-x-1/2 -translate-y-1/2 [scale:calc(1/var(--zoom,1))]'

function commentAuthorColor(author: string): string {
  return `color-mix(in srgb, ${colorFor(author)} 60%, var(--ink))`
}

/* Only the open thread watches for outside taps. The app root excludes portalled menus
   and dialogs. Pins and the prototype surface handle their own clicks. */
function ThreadAnchor({
  anchorRef,
  onDismiss,
  children,
  layered,
}: {
  anchorRef: RefObject<HTMLDivElement | null>
  onDismiss: () => void
  children: ReactNode
  layered: boolean
}) {
  const watch = usePointerGesture()
  const onPress = useEffectEvent((down: PointerEvent) => {
    if (!down.isPrimary || down.button !== 0 || !(down.target instanceof Element)) return
    if (down.target.closest('[data-comment-pin], [data-comment-thread-anchor], [data-proto-comment-surface]')) return
    const dragged = (e: PointerEvent) =>
      Math.abs(e.clientX - down.clientX) + Math.abs(e.clientY - down.clientY) > DRAG_THRESHOLD_PX
    const cancel = watch(down.pointerId, {
      move: (e) => {
        if (dragged(e)) cancel()
      },
      release: (e) => {
        if (!dragged(e)) onDismiss()
      },
    })
  })
  useEffect(() => {
    const root = document.getElementById('root')
    const press = (e: PointerEvent) => onPress(e)
    root?.addEventListener('pointerdown', press, true)
    return () => root?.removeEventListener('pointerdown', press, true)
  }, [])
  return (
    <div
      ref={anchorRef}
      data-comment-thread-anchor
      className={layered ? 'pointer-events-none absolute *:pointer-events-auto' : 'pointer-events-auto'}
    >
      {children}
    </div>
  )
}

/** A thread's pin, colored by its author and reflecting the newest agent
 *  request in the thread (a speech bubble for a note, a spark while an agent is on it, ! when it failed). The
 *  open thread popover renders as its child, so it inherits the pin's
 *  counter-scale. `left`/`top` are in the parent's coordinate space.
 *
 *  Anyone who may comment can drag the pin somewhere else: the pin hides
 *  and a ghost rides the pointer in the world layer (CanvasComments), above
 *  every frame, since this pin may sit inside a frame that clips it. On
 *  release the thread is re-pinned to whatever is under the pointer
 *  (src/lib/commentMove.ts); Esc puts it back. A press that moves less than
 *  the threshold is the click that toggles the thread.
 *
 *  Under a Stage the open thread is portalled into its screen-space layer
 *  (`CommentThreadLayer`), above the frames' size badges, and kept on its
 *  pin as the camera pans and zooms, as Figma's thread is. */
export function CommentPin({
  thread,
  open,
  left,
  top,
  onToggle,
  still = false,
  fixed = false,
  align = 'center',
  children,
}: {
  /** root comment first, then its replies oldest → newest */
  thread: [ElementComment, ...ElementComment[]]
  open: boolean
  left: number
  top: number
  onToggle: () => void
  /** a pin off the canvas (the prototype player): no drag to re-pin and no
   *  menu, both of which read the canvas's camera and layers */
  still?: boolean
  /** A temporary anchor on a hidden frame follows the camera but cannot be dragged. */
  fixed?: boolean
  align?: 'left' | 'center' | 'right'
  children: ReactNode
}) {
  const [root] = thread
  const agentItem = [...thread].reverse().find((x) => x.forAgent && !x.resolvedAt)
  const working = agentItem?.claimedBy && !agentItem.failedAt
  const movable = useStore(canCommentOpenCanvas) && !still && !fixed && !root.resolvedAt
  const dragId = useStore((s) => s.commentDrag?.id)
  const dragged = dragId === root.id
  const [previewOpen, setPreviewOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const canPreview = !open && !dragId && !menuOpen
  if (previewOpen && !canPreview) setPreviewOpen(false)
  /* the click after a drag's release must not toggle the thread */
  const suppressClick = useRef(false)
  /* a press under way, dropped if the pin goes away first (resolved by
     someone else, hidden with ⇧C): its listeners would outlive it */
  const abandonPress = useRef<(() => void) | null>(null)
  useEffect(() => () => abandonPress.current?.(), [])
  const t = useT()
  const threadLayer = useContext(CommentThreadLayer)
  const pinRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const anchorRef = useRef<HTMLDivElement>(null)
  const focusOnOpen = useRef(false)
  const showThread = open && !dragged
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    if (!showThread || !focusOnOpen.current || !anchor) return
    focusOnOpen.current = false
    const target =
      anchor.querySelector<HTMLElement>('textarea:not(:disabled)') ??
      anchor.querySelector<HTMLElement>('[data-comment-popover]')
    target?.focus({ preventScroll: true })
  }, [showThread, threadLayer])
  useLayoutEffect(() => {
    const pin = pinRef.current
    const anchor = anchorRef.current
    if (!showThread || !threadLayer || !pin || !anchor) return
    /* a pin with no box (its frame parked far off screen, useParkedFrames) measures as nothing: the anchor keeps
       following the camera below, and is measured again once the pin has its box back */
    const hasBox = () => pin.getClientRects().length > 0
    /* the anchor is the pin's box in the layer, the thread hangs under it */
    const placement = placeThread(threadLayer, anchor, align)
    const place = () => {
      if (!hasBox()) return
      const p = pin.getBoundingClientRect()
      const l = threadLayer.getBoundingClientRect()
      anchor.style.left = `${p.left - l.left}px`
      anchor.style.top = `${p.top - l.top}px`
      anchor.style.width = `${p.width}px`
      anchor.style.height = `${p.height}px`
      placement?.position()
    }
    place()
    /* a pin back from a parked frame pops in again */
    let boxed = hasBox()
    const back = new ResizeObserver(() => {
      if (hasBox() && !boxed) place()
      boxed = hasBox()
    })
    back.observe(pin)
    let raf = 0
    const unsub = useStore.subscribe((s, prev) => {
      /* a frame moved or resized (a drag, a peer's edit): measured once the
         pin has been drawn where it now is */
      if (s.canvas !== prev.canvas) {
        cancelAnimationFrame(raf)
        raf = requestAnimationFrame(place)
      }
    })
    const unsubCamera = useCamera.subscribe(({ viewport: v }, { viewport: u }) => {
      /* a still pin is not in the canvas's world: the camera moves nothing */
      if (still || v === u) return
      /* the pin is drawn in the world (screen = world × zoom + offset) at a
         constant screen size, so its centre moves with the camera. Worked
         out here rather than measured: the Stage may not have moved the
         world for this camera yet */
      const cx = parseFloat(anchor.style.left) + parseFloat(anchor.style.width) / 2
      const cy = parseFloat(anchor.style.top) + parseFloat(anchor.style.height) / 2
      anchor.style.left = `${parseFloat(anchor.style.left) + ((cx - u.x) / u.zoom) * v.zoom + v.x - cx}px`
      anchor.style.top = `${parseFloat(anchor.style.top) + ((cy - u.y) / u.zoom) * v.zoom + v.y - cy}px`
      placement?.position()
    })
    return () => {
      unsub()
      unsubCamera()
      back.disconnect()
      placement?.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [showThread, threadLayer, left, top, still, align])

  function onPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    e.stopPropagation()
    if (!movable || e.button !== 0) return
    const pin = e.currentTarget
    const origin = { x: e.clientX, y: e.clientY }
    let moving = false
    pin.setPointerCapture(e.pointerId)
    const stop = () => {
      pin.removeEventListener('pointermove', onMove)
      pin.removeEventListener('pointerup', onUp)
      pin.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey, true)
      document.body.style.cursor = ''
      abandonPress.current = null
    }
    const onMove = (ev: PointerEvent) => {
      if (!moving) {
        if (Math.abs(ev.clientX - origin.x) + Math.abs(ev.clientY - origin.y) <= DRAG_THRESHOLD_PX) return
        moving = true
        document.body.style.cursor = 'grabbing'
      }
      useStore.getState().setCommentDrag({ id: root.id, ...clientToWorld(ev.clientX, ev.clientY) })
    }
    const onUp = (ev: PointerEvent) => {
      stop()
      if (!moving) return
      suppressClick.current = true
      window.setTimeout(() => (suppressClick.current = false), 0)
      /* the ghost stays until the move has landed (or was refused), so the
         pin never flashes back to its old place first */
      void dropComment(root, clientToWorld(ev.clientX, ev.clientY)).finally(() =>
        useStore.getState().setCommentDrag(null),
      )
    }
    const onCancel = () => {
      stop()
      if (moving) {
        /* the pointer is still down: the click its release fires must not
           toggle the thread, and the flag must not outlive that release */
        suppressClick.current = true
        pin.addEventListener('pointerup', () => window.setTimeout(() => (suppressClick.current = false), 0), {
          once: true,
        })
      }
      useStore.getState().setCommentDrag(null)
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.stopPropagation()
      onCancel()
    }
    pin.addEventListener('pointermove', onMove)
    pin.addEventListener('pointerup', onUp)
    pin.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey, true)
    abandonPress.current = () => {
      stop()
      if (moving) useStore.getState().setCommentDrag(null)
    }
  }

  const count = thread.length - 1
  const label = `${commentAuthor(root)}: ${root.text}${count ? t('stage.pinReplies', { count }) : ''}`
  const fill = colorFor(root.from)
  const threadView = showThread && (
    <ThreadAnchor anchorRef={anchorRef} onDismiss={onToggle} layered={!!threadLayer}>
      {children}
    </ThreadAnchor>
  )
  const trigger = (
    <Pressable
      ref={triggerRef}
      focus="ring"
      className={cn(
        'group/comment-pin pointer-events-auto grid size-full place-items-center rounded-pin focus-visible:ring-brand focus-visible:ring-offset-2',
        dragged && 'opacity-0',
      )}
      aria-label={label}
      aria-describedby={undefined}
      aria-expanded={showThread}
      onPointerDown={onPointerDown}
      /* the pin's own menu: stopped here so the frame's or the canvas's
         menu, whose triggers wrap this one, does not open behind it */
      onContextMenu={(e) => e.stopPropagation()}
      onClick={(event) => {
        if (suppressClick.current) {
          suppressClick.current = false
          return
        }
        focusOnOpen.current = !open && event.detail === 0
        onToggle()
      }}
    >
      {showThread && !still ? (
        <span
          aria-hidden
          className="pointer-events-none size-5 rounded-full border-2 shadow-card ring-2 ring-white"
          style={{ borderColor: fill }}
        />
      ) : (
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none relative grid size-full place-items-center rounded-pin border-2 border-white text-body text-white motion-safe:animate-[chip-in_0.25s_ease]',
            agentItem?.failedAt
              ? 'bg-accent-ink font-semibold shadow-[0_0_0_3px_rgba(208,52,31,0.2),var(--shadow-card)]'
              : 'shadow-card',
            working &&
              "after:absolute after:-inset-1.5 after:rounded-pin after:border-2 after:border-white after:opacity-50 after:content-[''] after:[animation:stream-pulse_1.1s_ease-in-out_infinite]",
            'motion-safe:transition-[scale] motion-safe:duration-fast motion-safe:ease-out-cubic motion-safe:group-hover/comment-pin:scale-110 motion-safe:group-active/comment-pin:scale-[0.96]',
          )}
          style={agentItem?.failedAt ? undefined : { backgroundColor: fill }}
        >
          {agentItem?.failedAt ? '!' : working ? <SparkIcon size={14} /> : <CommentIcon size={14} />}
        </span>
      )}
    </Pressable>
  )
  const pin = (
    <div
      data-comment-pin
      onKeyDown={(event) => {
        if (!showThread || event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
        event.stopPropagation()
        triggerRef.current?.focus({ preventScroll: true })
        onToggle()
      }}
      className={cn('pointer-events-none absolute z-[4] size-[26px]', PIN_SCALE)}
      ref={pinRef}
      style={{ left, top }}
    >
      <Tooltip
        open={canPreview && previewOpen}
        onOpenChange={(next) =>
          setPreviewOpen(canPreview && next && !!triggerRef.current?.matches(':hover, :focus-visible'))
        }
        disableHoverableContent
        aria-hidden="true"
        side="bottom"
        updatePositionStrategy="always"
        hideWhenDetached
        className="pointer-events-none w-55 rounded-card bg-surface p-2.5 font-normal text-ink shadow-float motion-reduce:animate-none"
        label={
          <div data-comment-preview>
            <p className="truncate font-medium" style={{ color: commentAuthorColor(root.from) }}>
              {commentAuthor(root)}
            </p>
            <p className="mt-1 line-clamp-3 whitespace-pre-line wrap-anywhere text-caption">{root.text}</p>
            {count > 0 && <p className="mt-1 text-ink-soft">{t('stage.replies', { count })}</p>}
          </div>
        }
      >
        {still ? trigger : <ContextMenuTrigger asChild>{trigger}</ContextMenuTrigger>}
      </Tooltip>
      {threadView && (threadLayer ? createPortal(threadView, threadLayer) : threadView)}
    </div>
  )
  if (still) return pin
  return (
    <ContextMenu onOpenChange={setMenuOpen}>
      {pin}
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => void copyCommentLink(root)}>
          <LinkIcon size="rail" />
          {t('stage.copyCommentLink')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function CommentComposer({
  onSubmit,
  onCancel,
  initialText = '',
  placeholder,
}: {
  /** `mentions`: the people picked from the @ list (server/canvasPeople.ts) */
  onSubmit: (text: string, mentions: string[]) => Promise<unknown> | void
  onCancel: () => void
  initialText?: string
  placeholder?: string
}) {
  const t = useT()
  const [text, setText] = useState(initialText)
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const canComment = useStore(canCommentOpenCanvas)
  const layer = useContext(CommentThreadLayer)
  const card = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (card.current && layer) return fitComposer(layer, card.current)
  }, [layer])
  const taRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => taRef.current?.focus(), [])
  /* Keyboard activation and links open a thread without an outside press.
     Only the mounted composer needs to watch for that change. */
  const cancel = useEffectEvent(onCancel)
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.openCommentThreadId && s.openCommentThreadId !== prev.openCommentThreadId) cancel()
      }),
    [],
  )
  const mentions = useMentionPicker({ value: text, onChange: setText, fieldRef: taRef })
  async function send() {
    if (!text.trim() || sending || !canComment) return
    setSending(true)
    setFailed(false)
    try {
      await onSubmit(text, mentions.picked(text))
      /* An earlier request must never close a newer composer. */
      if (taRef.current) onCancel()
    } catch (error) {
      if (isResidentLimit(error)) useStore.getState().setLimitWall(true)
      if (!taRef.current) useStore.getState().pushNotice(t('stage.commentFailed'))
      else {
        setSending(false)
        setFailed(true)
      }
    }
  }
  const canvasId = useStore((s) => s.canvas?.id)
  const skillMenu = useSkillMenu({ from: canvasId ? { canvasId } : undefined, text, setText, inputRef: taRef })
  /* @mention a resident agent to route the comment to it; without one the
     comment is a note for the humans in the room. Asking one takes edit. */
  const roster = useRoster()
  const canAskAgents = useStore(canEditOpenCanvas)
  const mentioned = useAgentMention(text, mentions.picked(text))
  return (
    <div
      ref={card}
      data-comment-composer
      className="w-[240px] rounded-panel bg-surface p-3 shadow-pop motion-safe:animate-[fade-in_0.18s_ease]"
    >
      <div className="relative">
        {skillMenu.menu}
        <Textarea
          ref={taRef}
          readOnly={sending || !canComment}
          variant="bare"
          className="min-h-[58px] desktop:text-body"
          value={text}
          placeholder={placeholder ?? t('stage.commentOnElement')}
          {...skillMenu.inputProps}
          {...mentions.fieldProps}
          onChange={(e) => {
            skillMenu.inputProps.onChange(e)
            mentions.onCaret(e)
          }}
          onSelect={(e) => {
            skillMenu.inputProps.onSelect(e)
            mentions.onCaret(e)
          }}
          onKeyDown={(e) => {
            if (skillMenu.onKeyDown(e) || mentions.onKeyDown(e)) return
            /* keys that finish an IME composition belong to it */
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              void send()
            }
            if (e.key === 'Escape') onCancel()
          }}
        />
        {mentions.list}
      </div>
      {!mentioned && canAskAgents && (
        /* Leave room inside the scrollport for the pills' shadow outlines and focus rings. */
        <div className="-mx-1 mb-2 flex max-h-[124px] flex-wrap gap-1 overflow-y-auto p-1">
          {roster.map((role) => (
            <Button
              key={role.id}
              disabled={sending}
              variant="ghost"
              size="pill"
              className="border-dashed px-2 font-semibold text-ink-soft hover:border-brand hover:bg-transparent hover:text-brand"
              title={`${roleDisplayName(role)} — ${role.blurb}`}
              onClick={() =>
                setText((current) => (current ? current.replace(/\s*$/, ' ') : '') + `@${roleHandle(role, roster)} `)
              }
            >
              <RoleMark role={role} size={13} /> @{roleHandle(role, roster)}
            </Button>
          ))}
        </div>
      )}
      {failed && (
        <p role="alert" className="mb-1.5 text-caption text-accent-ink">
          {t('stage.commentTryAgain')}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        {mentioned && (
          <span className="mr-auto inline-flex items-center gap-1 text-caption font-semibold text-brand">
            <RoleMark role={mentioned} size={13} />
            {t('stage.willPickUp', { name: roleDisplayName(mentioned) })}
          </span>
        )}
        <Button
          variant="solid"
          size="pill"
          className="px-3.5 py-[5px] text-label/4 phone:h-10"
          disabled={!text.trim() || sending || !canComment}
          onClick={() => void send()}
        >
          {t(sending ? 'stage.posting' : 'stage.post')}
        </Button>
      </div>
    </div>
  )
}

type PinnedThread = readonly [ElementComment, ...ElementComment[]]

export function CanvasThread({ thread, detached }: { thread: PinnedThread; detached?: boolean }) {
  const { reply, resolve, resolving } = useThreadActions(thread[0].id)
  return (
    <CommentThread
      thread={thread}
      detached={detached}
      onReply={reply}
      onResolve={() => void resolve()}
      resolving={resolving}
      onRetry={(id) =>
        void api.retryComment(id).catch((err) => {
          if (isResidentLimit(err)) useStore.getState().setLimitWall(true)
          else console.error(err)
        })
      }
    />
  )
}

/** Where an @agent request in the thread stands, or null for a human note. */
function agentStatus(c: ElementComment, t: Translate): ReactNode {
  const target = agentDisplayName(c.targetAgent ?? DEFAULT_ROLE_NAME)
  if (c.failedAt) return t('stage.agentStopped', { name: target })
  if (c.resolvedAt)
    return c.forAgent ? (
      <>
        <CheckIcon size={12} />
        {c.resolvedBy ? agentDisplayName(c.resolvedBy) : target}
      </>
    ) : null
  if (c.claimedBy)
    return (
      <>
        <SparkIcon size={12} />
        {t('stage.isOnIt', { name: agentDisplayName(c.claimedBy) })}
      </>
    )
  return c.forAgent ? (
    <>
      <SparkIcon size={12} />
      {t('stage.waitingFor', { name: target })}
    </>
  ) : null
}

export function CommentThread({
  thread,
  detached = false,
  resolving = false,
  onReply,
  onResolve,
  onRetry,
}: {
  /** root comment first, then its replies oldest → newest */
  thread: PinnedThread
  resolving?: boolean
  detached?: boolean
  onReply: PostReply
  onResolve: () => void
  onRetry: (commentId: string) => void
}) {
  const t = useT()
  const [root] = thread
  /* a view link reads the thread; replying and resolving need comment
     access, and re-running an agent needs edit (the server holds both) */
  const canComment = useStore(canCommentOpenCanvas) && !root.resolvedAt
  const canEdit = useStore(canEditOpenCanvas) && !root.resolvedAt
  const userId = authClient.useSession().data?.user.id
  const [editing, setEditing] = useState<ElementComment | null>(null)
  const targetId = useStore((s) => (s.openCommentThreadId === root.id ? s.commentTargetId : null))
  const { listRef, target, showLatest } = useThreadScroll(root.id, targetId, thread, !!editing)
  const latest = showLatest && thread.length > 1 && (
    <Button
      size="inline"
      variant="bare"
      className="shrink-0 gap-1 self-start text-brand phone:size-10"
      aria-label={t('stage.latestReply')}
      title={t('stage.latestReply')}
      onClick={() => {
        const list = listRef.current!
        list.scrollTop = list.scrollHeight
      }}
    >
      <ArrowDownIcon className="size-3 phone:size-4" />
      <span className="phone:sr-only">{t('stage.latestReply')}</span>
    </Button>
  )
  return (
    <div
      data-comment-popover
      tabIndex={-1}
      className="absolute top-[calc(100%_+_8px)] left-1/2 flex w-[min(280px,calc(100vw-16px))] -translate-x-1/2 cursor-default flex-col rounded-panel bg-surface p-3 text-left shadow-pop motion-safe:animate-[chip-in_0.18s_ease]"
      onClick={(e) => e.stopPropagation()}
      /* inside the thread the browser's own menu (copy, paste) stays */
      onContextMenu={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {detached && <p className="mb-2 text-label text-ink-soft">{t('stage.commentDetached')}</p>}
      <div ref={listRef} className="-mx-1 min-h-0 max-h-[280px] overflow-y-auto overscroll-contain px-1">
        {thread.map((c, i) => {
          const status = agentStatus(c, t)
          return (
            <div
              key={c.id}
              ref={c.id === targetId ? target : undefined}
              className={cn(
                i > 0 && 'mt-2 border-t border-line-soft pt-2',
                c.id === targetId && 'rounded-row bg-brand/5 px-1.5 py-1.5',
              )}
            >
              <div className="flex items-center justify-between gap-2 text-label">
                <b className="min-w-0 truncate font-medium" style={{ color: commentAuthorColor(c.from) }}>
                  {commentAuthor(c)}
                </b>
                <span className="flex min-w-0 items-center gap-1">
                  {!status && (
                    <time
                      dateTime={new Date(c.at).toISOString()}
                      className="whitespace-nowrap text-caption text-ink-faint"
                    >
                      {timeAgo(c.at)}
                    </time>
                  )}
                  {status && (
                    <span className="inline-flex min-w-0 items-center gap-1 truncate text-caption font-semibold text-brand">
                      {status}
                    </span>
                  )}
                  {!editing && canComment && canEditComment(c, userId) && (
                    <IconButton
                      size="sm"
                      className="-my-1 size-[22px] text-ink-faint hover:text-ink phone:-my-2 phone:size-9"
                      aria-label={t('stage.editComment')}
                      title={t('stage.editComment')}
                      onClick={() => setEditing(c)}
                    >
                      <EditIcon size={13} />
                    </IconButton>
                  )}
                </span>
              </div>
              {canComment && editing?.id === c.id ? (
                <CommentEditor original={editing} onClose={() => setEditing(null)} />
              ) : (
                <div className="mt-1 whitespace-pre-wrap break-words text-body text-ink">
                  <MentionText text={c.text} />
                  {c.editedAt && (
                    <span className="text-caption text-ink-faint"> ({t('stage.commentEdited').toLowerCase()})</span>
                  )}
                </div>
              )}
              {c.failedAt ? (
                <div className="mt-1 flex items-center gap-2 text-caption text-accent-ink">
                  <span>{c.failureReason ?? t('stage.agentDidNotFinish')}</span>
                  {canEdit && (
                    <Button
                      variant="danger-solid"
                      size="pill"
                      className="shrink-0 px-[9px] py-[3px]"
                      onClick={() => onRetry(c.id)}
                    >
                      <SyncIcon size={12} />
                      {t('stage.retry')}
                    </Button>
                  )}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
      {!canComment && (
        <div className="mt-2 flex items-center justify-between gap-2 border-t border-line-soft pt-2">
          {root.resolvedAt && (
            <span role="status" className="flex min-w-0 items-center gap-1.5 text-label text-ink-soft">
              <CheckIcon size={14} className="shrink-0" />
              <span className="truncate">
                {root.resolvedBy
                  ? t('stage.resolvedBy', { name: agentDisplayName(root.resolvedBy) })
                  : t('stage.filterResolved')}
              </span>
            </span>
          )}
          {latest}
          <ThreadLink root={root} />
        </div>
      )}
      {canComment && !editing && (
        <ThreadReply
          latest={latest}
          root={root}
          placeholder={canEdit ? t('stage.replyAskAgent') : t('stage.replyEllipsis')}
          onReply={onReply}
          resolving={resolving}
          onResolve={onResolve}
        />
      )}
    </div>
  )
}

/** A search opens at the matching message. Keep following new replies only
 *  while reading the end. Fitting the card above or below a moving pin can
 *  resize the list between setting scrollTop and receiving its scroll event. */
function useThreadScroll(rootId: string, targetId: string | null, thread: PinnedThread, editing: boolean) {
  const listRef = useRef<HTMLDivElement>(null)
  const target = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const [showLatest, setShowLatest] = useState(false)
  const follow = useEffectEvent((list: HTMLDivElement) => {
    if (!editing && atEnd.current) list.scrollTop = list.scrollHeight
  })

  useLayoutEffect(() => {
    const list = listRef.current!
    const match = target.current
    atEnd.current = !match
    if (match) list.scrollTop = match.offsetTop - list.offsetTop - 12
    let height = list.clientHeight
    function sync() {
      if (height !== list.clientHeight) return // resize will settle this
      atEnd.current = list.scrollHeight - height - list.scrollTop <= 2
      setShowLatest(!atEnd.current)
      const top = list.scrollTop > 1 ? 'transparent, black 12px' : 'black'
      const bottom = atEnd.current ? 'black' : 'black calc(100% - 12px), transparent'
      list.style.maskImage = `linear-gradient(${top}, ${bottom})`
    }
    const resize = new ResizeObserver(() => {
      height = list.clientHeight
      follow(list)
      sync()
    })
    resize.observe(list)
    list.addEventListener('scroll', sync)
    return () => {
      resize.disconnect()
      list.removeEventListener('scroll', sync)
    }
  }, [rootId, targetId])
  useLayoutEffect(() => {
    follow(listRef.current!)
  }, [thread, editing, rootId, targetId])
  return { listRef, target, showLatest }
}

function ThreadLink({ root }: { root: ElementComment }) {
  const t = useT()
  return (
    <IconButton
      size="sm"
      className="text-ink-soft hover:text-ink phone:size-10"
      aria-label={t('stage.copyCommentLink')}
      title={t('stage.copyCommentLink')}
      onClick={() => void copyCommentLink(root)}
    >
      <LinkIcon size={13} />
    </IconButton>
  )
}

/** Keep the version the author started with even if another tab edits the message. */
function CommentEditor({ original, onClose }: { original: ElementComment; onClose: () => void }) {
  const t = useT()
  const [text, setText] = useState(original.text)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const changed = !!text.trim() && text.trim() !== original.text

  async function save() {
    if (!changed || saving) return
    setSaving(true)
    try {
      await api.editComment(original, text.trim())
      onClose()
    } catch (err) {
      const reason = err instanceof ApiError && err.body.error
      setError(
        reason === 'mentions_changed'
          ? t('stage.keepMentions')
          : reason === 'conflict'
            ? t('stage.commentChanged')
            : t('stage.editCommentFailed'),
      )
      setSaving(false)
    }
  }

  return (
    <div
      className="mt-1 space-y-1.5"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          e.stopPropagation()
          if (!saving) onClose()
        }
      }}
    >
      <Textarea
        autoFocus
        aria-label={t('stage.editComment')}
        className="px-2 py-1.5 desktop:text-body"
        rows={3}
        value={text}
        readOnly={saving}
        onChange={(e) => {
          setText(e.target.value)
          setError('')
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void save()
          }
        }}
      />
      {error && (
        <div role="alert" className="text-caption text-accent-ink">
          {error}
        </div>
      )}
      <div className="flex justify-end gap-1.5">
        <Button size="pill" variant="ghost" disabled={saving} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button size="pill" variant="primary" disabled={!changed || saving} onClick={() => void save()}>
          {t('common.save')}
        </Button>
      </div>
    </div>
  )
}

/** The reply field and Resolve / Reply actions under an open thread. */
function ThreadReply({
  latest,
  resolving,
  root,
  placeholder,
  onReply,
  onResolve,
}: {
  latest: ReactNode
  resolving: boolean
  root: ElementComment
  placeholder: string
  onReply: PostReply
  onResolve: () => void
}) {
  const t = useT()
  const { reply, onChange, onSend, persistedPicks, failed, sending } = useCommentReply(root, onReply)
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const mentions = useMentionPicker({ value: reply, onChange, fieldRef, persistedPicks })
  const mentioned = useAgentMention(reply, mentions.picked(reply))
  const canvasId = useStore((s) => s.canvas?.id)
  const skillMenu = useSkillMenu({
    from: canvasId ? { canvasId } : undefined,
    text: reply,
    setText: onChange,
    inputRef: fieldRef,
  })
  return (
    <>
      <div className="relative mt-2 flex gap-1 border-t border-line-soft pt-2">
        {skillMenu.menu}
        <Textarea
          ref={fieldRef}
          variant="bare"
          className="block min-h-[38px] desktop:text-body"
          aria-label={t('stage.replyTo', { name: commentAuthor(root) })}
          readOnly={resolving}
          value={reply}
          placeholder={placeholder}
          {...skillMenu.inputProps}
          {...mentions.fieldProps}
          onChange={(e) => {
            skillMenu.inputProps.onChange(e)
            mentions.onCaret(e)
          }}
          onSelect={(e) => {
            skillMenu.inputProps.onSelect(e)
            mentions.onCaret(e)
          }}
          onKeyDown={(e) => {
            if (skillMenu.onKeyDown(e) || mentions.onKeyDown(e)) return
            if (!resolving && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing)
              void onSend(mentions.picked(reply))
          }}
        />
        {latest}
        {mentions.list}
      </div>
      {failed && (
        <div role="alert" className="mt-1 text-caption text-accent-ink">
          {t('stage.replyFailed')}
        </div>
      )}
      <div className="mt-1.5 flex items-center gap-1.5">
        <Button
          variant="ghost"
          size="pill"
          disabled={sending || resolving || !!reply.trim()}
          aria-busy={resolving}
          className="h-7 px-2.5 text-ink-soft hover:border-ink-soft hover:bg-transparent hover:text-ink phone:h-10"
          onClick={onResolve}
        >
          <CheckIcon size={12} />
          {t('stage.resolve')}
        </Button>
        <ThreadLink root={root} />
        {mentioned && (
          <span
            className="ml-auto inline-flex min-w-0 items-center gap-1 truncate text-caption font-semibold text-brand"
            title={t('stage.willPickUp', { name: roleDisplayName(mentioned) })}
          >
            <RoleMark role={mentioned} size={13} />
            <span className="truncate">{roleDisplayName(mentioned)}</span>
          </span>
        )}
        <Button
          variant="solid"
          size="pill"
          className={cn('h-7 px-3 py-[4px] text-label/4 phone:h-10', !mentioned && 'ml-auto')}
          disabled={!reply.trim() || sending || resolving}
          onClick={() => void onSend(mentions.picked(reply))}
        >
          {sending ? t('stage.posting') : t('stage.reply')}
        </Button>
      </div>
    </>
  )
}
