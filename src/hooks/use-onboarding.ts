import { createElement, useEffect, useState, type ReactElement } from 'react'
import { api } from '../lib/api'
import { useMe } from '../lib/me'
import { useTondo } from '../lib/tondo'
import { OnboardingSurvey } from '../components/OnboardingSurvey'
import type { OnboardingAnswers } from '../../shared/onboarding'

/**
 * Hosted accounts keep the one-time questionnaire. Self-hosted signups land
 * in a live demo instead. Their questions live in Settings, so neither the
 * canvas nor a later visit to Home needs to read or complete a profile.
 */
export function useOnboardingAsk(userId: string | undefined): { survey: ReactElement | null; pending: boolean } {
  const hosted = useTondo()
  const me = useMe(hosted ? userId : undefined)
  const [state, setState] = useState<'unknown' | 'asking' | 'done'>('unknown')
  const ask = !!me && !me.impersonating
  useEffect(() => {
    if (!ask) return
    let live = true
    api
      .onboarding()
      .then(({ profile }) => live && setState(profile ? 'done' : 'asking'))
      .catch((error: unknown) => {
        console.error(error)
        /* not asked this visit: settle, so nothing waits on it forever */
        if (live) setState('done')
      })
    return () => {
      live = false
    }
  }, [ask])

  async function finish(answers: OnboardingAnswers) {
    await api.saveOnboarding(answers)
    setState('done')
  }

  return {
    survey:
      ask && state === 'asking'
        ? createElement(OnboardingSurvey, { saveOnClose: true, onDone: finish, onDismiss: () => setState('done') })
        : null,
    pending: !!hosted && !!userId && (!me || (ask && state === 'unknown')),
  }
}
