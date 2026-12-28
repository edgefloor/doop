import { copyCanvasPrompt } from '../lib/canvasPrompt'
import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../lib/store'
import { foldLayersForFirstEdit, startFirstEdit } from '../lib/firstDesign'
import { useCamera } from '../lib/camera'
import { runViewCommand } from '../lib/viewMenu'
import { framePageId } from '../../shared/pages'
import { isJobWorker, roleByAgentName } from '../../shared/agents'
import { useRoster } from '../hooks/use-roster'
import { useCanvasLayout } from '../hooks/use-mobile'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from './ui/sheet'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { IconButton } from './ui/icon-button'
import { CheckIcon, ChevronDownIcon, CircleIcon, CompassIcon, XIcon } from './ui/icons'
import { ConnectModal } from './ConnectModal'
import { useT } from '../lib/i18n'

const obHint = 'text-body text-ink-soft'
/* the copy-this-command affordance inside a step */
const obCopy =
  'self-start rounded-row border-line bg-paper-deep px-[9px] py-1 font-mono text-caption font-normal text-ink shadow-none hover:translate-x-0 hover:translate-y-0 hover:border-ink-soft hover:bg-paper-deep hover:shadow-none'

/**
 * Getting-started checklist, whose whole point is getting an agent of their
 * own onto the canvas over MCP. No "next" buttons: each step checks itself
 * off from live canvas state (a real agent joining presence, its first task
 * appearing). Progress persists in localStorage so completed steps stay
 * checked across canvases and sessions.
 */

const LS_KEY = 'tondo:onboarding'

interface Progress {
  dismissed?: boolean
  connected?: boolean
  tasked?: boolean
}

function load(): Progress {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

function save(p: Progress) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(p))
  } catch {
    // When storage is unavailable, progress still holds for this visit.
  }
}

/** Line the card up under the tools when it fits. The stack changes height
 *  with Layers, the card with progress and language. Docked tools fill the column. */
function alignChecklist(card: HTMLElement | null) {
  const rail = document.querySelector('[data-canvas-tool-rail]')
  if (!card?.parentElement || !rail) return
  const place = () => {
    const gap = card.getBoundingClientRect().top - rail.getBoundingClientRect().bottom
    card.style.left = gap >= 10 ? 'var(--checklist-left)' : 'var(--chrome-left)'
  }
  const observer = new ResizeObserver(place)
  observer.observe(card)
  observer.observe(card.parentElement)
  observer.observe(rail)
  place()
  return () => observer.disconnect()
}

/** The demo streams into an initially empty room, after the stage has fitted
 *  the page. Fit that first frame once, only if the opening view is untouched.
 *  Existing artwork and saved views on return are the stage's responsibility. */
function useWelcomeFrame(canvasId: string) {
  const joined = useStore((s) => s.canvas?.id === canvasId)
  useEffect(() => {
    const { canvas, activePageId } = useStore.getState()
    if (!joined || !canvas || canvas.frames.length || !activePageId) return
    const openingView = useCamera.getState().viewport
    const stop = useStore.subscribe((state) => {
      const room = state.canvas
      if (room?.id !== canvasId || state.activePageId !== activePageId) return stop()
      if (!room.frames.length) return
      stop()
      const [first] = room.frames
      if (
        room.frames.length === 1 &&
        first?.demo &&
        framePageId(room, first) === activePageId &&
        !state.following &&
        !state.followedAgent &&
        useCamera.getState().viewport === openingView
      ) {
        startFirstEdit(canvasId, first.id)
        if (foldLayersForFirstEdit(canvasId)) state.resetLayersOpen(true)
        state.setAgentsOpen(false)
        runViewCommand('zoom-fit')
      }
    })
    return stop
  }, [canvasId, joined])
}

export function Onboarding({ canvasId, compact = false }: { canvasId: string; compact?: boolean }) {
  useWelcomeFrame(canvasId)
  const [open, setOpen] = useState(false)
  const t = useT()
  const isPhone = useCanvasLayout() === 'phone'
  const tasks = useStore((s) => s.tasks)
  const presences = useStore((s) => s.presences)
  const [progress, setProgress] = useState<Progress>(load)
  const [copied, setCopied] = useState(false)
  const [showConnect, setShowConnect] = useState(false)

  const roster = useRoster()
  /* live detection — flips only ever go false -> true */
  const live = useMemo(() => {
    /* "connected" means an OUTSIDE agent over MCP — the resident team
       (Orbit and the specialists) doesn't count towards the setup steps */
    /* …and neither does a background import, which only looks like one */
    const outside = (name: string) => name !== '' && !roleByAgentName(name, roster) && !isJobWorker(name)
    const agentHere = Object.values(presences).some((p) => p.kind === 'agent' && outside(p.name))
    const agentWorked = tasks.some((t) => outside(t.agentName))
    return { connected: agentHere || agentWorked, tasked: agentWorked }
  }, [tasks, presences, roster])

  /* a step, once seen live, stays done: fold the live signals into the
     stored progress as they light up */
  const next: Progress = {
    ...progress,
    connected: progress.connected || live.connected,
    tasked: progress.tasked || live.tasked,
  }
  if (next.connected !== progress.connected || next.tasked !== progress.tasked) {
    setProgress(next)
  }

  useEffect(() => save(progress), [progress])

  if (progress.dismissed) return null
  const allDone = progress.connected && progress.tasked

  function dismiss() {
    setProgress({ ...progress, dismissed: true })
  }

  function copyPrompt() {
    void copyCanvasPrompt(canvasId, [], () => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }

  const checklist = (
    <>
      <Step done={!!progress.connected} label={t('canvas.stepConnect')}>
        {!progress.connected && (
          <>
            <p className={obHint}>{t('canvas.stepConnectHint')}</p>
            <Button variant="primary" size="sm" className="mt-0.75 self-start" onClick={() => setShowConnect(true)}>
              {t('canvas.connectAi')}
            </Button>
          </>
        )}
      </Step>

      <Step done={!!progress.tasked} label={t('canvas.stepTask')}>
        {progress.connected && !progress.tasked && (
          <>
            <Button size="sm" className={obCopy} onClick={copyPrompt}>
              {copied ? (
                <>
                  <CheckIcon size={12} />
                  {t('canvas.copiedLower')}
                </>
              ) : (
                t('canvas.copyStarterPrompt')
              )}
            </Button>
            <p className={obHint}>{t('canvas.stepTaskHint')}</p>
          </>
        )}
      </Step>

      {allDone && (
        <div className="flex flex-col gap-2.5 border-t border-line-soft pt-2.5">
          <p className="text-body text-ink-soft">{t('canvas.loopDone')}</p>
          <Button className="self-start" onClick={dismiss}>
            {t('canvas.gotIt')}
          </Button>
        </div>
      )}
    </>
  )

  const connect = showConnect && <ConnectModal canvasId={canvasId} onClose={() => setShowConnect(false)} />

  const done = [progress.connected, progress.tasked].filter(Boolean).length
  const progressRing = (
    <span className="relative grid size-8 shrink-0 place-items-center text-caption tabular-nums">
      <svg className="absolute inset-0 size-8! -rotate-90" viewBox="0 0 32 32" aria-hidden>
        <circle cx="16" cy="16" r="14" fill="none" stroke="currentColor" strokeWidth="2" className="text-line" />
        <circle
          cx="16"
          cy="16"
          r="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          pathLength="2"
          strokeDasharray={`${done} 2`}
        />
      </svg>
      {done}/2
    </span>
  )
  const triggerIcon = done ? (
    progressRing
  ) : (
    <span className="grid size-8 shrink-0 place-items-center text-ink-soft">
      <CompassIcon size="rail" />
    </span>
  )
  if (isPhone) {
    return (
      <>
        {connect}
        <Sheet>
          <SheetTrigger asChild>
            <Button
              variant="ghost"
              aria-label={done ? `${t('canvas.gettingStarted')} · ${done}/2` : t('canvas.gettingStarted')}
              title={t('canvas.gettingStarted')}
              className={cn(
                'h-10 min-w-10 shrink gap-2 rounded-full bg-surface px-1 text-label shadow-float',
                !compact && 'min-[500px]:pr-3',
              )}
            >
              {triggerIcon}
              {!compact && <span className="truncate max-[500px]:hidden">{t('canvas.gettingStarted')}</span>}
            </Button>
          </SheetTrigger>
          <SheetContent
            side="bottom"
            className="max-h-[min(78svh,620px)] gap-0 overflow-y-auto rounded-t-panel border-line bg-surface p-0 shadow-pop"
          >
            <div className="border-b border-line-soft px-5 py-4 pr-14">
              <SheetTitle className="text-heading font-semibold">{t('canvas.gettingStarted')}</SheetTitle>
              <SheetDescription className="mt-1 text-copy text-ink-soft">
                {t('canvas.gettingStartedDescription')}
              </SheetDescription>
            </div>
            <div className="flex flex-col gap-4 px-5 py-5">{checklist}</div>
            <Button
              variant="link"
              size="sm"
              className="mx-5 mb-5 self-start px-0 text-caption text-ink-faint"
              onClick={dismiss}
            >
              {t('canvas.dismissChecklist')}
            </Button>
          </SheetContent>
        </Sheet>
      </>
    )
  }

  return (
    <aside
      aria-label={t('canvas.gettingStarted')}
      ref={alignChecklist}
      className={cn(
        'pointer-events-auto absolute left-[var(--chrome-left,14px)] z-40 flex flex-col gap-3 overflow-y-auto overscroll-contain rounded-panel bg-surface',
        compact && open ? 'bottom-16 max-h-[calc(100%-72px)]' : 'bottom-3.5 max-h-[calc(100%-24px)]',
        open
          ? 'w-[min(340px,calc(100%-var(--chrome-left,14px)-14px))] px-5 pt-3 pb-5 shadow-pop'
          : compact
            ? 'p-1 shadow-float'
            : 'p-1 pr-3 shadow-float',
      )}
    >
      <header className="flex items-center justify-between gap-2">
        <Button
          variant="bare"
          size="inline"
          aria-expanded={open}
          title={t('canvas.gettingStarted')}
          onClick={() => setOpen(!open)}
          className={cn('gap-2 text-ink hover:bg-transparent', open && '-ml-1')}
        >
          {open ? progressRing : triggerIcon}
          <span className={cn(open && 'text-lead font-semibold', compact && !open && 'sr-only')}>
            {t('canvas.gettingStarted')}
          </span>
          <ChevronDownIcon
            className={cn('size-3.5 text-ink-faint', !open && 'rotate-180', compact && !open && 'hidden')}
          />
        </Button>
        {open && (
          <IconButton size="sm" className="-mr-1" aria-label={t('canvas.dismiss')} onClick={dismiss}>
            <XIcon size="rail" />
          </IconButton>
        )}
      </header>

      {open && checklist}
      {connect}
    </aside>
  )
}

function Step({ done, label, children }: { done: boolean; label: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      {/* one copy line tall, so the mark centres on the label's first line */}
      <span
        className={cn(
          'flex h-[1lh] w-3.5 flex-none items-center text-copy',
          done ? 'text-success-ink' : 'text-ink-faint',
        )}
      >
        {done ? <CheckIcon size={14} /> : <CircleIcon size={12} />}
      </span>
      {/* the label's line box already leaves room under its text, so it sits
          tighter to its details than they sit to each other */}
      <div className="flex flex-col gap-0.5">
        <span className={cn('text-copy font-medium', done ? 'text-ink-faint line-through decoration-1' : 'text-ink')}>
          {label}
        </span>
        {children && <div className="flex flex-col gap-[5px]">{children}</div>}
      </div>
    </div>
  )
}
