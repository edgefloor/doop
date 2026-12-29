import { useEffect, useRef } from 'react'
import type { StageEdge } from '../../shared/stagePreview'
import type { Frame } from '../../shared/types'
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

function loadPreview(host: HTMLElement, url: string) {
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
      if (!cancelled) host.replaceChildren(img)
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
export function StagePreview({ frame, edge }: { frame: Frame; edge: StageEdge }) {
  const host = useRef<HTMLSpanElement>(null)
  const streaming = useStore((s) => !!s.streams[frame.id])
  // Shared styles can change without a new frame version. The server
  // revalidates the dependencies of each cached image on the next read.
  const tokens = useStore((s) => s.canvas?.tokens)
  const themes = useStore((s) => s.canvas?.tokenThemes)
  const components = useStore((s) => s.canvas?.components)
  const url = streaming
    ? null
    : `/i/${frame.id}.jpg?preview=stage&edge=${edge}&v=${frame.updatedAt}&r=${frame.rendered ?? 0}`
  useEffect(() => {
    if (!url || !host.current) return
    return loadPreview(host.current, url)
  }, [url, tokens, themes, components])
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
