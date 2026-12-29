import { useMemo, useRef } from 'react'
import { framePageId } from '../../shared/pages'
import { focusComposerOnClick } from '../hooks/use-mobile'
import { chatTurns } from '../lib/agentChat'
import { authClient } from '../lib/auth'
import { useT } from '../lib/i18n'
import { useStore, type State } from '../lib/store'
import { startReply, useReplyDisabled } from './chatReply'
import { OrbitSuggestions } from './OrbitSelection'
import { Button } from './ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import { ChevronRightIcon, FrameIcon } from './ui/icons'
import { MenuButton } from './ui/menu-button'

const shortcut = 'h-10 w-full min-w-0 justify-start gap-2 rounded-control px-2 text-label phone:min-h-10'

/** Only offer the latest personal exchange. Never suggest an earlier thread
 * while the most recent request is pending, stopped, or failed. */
export function useContinuation(enabled: boolean) {
  const userId = authClient.useSession().data?.user.id
  const tasks = useStore((s) => (enabled ? s.tasks : undefined))
  const feedback = useStore((s) => (enabled ? s.feedback : undefined))
  return useMemo(() => {
    if (!tasks || !feedback || !userId) return
    const last = chatTurns(tasks, feedback, userId)
      .reverse()
      .find((turn) => turn.mine)
    if (last?.canReply) return { last, userId }
  }, [tasks, feedback, userId])
}

interface StartProps {
  mobileChat?: boolean
  disabled: boolean
  onTarget: (frameId: string, focus: boolean) => void
  onInsert: (text: string) => void
}

export function ComposerStart({
  continuation,
  ...props
}: StartProps & { continuation: ReturnType<typeof useContinuation> }) {
  const t = useT()
  const blocked = useReplyDisabled(continuation?.userId)
  const last = continuation?.last
  const task = useStore((s) => last && s.tasks.find((item) => item.id === last.taskId))
  const frameId = task && (task.frameIds?.at(-1) ?? task.scope?.frameId)
  const name = useStore((s) => frameId && s.canvas?.frames.find((frame) => frame.id === frameId)?.name)
  if (continuation && last) {
    return (
      <div className="p-0.5">
        <Button
          className={shortcut}
          disabled={props.disabled || blocked}
          title={t('panels.chatReplyTo', { prompt: last.taskText })}
          onClick={(event) => startReply(last, continuation.userId, focusComposerOnClick(event), 'composer')}
        >
          <span className="flex min-w-0 flex-1 flex-col text-left">
            <span className="truncate">
              {name ? t('panels.promptContinueFrame', { name }) : t('panels.promptContinue')}
            </span>
            <span className="truncate text-caption font-normal text-ink-soft">{last.text}</span>
          </span>
          <ChevronRightIcon className="size-3.5 text-ink-soft" />
        </Button>
      </div>
    )
  }
  return <FrameStart {...props} />
}

// Stop at two. Subscribe to a single name or mount the list only when opened.
function frameChoice({ canvas, activePageId }: State) {
  if (!canvas) return
  let single: string | undefined
  for (const frame of canvas.frames) {
    if (frame.demo || (activePageId && framePageId(canvas, frame) !== activePageId)) continue
    if (single) return null
    single = frame.id
  }
  return single
}

function FrameStart({ disabled, onTarget, onInsert, mobileChat }: StartProps) {
  const t = useT()
  const choice = useStore(frameChoice)
  const name = useStore((s) => choice && s.canvas?.frames.find((f) => f.id === choice)?.name)
  const keyboard = useRef(false)
  const picked = useRef<string | null>(null)
  if (choice === undefined) return mobileChat ? null : <OrbitSuggestions disabled={disabled} onInsert={onInsert} />
  return (
    <div className="p-0.5">
      {choice === null ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <MenuButton
              variant="ring"
              className={shortcut}
              disabled={disabled}
              icon={<FrameIcon size="rail" />}
              onPointerDown={(event) => {
                keyboard.current = event.pointerType !== 'touch'
              }}
              onKeyDown={() => {
                keyboard.current = true
              }}
            >
              <span className="min-w-0 flex-1 truncate text-left">{t('panels.promptChooseFrame')}</span>
            </MenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            width="lg"
            onCloseAutoFocus={(event) => {
              // The trigger disappears when scoped. Wait for the menu's
              // focus trap to release the field before moving focus to it.
              if (!picked.current) return
              event.preventDefault()
              onTarget(picked.current, keyboard.current)
              picked.current = null
            }}
          >
            <FrameChoices
              onPick={(id) => {
                picked.current = id
              }}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Button
          className={shortcut}
          disabled={disabled}
          onClick={(event) => onTarget(choice, focusComposerOnClick(event))}
        >
          <FrameIcon className="size-3.5 text-ink-soft" />
          <span className="truncate">{t('panels.promptEditFrame', { name: name || t('panels.exportUntitled') })}</span>
        </Button>
      )}
    </div>
  )
}

function FrameChoices({ onPick }: { onPick: (id: string) => void }) {
  const t = useT()
  const canvas = useStore((s) => s.canvas)
  const page = useStore((s) => s.activePageId)
  return canvas?.frames.map((frame) => {
    if (frame.demo || (page && framePageId(canvas, frame) !== page)) return null
    const name = frame.name || t('panels.exportUntitled')
    return (
      <DropdownMenuItem key={frame.id} textValue={name} onSelect={() => onPick(frame.id)} className="phone:min-h-11">
        <FrameIcon size="rail" className="shrink-0 text-ink-soft" />
        <span className="truncate" title={name}>
          {name}
        </span>
        <span className="ml-auto shrink-0 font-mono text-caption text-ink-soft">
          {Math.round(frame.width)} × {Math.round(frame.height)}
        </span>
      </DropdownMenuItem>
    )
  })
}
