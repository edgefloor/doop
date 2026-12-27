import { useEffect, useState } from 'react'
import { learnApi, type LearnExercise, type LearnLesson, type LearnProgress } from '../../../shared/learn'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/navigate'
import { useStore } from '@/lib/store'
import { Button } from '../ui/button'
import { Callout } from '../ui/callout'
import { Checkbox } from '../ui/checkbox'
import { Disclosure } from '../ui/collapsible'
import { CodeBlock } from '../ui/code-block'
import { BookOpenIcon, CheckIcon, XIcon } from '../ui/icons'
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '../ui/popover'
import { Progress } from '../ui/progress'
import { lessonPrompt } from './lessonPrompt'

type PanelProps = { canvasId: string; hidden: boolean; onConnect: () => void }

export function LessonPanel({ canvasId, hidden, onConnect }: PanelProps) {
  const t = useT()
  const [launched] = useState(() => new URLSearchParams(location.search).get('lesson') === '1')
  const [open, setOpen] = useState(launched)
  const [exercise, setExercise] = useState<LearnExercise | null>(null)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    fetch(learnApi.canvas(canvasId), { signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw Error()
        const data: LearnExercise | null = await response.json()
        if (signal.aborted) return
        if (data?.attempt?.canvasId === canvasId) setExercise(data)
        else if (launched) setFailed(true)
      })
      .catch(() => {
        if (!signal.aborted && launched) setFailed(true)
      })
    return () => controller.abort()
  }, [canvasId, launched, retry])
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  async function update(progress: LearnProgress) {
    if (!exercise || saving) return
    setSaving(true)
    setSaveFailed(false)
    try {
      const response = await fetch(learnApi.canvas(canvasId), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-tondo': '1' },
        body: JSON.stringify(progress),
      })
      if (!response.ok) throw Error()
      setExercise({ ...exercise, attempt: await response.json() })
    } catch {
      setSaveFailed(true)
    } finally {
      setSaving(false)
    }
  }

  if (!exercise && !failed) return null
  return (
    <Popover open={open && !hidden} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button className="h-9 rounded-pill px-2.5 text-label" aria-label={t('lesson.panel')} title={t('lesson.panel')}>
          <BookOpenIcon />
          <span className="max-lg:hidden">{t('lesson.panel')}</span>
          {exercise?.attempt.completed && <CheckIcon size={14} />}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={t('lesson.panel')}
        className="w-[min(360px,calc(100vw-24px))] overscroll-contain phone:pb-[env(safe-area-inset-bottom)] [overflow-wrap:anywhere]"
        onOpenAutoFocus={(event) => {
          if (launched) event.preventDefault()
        }}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-line-soft bg-surface px-4 py-2">
          <div className="min-w-0">
            <div className="text-caption text-ink-soft">
              {t('lesson.learn')} {exercise && '· v' + exercise.lesson.version}
            </div>
            <h2 className="truncate text-copy font-semibold">{exercise?.lesson.title ?? t('lesson.panel')}</h2>
          </div>
          <PopoverClose asChild>
            <Button size="icon" variant="bare" aria-label={t('common.close')}>
              <XIcon />
            </Button>
          </PopoverClose>
        </div>
        {exercise ? (
          <div className="flex flex-col gap-4 p-4">
            <LessonBrief
              lesson={exercise.lesson}
              canvasId={canvasId}
              onConnect={() => {
                setOpen(false)
                onConnect()
              }}
            />
            <Checklist exercise={exercise} update={update} saving={saving} failed={saveFailed} />
            <Button
              size="sm"
              variant="link"
              disabled={saving}
              onClick={() => navigate('/learn/' + exercise.lesson.slug)}
            >
              {t('lesson.details')}
            </Button>
          </div>
        ) : (
          <Callout tone="error" className="m-4" role="alert">
            {t('lesson.loadFailed')}
            <Button
              className="mt-2"
              block
              onClick={() => {
                setFailed(false)
                setRetry(retry + 1)
              }}
            >
              {t('common.retry')}
            </Button>
          </Callout>
        )}
      </PopoverContent>
    </Popover>
  )
}

function LessonBrief({
  lesson,
  canvasId,
  onConnect,
}: {
  lesson: LearnLesson
  canvasId: string
  onConnect: () => void
}) {
  const t = useT()
  return (
    <section className="space-y-3">
      <p className="whitespace-pre-wrap">{lesson.summary}</p>
      <div className="rounded-card bg-sub p-3 text-label">
        <p className="font-medium">
          OpenAI · {lesson.model} · {lesson.effort}
        </p>
        <p className="whitespace-pre-wrap text-ink-soft">{lesson.settings}</p>
        <p className="mt-1 text-caption text-ink-soft">{lesson.date}</p>
      </div>
      <p className="text-label text-ink-soft">{t('lesson.client')}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onConnect}>
          {t('canvas.connectAi')}
        </Button>
        {lesson.whopUrl && (
          <Button asChild size="sm" variant="ghost">
            <a target="_blank" rel="noopener noreferrer" href={lesson.whopUrl}>
              {t('lesson.whop')}
            </a>
          </Button>
        )}
      </div>
      {lesson.prompts.map((prompt, index) => (
        <Disclosure
          key={index}
          label={t('lesson.prompt', { number: index + 1 })}
          defaultOpen={index === 0}
          triggerClassName="w-full justify-between py-1 font-medium"
        >
          <CodeBlock className="max-h-44 overflow-auto" text={lessonPrompt(canvasId, lesson, prompt)} />
        </Disclosure>
      ))}
      {!!(lesson.assets.length + lesson.references.length) && (
        <Disclosure label={t('lesson.materials')} triggerClassName="w-full justify-between py-1 font-medium">
          {lesson.assets.map((url, index) => (
            <a key={index} href={url} target="_blank" rel="noopener noreferrer" className="block py-1 underline">
              {url}
            </a>
          ))}
          <div className="grid grid-cols-2 gap-2">
            {lesson.references.map((url, index) => (
              <a key={index} href={url} target="_blank" rel="noopener noreferrer">
                <img
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  alt={t('lesson.reference', { number: index + 1 })}
                  className="max-h-40 w-full rounded-row object-contain"
                  src={url}
                />
              </a>
            ))}
          </div>
        </Disclosure>
      )}
      {!!lesson.expectedElements.length && (
        <div>
          <h3 className="font-medium">{t('lesson.expected')}</h3>
          <ul className="list-disc space-y-1 pt-1 pl-4 text-ink-soft">
            {lesson.expectedElements.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

function Checklist({
  exercise: { lesson, attempt },
  update,
  saving,
  failed,
}: {
  exercise: LearnExercise
  update: (progress: LearnProgress) => Promise<void>
  saving: boolean
  failed: boolean
}) {
  const t = useT()
  const frames = useStore((s) => s.canvas?.frames.length ?? 0)
  const { checked, completed } = attempt
  return (
    <section className="space-y-2 border-t border-line-soft pt-3" aria-busy={saving}>
      <p className="text-label text-ink-soft">
        {t('lesson.detected', { frames: t('home.frames', { count: frames }) })}
      </p>
      <div className="flex justify-between font-medium">
        <h3>{t('lesson.selfReview')}</h3>
        {!!lesson.criteria.length && (
          <span>
            {checked.length} / {lesson.criteria.length}
          </span>
        )}
      </div>
      {!!lesson.criteria.length && (
        <Progress aria-label={t('lesson.selfReview')} value={checked.length} max={lesson.criteria.length} />
      )}
      <p className="text-label text-ink-soft">{t('lesson.manual')}</p>
      {lesson.criteria.map((criterion, index) => (
        <label key={index} className="relative flex min-h-9 cursor-pointer items-start gap-2 py-1">
          <Checkbox
            checked={checked.includes(index)}
            disabled={saving}
            onChange={(event) =>
              void update({
                checked: event.target.checked ? [...checked, index] : checked.filter((i) => i !== index),
                completed: false,
              })
            }
          />
          {criterion}
        </label>
      ))}
      {failed && (
        <Callout role="alert" tone="error">
          {t('lesson.saveFailed')}
        </Callout>
      )}
      <Button
        block
        size="lg"
        disabled={saving || (!completed && checked.length !== lesson.criteria.length)}
        variant={completed ? 'default' : 'primary'}
        onClick={() => void update({ checked, completed: !completed })}
      >
        {completed && <CheckIcon />}
        {completed ? t('lesson.reopen') : t('lesson.finish')}
      </Button>
    </section>
  )
}
