import { nanoid } from 'nanoid'
import { useEffect, useRef, useState } from 'react'
import { learnApi, type LearnAttempt, type LearnLesson, type LearnStart } from '../../../shared/learn'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/navigate'
import { Button } from '../ui/button'
import { Callout } from '../ui/callout'
import { ArrowRightIcon } from '../ui/icons'

function openExercise({ canvasId }: LearnAttempt) {
  navigate('/c/' + encodeURIComponent(canvasId) + '?lesson=1')
}

export function LearnLaunch({ lesson, attempt }: { lesson: LearnLesson; attempt: LearnAttempt | null }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Retain the same intent through a failed response, especially on restart.
  const [requestId] = useState(() => nanoid())
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  async function start() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const body: LearnStart = { requestId, restart: !!attempt, version: lesson.version }
      const result = await fetch(learnApi.start(lesson.slug), {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'x-tondo': '1' },
        body: JSON.stringify(body),
      })
      if (!result.ok) {
        const { error } = await result.json()
        setError(typeof error === 'string' && error ? error : t('lesson.startFailed'))
        return
      }
      const next: LearnAttempt = await result.json()
      if (!controller.signal.aborted) openExercise(next)
    } catch {
      setError(t('lesson.startFailed'))
    } finally {
      pending.current = null
      setBusy(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2 max-xs:w-full">
      <div className="flex flex-wrap gap-2">
        {attempt && (
          <Button
            size="lg"
            className="max-w-full whitespace-normal max-xs:w-full"
            variant="primary"
            disabled={busy}
            onClick={() => openExercise(attempt)}
          >
            {t('lesson.resume', { version: attempt.version })} <ArrowRightIcon />
          </Button>
        )}
        <Button
          size="lg"
          className="max-w-full whitespace-normal max-xs:w-full"
          variant={attempt ? 'default' : 'primary'}
          disabled={busy}
          onClick={start}
        >
          {busy ? t('lesson.opening') : attempt ? t('lesson.restart', { version: lesson.version }) : t('lesson.start')}
          {!attempt && <ArrowRightIcon />}
        </Button>
      </div>
      <p className="text-label text-ink-soft">{attempt ? t('lesson.kept') : t('lesson.private')}</p>
      {error && (
        <Callout role="alert" tone="error">
          {error}
        </Callout>
      )}
    </div>
  )
}
