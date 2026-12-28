import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  DRAFT_OPTIONS,
  DRAFTS_STORAGE_KEY,
  isDraftCount,
  parseDraftCount,
  readStoredDrafts,
  type DraftCount,
} from '../lib/homePrompt'
import { setPromptBoxHidden, usePromptBoxHidden } from '../lib/homePreferences'
import type { AgentScope } from '../../shared/customAgents'
import { useSkillMenu } from './SkillMenu'
import { useRunnerPick } from '../lib/runnerPick'
import { harnessName, resolveRunnerPick } from '../../shared/agentRunner'
import { ModelPicker } from './ModelPicker'
import { navigate } from '../lib/navigate'
import { useAllowance } from './TeamAllowance'
import { IconButton } from './ui/icon-button'
import { Chip } from './ui/chip'
import { MenuButton } from './ui/menu-button'
import { Pressable } from './ui/pressable'
import { Textarea } from './ui/textarea'
import { Input } from './ui/input'
import { Button } from './ui/button'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import {
  DropdownMenu,
  DropdownMenuCaption,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import {
  ArrowUpIcon,
  UploadIcon,
  CheckIcon,
  CirclePlusIcon,
  CopyIcon,
  LayoutTemplateIcon,
  MinusIcon,
  PlusIcon,
  XIcon,
} from './ui/icons'
import { useT, type PlainMessageKey } from '../lib/i18n'

/**
 * Optional home composer, opened from Ask Orbit or the keyboard shortcut.
 *
 * The composer does not design on this page. A send makes a new canvas, queues
 * the brief as its first board card and opens it, where the agent's work
 * streams in. The draft count asks for that many takes on the same brief.
 */

export interface HeroActions {
  onPrompt: (text: string, drafts: DraftCount) => Promise<boolean>
  onImport: () => void
  onConnectAgents: () => void
  onTemplates: () => void
}

/** a chip either fills the composer with a brief or runs an action */
interface Chip {
  id: string
  label: PlainMessageKey
  icon: ReactNode
  prompt?: PlainMessageKey
  action?: keyof Omit<HeroActions, 'onPrompt'>
}

const chipIcon = { width: 13, height: 13 } as const

const CHIPS: Chip[] = [
  {
    id: 'landing',
    label: 'home.chipLanding',
    icon: <LayoutTemplateIcon {...chipIcon} />,
    prompt: 'home.chipLandingPrompt',
  },
  { id: 'agents', label: 'home.chipAgents', icon: <CirclePlusIcon {...chipIcon} />, action: 'onConnectAgents' },
  { id: 'templates', label: 'home.chipTemplates', icon: <LayoutTemplateIcon {...chipIcon} />, action: 'onTemplates' },
]

const MAX_COMPOSER_LINES = 6

function autosize(ta: HTMLTextAreaElement) {
  ta.style.height = 'auto'
  if (!ta.scrollHeight) return
  const line = parseFloat(getComputedStyle(ta).lineHeight) || 22
  ta.style.height = `${Math.min(ta.scrollHeight, Math.round(line * MAX_COMPOSER_LINES))}px`
}

type HeroProps = {
  draftKey?: string
  busy: boolean
  actions: HeroActions
  skillScope: AgentScope
}

// Drafts stay in this tab, scoped to the signed-in person and destination.
// A connection handoff, template visit or blocked storage must never send one.
const pending = new Map<string, string>()
function readDraft(key?: string) {
  if (!key) return ''
  try {
    return pending.get(key) ?? sessionStorage.getItem(key) ?? ''
  } catch {
    return pending.get(key) ?? ''
  }
}

function keepDraft(key: string | undefined, text: string) {
  if (!key) return
  try {
    if (text) sessionStorage.setItem(key, text)
    else sessionStorage.removeItem(key)
    pending.delete(key)
  } catch {
    if (pending.size >= 16) pending.delete(pending.keys().next().value!)
    pending.set(key, text)
  }
}

export function HomeHero(props: HeroProps) {
  const hidden = usePromptBoxHidden()
  return hidden ? null : <Composer key={props.draftKey} {...props} />
}

function Composer({ draftKey, busy, actions, skillScope }: HeroProps) {
  const key = draftKey && 'tondo.home.brief.' + draftKey
  const { allowance, refresh } = useAllowance()
  const [delayed, setDelayed] = useState(false)
  useEffect(() => {
    if (allowance || delayed) return
    const timeout = setTimeout(() => setDelayed(true), 4000)
    return () => clearTimeout(timeout)
  }, [allowance, delayed])
  const needsModel = allowance && !allowance.byoModel && allowance.used >= allowance.limit
  const harness = useRunnerPick(({ runners, stored }) =>
    harnessName(resolveRunnerPick(runners, stored)?.runner.provider ?? runners?.default),
  )

  const [confirmHide, setConfirmHide] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const [text, setText] = useState(() => readDraft(key))
  useEffect(() => keepDraft(key, text), [key, text])
  const [drafts, setDrafts] = useState<DraftCount>(() =>
    readStoredDrafts(typeof localStorage === 'undefined' ? undefined : localStorage),
  )
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const skillMenu = useSkillMenu({ from: { scope: skillScope }, text, setText, inputRef })
  const t = useT()

  useLayoutEffect(() => {
    if (inputRef.current) autosize(inputRef.current)
  }, [text])

  function pickDrafts(n: DraftCount) {
    setDrafts(n)
    try {
      localStorage.setItem(DRAFTS_STORAGE_KEY, String(n))
    } catch {
      /* private mode: the choice lives for this page only */
    }
  }

  function submit() {
    const trimmed = text.trim()
    if (!trimmed || busy || !allowance || needsModel) return
    void actions.onPrompt(trimmed, drafts).then((opened) => {
      if (opened && readDraft(key) === text) keepDraft(key, '')
    })
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (skillMenu.onKeyDown(e)) return
    if (allowance && !needsModel && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      submit()
    }
  }

  function runChip(chip: Chip) {
    if (chip.action) return actions[chip.action]()
    if (chip.prompt) {
      setText(t(chip.prompt))
      inputRef.current?.focus()
    }
  }

  return (
    <section className="relative px-4 pt-5 pb-4 md:pl-6 md:pr-8" data-slot="home-hero">
      {confirmHide && (
        <Modal
          size="sm"
          onClose={() => setConfirmHide(false)}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            cancelRef.current?.focus()
          }}
        >
          <ModalTitle>{t('home.hidePromptBoxTitle')}</ModalTitle>
          <ModalLede>{t('home.hidePromptBoxLede')}</ModalLede>
          <ModalActions>
            <Button ref={cancelRef} onClick={() => setConfirmHide(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setConfirmHide(false)
                setPromptBoxHidden(true)
              }}
            >
              {t('home.hidePromptBox')}
            </Button>
          </ModalActions>
        </Modal>
      )}
      <div className="mx-auto flex max-w-[740px] items-center gap-2">
        <h2 className="min-w-0 flex-1 text-heading font-medium tracking-tight [overflow-wrap:anywhere]">
          {t('home.greeting')}
        </h2>
        <IconButton
          aria-label={t('home.hidePromptBox')}
          className="shrink-0 text-ink-faint"
          disabled={busy}
          onClick={() => setConfirmHide(true)}
        >
          <XIcon className="size-4" />
        </IconButton>
      </div>
      {/* the composer */}
      <div className="relative mx-auto mt-4 w-full max-w-[740px]">
        <div className="relative rounded-panel bg-surface px-[18px] pb-3 pt-5 shadow-float">
          {skillMenu.menu}
          <Textarea
            ref={inputRef}
            variant="bare"
            rows={1}
            value={text}
            disabled={busy}
            placeholder={t('home.composerPlaceholder')}
            aria-label={harness ? t('panels.askHarness', { name: harness }) : t('home.composerAria')}
            {...skillMenu.inputProps}
            onKeyDown={onKeyDown}
            className="min-h-[52px] placeholder:text-ink-ghost desktop:text-lead"
          />
          {!allowance ? (
            <div
              role="status"
              className="mt-2 flex min-h-10 items-center justify-between gap-2 text-body text-ink-soft"
            >
              {delayed ? (
                <>
                  {t('home.checkModel')}
                  <Button
                    size="sm"
                    onClick={() => {
                      setDelayed(false)
                      refresh()
                    }}
                  >
                    {t('common.retry')}
                  </Button>
                </>
              ) : (
                t('common.loading')
              )}
            </div>
          ) : needsModel ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line-soft pt-3 text-body text-ink-soft">
              <span className="flex-1 basis-64">{t('home.connectHint')}</span>
              <Button
                size="sm"
                className="pointer-coarse:min-h-10"
                onClick={() => navigate('/connections?section=orbit')}
              >
                {t('home.connectModel')}
              </Button>
            </div>
          ) : (
            <div className="mt-1 flex items-center gap-3 text-body text-ink-soft md:gap-5">
              <Pressable
                layout="inline"
                focus="ring"
                className="gap-[7px] rounded-row text-ink-soft transition-colors hover:text-ink"
                onClick={actions.onImport}
                title={t('home.attachTitle')}
                aria-label={t('home.import')}
              >
                {/* icon only on a phone, so the row keeps room for the model's name and the send button */}
                <UploadIcon width={14} height={14} /> <span className="hidden md:inline">{t('home.import')}</span>
              </Pressable>
              <span className="flex-1" />
              <DraftsMenu drafts={drafts} onPick={pickDrafts} />
              <ModelPicker disabled={busy} />
              <IconButton
                variant="primary"
                size="lg"
                shape="round"
                aria-label={t('home.send')}
                disabled={busy || !text.trim()}
                onClick={submit}
              >
                <ArrowUpIcon width={14} height={14} strokeWidth={1.75} />
              </IconButton>
            </div>
          )}
        </div>
        {allowance && !needsModel && (
          <div className="mt-4 hidden flex-wrap gap-2 md:flex">
            {CHIPS.map((chip) =>
              chip.prompt && text ? null : (
                <Chip
                  key={chip.id}
                  disabled={busy}
                  className="opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50"
                  icon={chip.icon}
                  onClick={() => runChip(chip)}
                >
                  {t(chip.label)}
                </Chip>
              ),
            )}
          </div>
        )}
      </div>
    </section>
  )
}

/** The composer's draft count: the usual counts as one-click picks, and a
 *  stepper under them for any other number. */
function DraftsMenu({ drafts, onPick }: { drafts: DraftCount; onPick: (n: DraftCount) => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const isPreset = (DRAFT_OPTIONS as readonly number[]).includes(drafts)
  const [custom, setCustom] = useState(String(drafts))

  function pick(n: DraftCount) {
    onPick(n)
    setCustom(String(n))
  }

  /** the count a step starts from: what is typed when it reads, else the current one */
  function step(by: 1 | -1) {
    pick(Math.max(1, (parseDraftCount(custom) ?? drafts) + by))
  }

  function commitCustom(close: boolean) {
    const n = parseDraftCount(custom)
    if (n === null) setCustom(String(drafts))
    else pick(n)
    if (close) setOpen(false)
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setCustom(String(drafts))
      }}
    >
      <DropdownMenuTrigger asChild>
        <MenuButton
          variant="quiet"
          aria-label={t('home.draftsAria', { count: drafts })}
          className="whitespace-nowrap"
          icon={<CopyIcon width={14} height={14} />}
        >
          {t('home.drafts', { count: drafts })}
        </MenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" width="md">
        <DropdownMenuCaption>{t('home.draftsCaption')}</DropdownMenuCaption>
        <DropdownMenuRadioGroup
          value={isPreset ? String(drafts) : ''}
          onValueChange={(next) => {
            const n = Number(next)
            if (isDraftCount(n)) pick(n)
          }}
        >
          {DRAFT_OPTIONS.map((n) => (
            <DropdownMenuRadioItem
              key={n}
              value={String(n)}
              description={
                n === 1 ? t('home.singleDraftDescription') : t('home.multipleDraftsDescription', { count: n })
              }
            >
              {t('home.drafts', { count: n })}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {/* not a menu item: Radix would take focus and typed digits from the field */}
        <div className="flex items-center gap-2.5 px-2.5 py-2 text-body">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{t('home.draftsCustom')}</span>
            <span className="text-caption text-ink-faint">{t('home.draftsCustomDescription')}</span>
          </span>
          <div className="flex flex-none items-center rounded-control bg-sub p-0.5 shadow-ring">
            <IconButton size="sm" aria-label={t('home.draftsFewer')} disabled={drafts <= 1} onClick={() => step(-1)}>
              <MinusIcon width={12} height={12} />
            </IconButton>
            <Input
              variant="bare"
              inputSize="auto"
              inputMode="numeric"
              aria-label={t('home.draftsCustomAria')}
              value={custom}
              onChange={(event) => {
                /* an edit that is not all digits (a pasted "2.5") is refused whole, never joined into "25" */
                if (/^\d*$/.test(event.target.value)) setCustom(event.target.value)
              }}
              onFocus={(event) => event.target.select()}
              onBlur={() => commitCustom(false)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') return
                event.stopPropagation()
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitCustom(true)
                } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                  event.preventDefault()
                  step(event.key === 'ArrowUp' ? 1 : -1)
                }
              }}
              style={{ width: `${Math.max(2, custom.length) + 1}ch` }}
              className="text-center font-mono tabular-nums desktop:text-body"
            />
            <IconButton size="sm" aria-label={t('home.draftsMore')} onClick={() => step(1)}>
              <PlusIcon width={12} height={12} />
            </IconButton>
          </div>
          <span className="flex w-3.5 flex-none text-ink">
            {!isPreset && <CheckIcon width={14} height={14} aria-hidden />}
          </span>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
