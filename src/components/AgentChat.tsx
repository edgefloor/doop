import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AgentTask } from '../../shared/types'
import { taskAgentKey } from '../../shared/agentIdentity'
import { scopeTargets } from '../../shared/cardScope'
import { agentDisplayName } from '../lib/roleDisplayName'
import { canEditSelection, useStore, type State } from '../lib/store'
import { authClient } from '../lib/auth'
import { timeAgo } from '../lib/time'
import { taskFrameId } from '../lib/locate'
import { agentActivity, agentPresence, isWorkingTask } from '../lib/agentActivity'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'
import { focusComposerOnClick } from '../hooks/use-mobile'
import { retryReply, startReply, useReplyDisabled } from './chatReply'
import { Button } from './ui/button'
import { Pressable } from './ui/pressable'
import { Disclosure } from './ui/collapsible'
import { AlertIcon, ArrowRightIcon, ClockIcon, FrameIcon, MessageSquareIcon } from './ui/icons'
import { OrbitChanges } from './OrbitChanges'
import { AgentIcon } from './AgentIcon'
import { DotMatrix } from './ui/dot-matrix'
import { Tooltip } from './ui/tooltip'
import { Markdown } from './Markdown'
import { CardAction, visitTaskFrame } from './TaskActions'
import { chatFailureId, chatTurns, elapsedTime, type ChatTurn } from '../lib/agentChat'

/** How close to the bottom still counts as reading the latest answer. */
const STICK_PX = 48

function nearEnd(el: HTMLElement) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
}

// One index for the history. Reuse it on cursor updates and compare only
// names and ids when a streamed edit replaces the frames.
function frameNameSelector() {
  let previous: NonNullable<State['canvas']>['frames'] | undefined
  let names = new Map<string, string>()
  return (s: State) => {
    const frames = s.canvas?.frames
    if (frames !== previous) {
      previous = frames
      names = new Map(frames?.map((frame) => [frame.id, frame.name]))
    }
    return names
  }
}

export function AgentChat({ className }: { className?: string }) {
  const tasks = useStore((s) => s.tasks)
  const feedback = useStore((s) => s.feedback)
  const { data: session } = authClient.useSession()
  const userId = session?.user.id
  const canEdit = useStore(canEditSelection)
  const disabled = useReplyDisabled(userId)
  const turns = useMemo(() => chatTurns(tasks, feedback, userId), [tasks, feedback, userId])
  const names = useMemo(() => frameNameSelector(), [])
  const frameNames = useStore(useShallow(names))
  const scroller = useRef<HTMLElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  const viewport = useRef({ width: 0, height: 0 })
  const resizingDisclosure = useRef(false)
  const t = useT()

  // Position a new answer before the failure notifier checks visibility.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stuck.current) el.scrollTop = el.scrollHeight
  }, [turns])

  // A new status above chat, a changed composer height, and new frame links
  // all move the end of the conversation, even without a new message.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !content.current) return
    const follow = () => {
      viewport.current = { width: el.clientWidth, height: el.clientHeight }
      // Opening a long saved reply or list should reveal its beginning.
      if (resizingDisclosure.current) {
        resizingDisclosure.current = false
        stuck.current = nearEnd(el)
      } else if (stuck.current) el.scrollTop = el.scrollHeight
    }
    const observer = new ResizeObserver(follow)
    observer.observe(el)
    observer.observe(content.current)
    return () => observer.disconnect()
  }, [])

  return (
    <section
      ref={scroller}
      aria-label={t('panels.chatLabel')}
      onClickCapture={(e) => {
        resizingDisclosure.current =
          e.target instanceof Element && !!e.target.closest('[data-slot="collapsible-trigger"]')
      }}
      onScroll={(e) => {
        // Layout can fire a scroll before ResizeObserver restores the end.
        const el = e.currentTarget
        if (el.clientWidth === viewport.current.width && el.clientHeight === viewport.current.height)
          stuck.current = nearEnd(el)
      }}
      className={cn('min-h-0 overflow-y-auto overscroll-contain px-3 py-3', className)}
    >
      <div ref={content} className="flex flex-col gap-5">
        {turns.map((turn) => (
          <ChatExchange
            key={turn.id}
            turn={turn}
            frameNames={frameNames}
            userId={canEdit ? userId : undefined}
            disabled={disabled}
          />
        ))}
      </div>
    </section>
  )
}

interface ExchangeProps {
  turn: ChatTurn
  userId?: string
  disabled: boolean
}

type FrameNames = ReadonlyMap<string, string>

function Elapsed({ start }: { start: number }) {
  const [time, setTime] = useState(() => elapsedTime(start))
  useEffect(() => {
    const timer = window.setInterval(() => setTime(elapsedTime(start)), 1000)
    return () => window.clearInterval(timer)
  }, [start])
  return time
}

function WorkingStatus({ turn }: { turn: ChatTurn }) {
  const t = useT()
  const status = useStore((s) => agentPresence(s, turn.agentKey)?.status)
  const latest = turn.activity?.at(-1)
  return (
    <span className="min-w-0 wrap-anywhere">
      {status || (latest?.kind === 'status' && !latest.previous && latest.text) || t('panels.chatWorking')}
    </span>
  )
}

function RunActivity({ turn, frameNames }: { turn: ChatTurn; frameNames: FrameNames }) {
  const t = useT()
  const current = turn.state === 'working'
  // A set_status announcement describes the goal across many short tools.
  // Keep it beside the live operation even after the history window rotates.
  const goal = useStore((s) =>
    current && turn.activity?.length
      ? agentActivity(s).working.find((task) => task.runStartedAt && taskAgentKey(task) === turn.agentKey)?.status
      : undefined,
  )
  if (!turn.activity?.length) return null
  const purpose = goal && goal !== turn.activity.at(-1)?.text ? goal : undefined
  const latest = current
    ? turn.activity
        .slice()
        .reverse()
        .find((e) => e.kind === 'commentary' && !e.previous)
    : undefined
  const history = turn.activity.filter(
    (e) =>
      e !== latest &&
      !(purpose && !e.previous && e.kind === 'status' && e.text === purpose) &&
      !(current && !e.previous && e === turn.activity?.at(-1) && e.kind === 'status'),
  )
  // Keep the most recent operations after the agent's latest explanation
  // visible even when a fast script has already moved on to the next step.
  const recent = current
    ? history.filter((e) => !e.previous && e.kind === 'status' && e.seq > (latest?.seq ?? 0)).slice(-3)
    : []
  const earlier = history.filter((e) => !recent.includes(e))
  function entry(e: NonNullable<ChatTurn['activity']>[number]) {
    const id = e.frameId
    if (!id || !frameNames.has(id)) return e.text
    return (
      <Pressable
        className="flex max-w-full items-center gap-1.5 rounded-row text-left hover:text-ink phone:min-h-9"
        title={t('panels.activityGoTo', { name: frameNames.get(id) || t('canvas.untitled') })}
        onClick={() => visitTaskFrame(id)}
      >
        <span className="truncate">{e.text}</span>
        <ArrowRightIcon size="rail" className="shrink-0" />
      </Pressable>
    )
  }
  return (
    <>
      {!!earlier.length && (
        <Disclosure label={t('panels.chatActivity')} triggerClassName="text-label phone:min-h-9">
          <ol className="flex flex-col gap-1 border-l border-line pl-2 text-caption">
            {earlier.map((e) => (
              <li
                key={e.seq}
                className={cn('whitespace-pre-wrap wrap-anywhere', e.kind === 'commentary' && 'text-ink')}
              >
                {entry(e)}
              </li>
            ))}
          </ol>
        </Disclosure>
      )}
      {latest && <p className="whitespace-pre-wrap wrap-anywhere text-ink">{latest.text}</p>}
      {purpose && <p className="text-label font-medium wrap-anywhere text-ink">{purpose}</p>}
      {!!recent.length && (
        <ol
          aria-label={t('panels.chatActivity')}
          className="space-y-1 border-l border-line pl-2 text-caption text-ink-soft"
        >
          {recent.map((e) => (
            <li key={e.seq} className="truncate" title={e.text}>
              {entry(e)}
            </li>
          ))}
        </ol>
      )}
    </>
  )
}

function ChatExchange({ turn, userId, disabled, frameNames }: ExchangeProps & { frameNames: FrameNames }) {
  const promptId = useId()
  const reviews = turn.state === 'done' || turn.state === 'failed' ? turn.reviews : undefined
  const timestamp = turn.state === 'delivered' ? turn.claimedAt : turn.finishedAt
  const time = timestamp ? (
    timeAgo(timestamp)
  ) : turn.state === 'working' && turn.claimedAt ? (
    <Elapsed start={turn.claimedAt} />
  ) : null
  const t = useT()
  return (
    <article aria-labelledby={promptId} className="flex min-w-0 flex-col gap-2.5 text-body">
      <div className="flex max-w-[85%] flex-col items-end gap-1 self-end">
        {!turn.card && (
          <span className="max-w-full truncate text-caption text-ink-soft" title={turn.taskText}>
            {t('panels.chatReplyTo', { prompt: turn.taskText })}
          </span>
        )}
        {!turn.mine && <span className="max-w-full truncate text-caption text-ink-faint">{turn.from}</span>}
        <p
          id={promptId}
          className="max-w-full rounded-card bg-sub px-2.5 py-1.5 wrap-anywhere whitespace-pre-line text-ink"
        >
          {turn.text}
        </p>
      </div>
      <div className="flex min-w-0 flex-col gap-1.5 text-ink-soft">
        {turn.agentName && (
          <div className="flex items-center gap-2">
            <Tooltip label={turn.ranOn && t('panels.chatRanOn', { model: turn.ranOn })} side="bottom" align="start">
              <span
                tabIndex={turn.ranOn ? 0 : undefined}
                className={cn(
                  'flex min-w-0 items-center gap-1.5 font-medium text-ink',
                  turn.ranOn && 'underline decoration-line decoration-dotted underline-offset-[3px]',
                )}
              >
                <AgentIcon name={turn.agentName} size={14} />
                <span className="truncate">{agentDisplayName(turn.agentName)}</span>
              </span>
            </Tooltip>
            {time && <span className="ml-auto shrink-0 text-caption text-ink-faint tabular-nums">{time}</span>}
          </div>
        )}
        {turn.guidance?.map((g) => (
          <p
            key={g.id}
            className="max-w-[85%] self-end whitespace-pre-wrap wrap-anywhere rounded-card bg-sub px-2.5 py-1.5 text-ink"
          >
            {g.text}
          </p>
        ))}
        <RunActivity turn={turn} frameNames={frameNames} />
        <AgentAnswer turn={turn} promptId={promptId} disabled={disabled} userId={userId} />
        {reviews?.map((review) => (
          <OrbitChanges key={review.id} review={review} frameNames={frameNames} />
        ))}
        {turn.card && <RelatedFrames card={turn.card} frameNames={frameNames} reviews={reviews} />}
        {userId && (turn.canReply || turn.orbitAttempt) && (
          <Button
            variant="bare"
            size="sm"
            className="-ml-1.5 self-start gap-1 px-1.5 phone:min-h-9"
            aria-describedby={promptId}
            disabled={disabled}
            onClick={(event) => startReply(turn, userId, focusComposerOnClick(event))}
          >
            <MessageSquareIcon className="size-3.5" />
            {turn.orbitAttempt ? t('panels.chatSteer') : t('panels.chatReply')}
          </Button>
        )}
      </div>
    </article>
  )
}

function AgentAnswer({ turn, promptId, disabled, userId }: ExchangeProps & { promptId: string }) {
  const t = useT()
  if (turn.state === 'delivered') return <p>{t('panels.chatDelivered')}</p>
  if (turn.state === 'done') return turn.reply ? <Markdown source={turn.reply} /> : <p>{t('panels.chatDone')}</p>

  const failed = turn.state === 'failed'
  return (
    <>
      <div className={cn('flex gap-2', failed ? 'items-start' : 'items-center')}>
        <div
          id={failed && turn.card ? chatFailureId(turn.card.id) : undefined}
          role="status"
          className={cn('flex min-w-0 gap-2', failed ? 'items-start' : 'items-center')}
        >
          {failed ? (
            <>
              <AlertIcon size="rail" className="mt-0.5 shrink-0 text-accent-ink" />
              <span className="wrap-anywhere">{turn.failureReason || t('panels.activityTaskUnfinished')}</span>
            </>
          ) : turn.state === 'working' ? (
            <>
              <DotMatrix />
              <WorkingStatus turn={turn} />
            </>
          ) : (
            <>
              <ClockIcon size="rail" className="shrink-0" />
              {t('panels.chatQueued')}
            </>
          )}
        </div>
        {turn.card && <CardAction task={turn.card} promptId={promptId} />}
        {userId && turn.canRetry && (
          <Button
            size="sm"
            className="ml-auto phone:min-h-9"
            aria-describedby={promptId}
            disabled={disabled}
            onClick={() => void retryReply(turn, userId)}
          >
            {t('panels.activityRetry')}
          </Button>
        )}
      </div>
      {turn.savedReply && (
        <Disclosure label={t('panels.chatSavedReply')} triggerClassName="text-label phone:min-h-9">
          <p className="mb-1 text-caption">{t('panels.chatEarlierAttempt')}</p>
          <Markdown source={turn.savedReply} />
        </Disclosure>
      )}
    </>
  )
}

/** Frame history spans retries and pipeline stages. Give destinations, never
 * a claim that the latest attempt made or verified a particular change. */
function RelatedFrames({
  card,
  frameNames,
  reviews,
}: {
  card: AgentTask
  frameNames: FrameNames
  reviews?: ChatTurn['reviews']
}) {
  const [expanded, setExpanded] = useState(false)
  const t = useT()
  const ids = useMemo(() => {
    const touched = [...(card.frameIds ?? [])].reverse()
    const targets = card.scope ? scopeTargets(card.scope).map((target) => target.frameId) : []
    const listed = new Set(reviews?.flatMap((review) => review.frames.map((f) => f.frameId)))
    return [...new Set([...touched, ...targets])].filter((id) => !listed.has(id))
  }, [card, reviews])
  const live = useStore((s) => isWorkingTask(card) && taskFrameId(card, s))
  const frames = ids.filter((id) => frameNames.has(id))
  if (live && !frames.includes(live)) frames.unshift(live)
  if (!frames.length) return null

  function link(id: string) {
    const name = frameNames.get(id) || t('canvas.untitled')
    const label = t('panels.activityGoTo', { name })
    return (
      <Pressable
        key={id}
        title={label}
        aria-label={label}
        onClick={() => visitTaskFrame(id)}
        className="group flex min-w-0 items-center gap-2 rounded-row px-2 py-1.5 text-label text-ink hover:bg-paper-deep phone:min-h-10"
      >
        <FrameIcon size="rail" className="shrink-0 text-ink-soft" />
        <span className="truncate">{name}</span>
        <ArrowRightIcon size="rail" className="ml-auto shrink-0 text-ink-faint group-hover:text-ink" />
      </Pressable>
    )
  }
  return (
    <div role="group" aria-label={t('panels.chatRelatedFrames')} className="mt-1 rounded-control bg-sub p-0.5">
      <h4 className="px-2 pt-1.5 text-label font-medium">{t('panels.chatRelatedFrames')}</h4>
      {frames.slice(0, 2).map(link)}
      {frames.length > 2 && (
        <Disclosure
          open={expanded}
          onOpenChange={setExpanded}
          label={t(expanded ? 'panels.activityShowLess' : 'panels.activityShowAll')}
          triggerClassName="px-2 py-1 text-caption phone:min-h-9"
          contentClassName="mt-0"
        >
          {expanded && frames.slice(2).map(link)}
        </Disclosure>
      )}
    </div>
  )
}
