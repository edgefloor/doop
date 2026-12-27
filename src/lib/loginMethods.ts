import { authClient } from './auth'
import { useState, useEffect } from 'react'
import type { LoginPolicy } from '../../shared/instanceSettings'

/** Matches GET /api/oidc-config: server/auth.ts loginProvidersConfig plus
 *  the instance's sign-in policy (shared/instanceSettings.ts loginPolicy). */
export interface OidcClientConfig extends LoginPolicy {
  whop?: boolean
  emailPassword?: boolean
  enabled: boolean
  displayName?: string
  google: boolean
  microsoft: boolean
  github: boolean
  /** the browser "Sign in with Apple" (the iOS app's native one is appleNative, not shown here) */
  apple: boolean
}

const UNCONFIGURED: OidcClientConfig = {
  enabled: false,
  google: false,
  microsoft: false,
  github: false,
  apple: false,
  emailPasswordSignup: true,
  ssoAutoRedirect: false,
}

/* The client bundle is static and shared across self-hosted deploys — it
   can't know at build time whether the operator configured SSO, so it asks
   the server. See server/auth.ts loginProvidersConfig. */
export function useOidcConfig(): OidcClientConfig | null {
  const [config, setConfig] = useState<OidcClientConfig | null>(null)
  useEffect(() => {
    fetch('/api/oidc-config')
      .then((res) => (res.ok ? res.json() : UNCONFIGURED))
      .then((body: Partial<OidcClientConfig>) => setConfig({ ...UNCONFIGURED, ...body }))
      .catch(() => setConfig(UNCONFIGURED)) // SSO button just doesn't appear — email/password still works
  }, [])
  return config
}

/** Use a signed-in OAuth link flow. The provider may use another email address. */
export async function connectIdentity(provider: string, destination: string) {
  const url = new URL(destination, location.origin)
  url.searchParams.delete('error')
  url.searchParams.delete('error_description')
  const callbackURL = url.pathname + url.search
  const result = await authClient.linkSocial({ provider, callbackURL, errorCallbackURL: callbackURL })
  if (result.error) throw new Error(result.error.message)
}
