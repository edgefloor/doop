import { expect, it } from 'vitest'
import { interruptedTarget } from '../src/lib/signInTarget.ts'

const token = 'A0_-'.repeat(8)
const search = '?invite=' + token

it('returns hosted sign-ins and provider retries to the invitation', () => {
  const landing = '/organization' + search
  expect(interruptedTarget({ pathname: '/organization', search }, true)).toBe(landing)
  expect(interruptedTarget({ pathname: '/auth', search: search + '&error=denied&manual=1' }, true)).toBe(landing)
  expect(interruptedTarget({ pathname: '/auth', search }, false)).toBeNull()
  expect(interruptedTarget({ pathname: '/auth', search: '?invite=//other.test' }, true)).toBeNull()
})

it('preserves Codex consent verbatim and resumes an interrupted authorize request before an invitation', () => {
  const consent = search + '&client_id=codex&response_type=code&sig=a%2Bb%3D'
  expect(interruptedTarget({ pathname: '/oauth/consent', search: consent }, true)).toBe('/oauth/consent' + consent)
  expect(interruptedTarget({ pathname: '/auth', search: consent }, true)).toBe(
    '/api/auth/oauth2/authorize' + search + '&client_id=codex&response_type=code',
  )
})
