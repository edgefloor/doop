import { agentDisplayName } from '../lib/roleDisplayName'
import { useId, useLayoutEffect, useMemo, useRef } from 'react'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { authClient } from '../lib/auth'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'
import { focusComposerOnClick } from '../hooks/use-mobile'
import { retryReply, startReply, useReplyDisabled } from './chatReply'
import { Button } from './ui/button'
import { MessageSquareIcon } from './ui/icons'
import { AgentIcon } from './AgentIcon'
import { DotMatrix } from './ui/dot-matrix'
import { Tooltip } from './ui/tooltip'
import { Markdown } from './Markdown'
import { chatTurns, chatTurnsKey, type ChatTurn } from '../lib/agentChat'

/** How close to the bottom still counts as reading the latest answer. */
const STICK_PX = 48

/* The Agents tab's conversation: each prompt sent from the composer (or
   feedback left on one) and the agent's answer under it, oldest at the top,
   kept scrolled to the newest unless the reader has scrolled up. */
export function AgentChat({ className }: { className?: string }) {
  const tasks = useStore((s) => s.tasks)
  const feedback = useStore((s) => s.feedback)
  const { data: session } = authClient.useSession()
  const userId = session?.user.id
  const canEdit = useStore(canEditOpenCanvas)
  const disabled = useReplyDisabled(userId)
  const turns = useMemo(() => chatTurns(tasks, feedback, userId), [tasks, feedback, userId])
  const key = chatTurnsKey(turns)
  const scroller = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  const t = useT()

  /* follow the conversation while the reader is at its end */
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stuck.current) el.scrollTop = el.scrollHeight
  }, [key])

  if (turns.length === 0) return null
  return (
    <section
      ref={scroller}
      aria-label={t('panels.chatLabel')}
      onScroll={(e) => {
        const el = e.currentTarget
        stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
      }}
      className={cn('flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-3 py-3', className)}
    >
      {turns.map((turn) => (
        <ChatExchange key={turn.id} turn={turn} userId={canEdit ? userId : undefined} disabled={disabled} />
      ))}
    </section>
  )
}

function ChatExchange({ turn, userId, disabled }: { turn: ChatTurn; userId?: string; disabled: boolean }) {
  const promptId = useId()
  const t = useT()
  return (
    <>
      <div className="flex max-w-[85%] flex-col items-end gap-1 self-end">
        {turn.id !== turn.taskId && (
          <span className="max-w-full truncate text-caption text-ink-soft" title={turn.taskText}>
            {t('panels.chatReplyTo', { prompt: turn.taskText })}
          </span>
        )}
        {!turn.mine && <span className="text-caption text-ink-faint">{turn.from}</span>}
        <p
          id={promptId}
          className="rounded-card bg-sub px-2.5 py-1.5 text-body break-words whitespace-pre-line text-ink"
        >
          {turn.text}
        </p>
      </div>
      {turn.state === 'queued' ? (
        <p className="text-caption text-ink-faint">{t('panels.chatQueued')}</p>
      ) : (
        <div className="flex flex-col gap-1 text-body text-ink-soft">
          {/* the model the answer ran on, for whoever asks: on hover or focus of the name */}
          <Tooltip label={turn.ranOn && t('panels.chatRanOn', { model: turn.ranOn })} side="bottom" align="start">
            <span
              tabIndex={turn.ranOn ? 0 : undefined}
              className={cn(
                'flex items-center gap-1.5 self-start font-medium text-ink',
                turn.ranOn && 'underline decoration-line decoration-dotted underline-offset-[3px]',
              )}
            >
              <AgentIcon name={turn.agentName} size={14} />
              {agentDisplayName(turn.agentName)}
            </span>
          </Tooltip>
          <AgentAnswer turn={turn} />
          {userId && turn.canReply && (
            <Button
              variant="bare"
              size="sm"
              className="-ml-1.5 self-start gap-1 px-1.5 phone:min-h-9"
              aria-describedby={promptId}
              disabled={disabled}
              onClick={(event) => startReply(turn, userId, focusComposerOnClick(event))}
            >
              <MessageSquareIcon className="size-3.5" />
              {t('panels.chatReply')}
            </Button>
          )}
          {userId && turn.canRetry && (
            <Button
              variant="danger-solid"
              size="pill"
              className="self-start phone:min-h-9"
              aria-describedby={promptId}
              disabled={disabled}
              onClick={() => void retryReply(turn, userId)}
            >
              {t('panels.activityRetry')}
            </Button>
          )}
        </div>
      )}
    </>
  )
}

function AgentAnswer({ turn }: { turn: ChatTurn }) {
  const t = useT()
  /* a retry or the next stage of a pipeline keeps the last run's answer on
     the card until its own replaces it; while it runs, that one is stale */
  if (turn.state === 'working')
    return (
      <span className="flex items-center gap-2 text-ink-faint">
        <DotMatrix />
        {t('panels.chatWorking')}
      </span>
    )
  const failure = turn.state === 'failed' && (
    <p className="break-words text-accent-ink">{turn.failureReason ?? t('panels.activityTaskUnfinished')}</p>
  )
  if (turn.reply)
    return (
      <>
        <Markdown source={turn.reply} />
        {failure}
      </>
    )
  /* finished before answers were kept */
  return failure || <p className="text-ink-faint">{t('panels.chatDone')}</p>
}
