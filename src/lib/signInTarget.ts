import { isLearnPath } from '../../shared/learn'
import { safeRelativeTarget } from './safeTarget'
import { CODEX_SETUP_PATH } from './codexConnection'
import { VIBE_SETUP_PATH } from './vibeConnection'
import { EDITOR_CONNECT_PATH } from '../../shared/editorConnect'
import { CLI_CONNECT_PATH, CLI_DEVICE_PATH } from '../../shared/cliConnect'
import { authorizeResumePath, SIGN_IN_PATH } from '../../shared/signInPath'

export function interruptedTarget(location: Pick<Location, 'pathname' | 'search'>, hosted: boolean): string | null {
  if (
    isLearnPath(location.pathname) ||
    location.pathname === '/oauth/consent' ||
    location.pathname === CODEX_SETUP_PATH ||
    location.pathname === VIBE_SETUP_PATH ||
    location.pathname === EDITOR_CONNECT_PATH ||
    location.pathname === CLI_CONNECT_PATH ||
    location.pathname === CLI_DEVICE_PATH
  )
    return location.pathname + location.search
  const params = new URLSearchParams(location.search)
  const target = safeRelativeTarget(params.get('redirect_to') || params.get('redirect_uri'))
  if (target) return target
  if (params.has('client_id') && params.has('response_type')) return authorizeResumePath(location.search)
  // A failed provider attempt returns to /auth with the original query.
  // Resume only the invitation, dropping provider errors and unrelated parameters.
  if (hosted && (location.pathname === '/organization' || location.pathname === SIGN_IN_PATH)) {
    const token = params.get('invite')
    if (token && /^[\w-]{32}$/.test(token)) return '/organization?invite=' + token
  }
  return null
}
