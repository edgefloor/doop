import { useLayoutEffect, useMemo, useRef } from 'react'
import type { StageEdge } from '../../shared/stagePreview'
import type { Frame } from '../../shared/types'
import { requestFrame } from '../lib/frameBridge'
import { StagePreviewCache } from '../lib/stagePreviewCache'
import { useStore } from '../lib/store'

// Match the server's thumbnail slots. Limit simultaneous requests and
// decodes, not the number of frames that can ever get an image.
const waiting = new Set<() => Promise<void>>()
let active = 0

function pump() {
  for (const start of waiting) {
    if (active >= 3) break
    waiting.delete(start)
    active++
    void start()
  }
}

// Shared styles can change without a new frame version. Start fresh on
// those changes and when the stage switches canvas or page.
export function useStagePreviewCache() {
  const canvas = useStore((s) => s.canvas?.id)
  const page = useStore((s) => s.activePageId)
  const tokens = useStore((s) => s.canvas?.tokens)
  const themes = useStore((s) => s.canvas?.tokenThemes)
  const components = useStore((s) => s.canvas?.components)
  // These are invalidation keys. The cache itself holds no canvas or style data.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => new StagePreviewCache(), [canvas, page, tokens, themes, components])
}

function loadPreview(host: HTMLElement, url: string, cache: StagePreviewCache) {
  let cancelled = false
  let retried = false
  let loading: AbortController | undefined
  function enqueue() {
    waiting.add(start)
    pump()
  }
  async function start() {
    const controller = new AbortController()
    loading = controller
    const deadline = window.setTimeout(() => controller.abort(), 20_000)
    let objectUrl: string | undefined
    try {
      const response = await fetch(url, { signal: controller.signal })
      if (cancelled) return
      // Guests can exhaust the server's render budget on one page. Give
      // the slot back while waiting for the server's next window.
      if (response.status === 429) {
        const seconds = Number(response.headers.get('Retry-After')) || 60
        timer = window.setTimeout(enqueue, Math.max(1, seconds) * 1000)
        return
      }
      if (!response.ok) throw new Error('Preview unavailable')
      const blob = await response.blob()
      if (cancelled) return
      objectUrl = URL.createObjectURL(blob)
      const img = new Image()
      img.draggable = false
      img.alt = ''
      img.className = 'size-full'
      img.src = objectUrl
      await img.decode()
      if (cancelled) return
      cache.put(url, img, blob.size)
      host.replaceChildren(img)
    } catch {
      if (!cancelled && !retried) {
        retried = true
        timer = window.setTimeout(enqueue, 1200)
      }
    } finally {
      clearTimeout(deadline)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      loading = undefined
      active--
      pump()
    }
  }
  // Skip transient zoom levels and frames swept past during a fling.
  let timer = window.setTimeout(enqueue, 90)
  return () => {
    cancelled = true
    clearTimeout(timer)
    waiting.delete(start)
    loading?.abort()
  }
}

/** Keep an existing preview during a stream. Only the settled revision
 * requests a new render, even when many chunks arrive in the meantime. */
export function StagePreview({
  frame,
  edge,
  cache,
  previewRef,
}: {
  frame: Frame
  edge?: StageEdge
  cache: StagePreviewCache
  previewRef: React.RefObject<HTMLImageElement | null>
}) {
  const host = useRef<HTMLSpanElement>(null)
  // A cached image must never retain the detached stage through its parent.
  useLayoutEffect(() => {
    const el = host.current
    return () => {
      const image = el?.firstElementChild
      previewRef.current = image instanceof HTMLImageElement ? image : null
      el?.replaceChildren()
    }
  }, [previewRef])
  const streaming = useStore((s) => !!s.streams[frame.id])
  // A tap can promote a preview before its source HTML arrives. Leave
  // the existing image in place until the live surface can mount.
  const url =
    streaming || !edge
      ? null
      : `/i/${frame.id}.jpg?preview=stage&edge=${edge}&v=${frame.updatedAt}&r=${frame.rendered ?? 0}`
  useLayoutEffect(() => {
    const el = host.current
    if (!url || !el) return
    const cached = cache.get(url)
    if (cached) el.replaceChildren(cached)
    else return loadPreview(el, url, cache)
  }, [url, cache])
  return (
    <>
      <span ref={host} className="peer absolute inset-0" />
      <span
        className="absolute inset-0 hidden place-items-center overflow-hidden text-center peer-empty:grid"
        style={{ fontSize: Math.min(frame.width / 9, frame.height / 4) }}
      >
        {frame.name}
      </span>
    </>
  )
}

// The bootstrap and even the HTML acknowledgement can precede the first
// painted document. Keep the same pixels over it while its assets settle.
export function PreviewCover({
  frameId,
  previewRef,
  ready,
}: {
  frameId: string
  previewRef: React.RefObject<HTMLImageElement | null>
  ready: boolean
}) {
  const host = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = host.current
    const image = previewRef.current
    previewRef.current = null
    if (!el || !image) return
    el.replaceChildren(image)
    // Also release the cover if the bootstrap never acknowledges its HTML.
    const deadline = window.setTimeout(() => el.replaceChildren(), 3500)
    return () => {
      clearTimeout(deadline)
      el.replaceChildren()
    }
  }, [previewRef])
  useLayoutEffect(() => {
    const el = host.current
    if (!ready || !el?.firstChild) return
    let cancelled = false
    void requestFrame(frameId, 'tondo:preview-ready', {}, 1200).then(() => {
      if (!cancelled) el.replaceChildren()
    })
    return () => {
      cancelled = true
    }
  }, [frameId, ready])
  return (
    <span
      ref={host}
      data-preview-cover=""
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 empty:hidden"
    />
  )
}
