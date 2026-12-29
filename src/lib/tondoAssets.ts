import { useEffect, useMemo, useState } from 'react'
import { mapTondoAssets } from '../../shared/tondoAssets'
import { useTondo } from '../lib/tondo'
import { useStore } from './store'

export function useAssetTickets(html: string) {
  const hosted = useTondo()
  const canvasId = useStore((s) => s.canvas?.id)
  const [signed, setSigned] = useState<{ key: string; urls: Record<string, string> }>()
  const key = useMemo(() => {
    if (!hosted || !canvasId) return ''
    const files = new Set<string>()
    mapTondoAssets(html, location.origin, (id, path) => {
      files.add(id)
      return path
    })
    return files.size ? JSON.stringify({ canvasId, ids: [...files].sort() }) : ''
  }, [hosted, canvasId, html])
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    const load = async () => {
      try {
        const r = await fetch('/api/tondo/assets', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: key,
          signal: controller.signal,
        })
        if (r.ok) setSigned({ key, urls: await r.json() })
      } catch {
        /* Retry on renewal. Do not copy credentials into the source. */
      }
    }
    void load()
    const timer = setInterval(() => void load(), 150000)
    return () => {
      clearInterval(timer)
      controller.abort()
    }
  }, [key])
  return useMemo(
    () =>
      key && key === signed?.key
        ? mapTondoAssets(html, location.origin, (id, path) =>
            Object.hasOwn(signed.urls, id) ? path + '?td_asset=' + signed.urls[id] : path,
          )
        : html,
    [key, signed, html],
  )
}
