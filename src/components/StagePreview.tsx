import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { stageEdges, stageScale, type StageEdge } from '../../shared/stagePreview'
import { componentsUsedBy } from '../../shared/frameCompose'
import type { Frame } from '../../shared/types'
import { renderedFrame } from '../lib/frameDelivery'
import { requestFrame } from '../lib/frameBridge'
import { StagePreviewCache } from '../lib/stagePreviewCache'
import { useT } from '../lib/i18n'
import { Button } from './ui/button'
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
  // Only the identity changes. Older attached images keep their share of
  // the same budget until the new style has actually replaced them.
  const [pool] = useState(() => new StagePreviewCache())
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  const scope = useMemo(() => ({ pool }), [pool, canvas, page, tokens, themes])
  useLayoutEffect(() => pool.setScope(scope), [pool, scope])
  return scope
}

type PreviewScope = ReturnType<typeof useStagePreviewCache>

function loadPreview(
  host: HTMLElement,
  url: string,
  versions: string,
  cache: PreviewScope,
  edge: StageEdge,
  width: number,
  height: number,
  revision: Pick<Frame, 'id' | 'updatedAt' | 'rendered'>,
) {
  let stopWaiting: (() => void) | undefined
  let cancelled = false
  let retried = false
  let loading: AbortController | undefined
  function enqueue() {
    if (cancelled) return
    stopWaiting = undefined
    waiting.add(start)
    pump()
  }
  async function start() {
    const controller = new AbortController()
    const { signal } = controller
    loading = controller
    const deadline = window.setTimeout(() => controller.abort(), 20_000)
    let objectUrl: string | undefined
    let release: (() => void) | undefined
    try {
      const response = await fetch(url, { signal })
      signal.throwIfAborted()
      // Guests can exhaust the server's render budget on one page. Give
      // the slot back while waiting for the server's next window.
      if (response.status === 429) {
        const seconds = Number(response.headers.get('Retry-After')) || 60
        timer = window.setTimeout(enqueue, Math.max(1, seconds) * 1000)
        return
      }
      if (!response.ok) throw new Error('Preview unavailable')
      const blob = await response.blob()
      signal.throwIfAborted()
      const scale = stageScale({ width, height }, edge)
      const pixels = Math.ceil(width * scale - 1e-6) * Math.ceil(height * scale - 1e-6)
      release = cache.pool.reserve(pixels, blob.size, host.firstElementChild)
      if (!release) {
        // A detailed photo can exhaust the encoded allowance even when its
        // area fits. Try a smaller JPEG instead of decoding over budget.
        const room = cache.pool.encodedRoom(host.firstElementChild)
        if (blob.size > room && edge > 16) {
          const density = scale * Math.min(0.5, Math.sqrt(room / blob.size))
          const [smaller] = stageEdges([{ width, height }], density)
          if (smaller && smaller < edge) {
            url = url.replace('edge=' + edge, 'edge=' + smaller)
            edge = smaller
            timer = window.setTimeout(enqueue, 0)
            return
          }
        }
        stopWaiting = cache.pool.whenAvailable(pixels, blob.size, enqueue, host.firstElementChild)
        return
      }
      objectUrl = URL.createObjectURL(blob)
      const img = new Image()
      img.draggable = false
      img.alt = ''
      img.className = 'size-full'
      img.src = objectUrl
      // Aborting fetch alone cannot interrupt decode. Drop the source too
      // and free the queue slot even if the decoder never answers.
      await Promise.race([
        img.decode(),
        new Promise<never>((_, reject) =>
          signal.addEventListener(
            'abort',
            () => {
              img.removeAttribute('src')
              reject(signal.reason)
            },
            { once: true },
          ),
        ),
      ])
      signal.throwIfAborted()
      release()
      release = undefined
      const previous = host.firstElementChild
      host.replaceChildren(img)
      if (!cache.pool.put(url + versions, img, blob.size, cache)) {
        img.remove()
        if (previous) host.append(previous)
        throw new Error('Unexpected preview dimensions')
      }
      renderedFrame(revision, img)
    } catch {
      if (!cancelled && !retried) {
        retried = true
        timer = window.setTimeout(enqueue, 1200)
      }
    } finally {
      clearTimeout(deadline)
      release?.()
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
    stopWaiting?.()
    loading?.abort()
  }
}

export interface PreviewSlot {
  imageRef: React.RefObject<HTMLImageElement | null>
  retry: () => void
  pool: StagePreviewCache
  pinned?: { edge: StageEdge; cache: PreviewScope; playbackDivisor: number }
}

// Keep the decoded tile attached during playback. Zooming past the live
// budget must be able to fall back within the same commit, without a fetch.
export function usePreviewPlayback(frame: Frame, documentId: number | undefined, divisor: number, bleed: number) {
  const { id: frameId, width, height } = frame
  const probe = useMemo(
    () =>
      divisor > 1 && documentId !== undefined
        ? { frameId, documentId, width: width + 2 * bleed, height: height + 2 * bleed, divisor }
        : undefined,
    [frameId, documentId, width, height, bleed, divisor],
  )
  const [playing, setPlaying] = useState<typeof probe>()
  useLayoutEffect(() => {
    if (!probe) return
    let cancelled = false
    const { frameId, documentId, width, height, divisor } = probe
    void requestFrame(frameId, 'tondo:preview-ready', { documentId, checkMotion: true }, 11_000).then((reply) => {
      if (cancelled || reply?.documentId !== documentId || reply.status !== 'ready' || !reply.motion) return
      // Some WebKit versions shrink the viewport instead of reducing raster
      // density. Keep the decoded image unless the document confirms both.
      const viewport = reply.viewport
      if (
        viewport &&
        viewport.width === width &&
        viewport.height === height &&
        viewport.density <= window.devicePixelRatio / divisor + 0.001
      )
        setPlaying(probe)
    })
    return () => {
      cancelled = true
    }
  }, [probe])
  return !!probe && playing === probe
}

// Promotion, demotion and retry all move the same decoded image during
// React's layout phase. Never leave a detached stage or an unclaimed image
// reachable through the slot after that commit.
function usePreviewImage({ imageRef, pool }: PreviewSlot) {
  const host = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    if (imageRef.current) el.replaceChildren(imageRef.current)
    imageRef.current = null
    return () => {
      const image = el.firstElementChild
      if (!(image instanceof HTMLImageElement)) return
      imageRef.current = image
      el.replaceChildren()
      queueMicrotask(() => {
        if (imageRef.current === image) imageRef.current = null
      })
      pool.changed()
    }
  }, [imageRef, pool])
  return host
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
  cache: PreviewScope
  previewRef: PreviewSlot
}) {
  const host = usePreviewImage(previewRef)
  const streaming = useStore((s) => !!s.streams[frame.id])
  // Component edits arrive individually, including edits on other pages.
  // Do not cancel every in-flight render on each library update. Include
  // nested components, conservatively using all until the source arrives.
  const components = useStore((s) => s.canvas?.components)
  const versions = useMemo(() => {
    if (!components?.length) return ''
    const used = frame.html ? componentsUsedBy(frame.html, components) : components
    return used.map((def) => '#' + def.id + ':' + def.rev).join('')
  }, [components, frame.html])
  // A tap can promote a preview before its source HTML arrives. Leave
  // the existing image in place until the live surface can mount.
  const url =
    streaming || !edge
      ? null
      : `/i/${frame.id}.jpg?preview=stage&edge=${edge}&v=${frame.updatedAt}&r=${frame.rendered ?? 0}`
  const { width, height, id, updatedAt, rendered } = frame
  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    const cached = url && cache.pool.get(url + versions, cache, el)
    if (!cached && !el.firstChild) {
      const previous = cache.pool.fallback(id, cache)
      if (previous) el.append(previous)
    }
    if (!url || !edge) return
    const revision = { id, updatedAt, rendered }
    if (!cached) return loadPreview(el, url, versions, cache, edge, width, height, revision)
    if (cached.parentNode !== el) {
      el.replaceChildren(cached)
      cache.pool.changed()
    }
    renderedFrame(revision, cached)
  }, [url, versions, cache, edge, width, height, host, id, updatedAt, rendered])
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

function RetryPreview({ retry }: { retry: () => void }) {
  const t = useT()
  return (
    <Button
      size="sm"
      className="absolute top-1/2 left-1/2 z-10 -translate-1/2 [transform:scale(calc(1/var(--zoom,1)))]"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        retry()
      }}
    >
      {t('stage.retry')}
    </Button>
  )
}

// Keep the preview over a failed or unresponsive runtime. A retry boots a
// fresh iframe, while picking a layer or editing always exposes live pixels.
export function PreviewCover({
  frameId,
  previewRef,
  documentId,
}: {
  frameId: string
  previewRef: PreviewSlot
  documentId?: number
}) {
  const host = usePreviewImage(previewRef)
  const picked = useStore((s) => s.selectedElement?.frameId === frameId)
  const streaming = useStore((s) => !!s.streams[frameId])
  const [failed, setFailed] = useState<{ documentId?: number }>()
  if (failed && (picked || streaming || failed.documentId !== documentId)) setFailed(undefined)
  useLayoutEffect(() => {
    const el = host.current
    if (!el?.firstChild) return
    if (picked) {
      el.replaceChildren()
      previewRef.pool.changed()
      return
    }
    if (streaming) return
    if (documentId === undefined) {
      const boot = window.setTimeout(() => setFailed({}), 10_000)
      return () => clearTimeout(boot)
    }
    let cancelled = false
    void requestFrame(frameId, 'tondo:preview-ready', { documentId }, 11_000).then((reply) => {
      if (cancelled) return
      if (reply?.status === 'ready' && reply.documentId === documentId) {
        el.replaceChildren()
        previewRef.pool.changed()
      } else setFailed({ documentId })
    })
    return () => {
      cancelled = true
    }
  }, [frameId, documentId, picked, previewRef, streaming, host])
  return (
    <>
      <span
        ref={host}
        data-preview-cover=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 empty:hidden"
      />
      {failed && <RetryPreview retry={previewRef.retry} />}
    </>
  )
}
