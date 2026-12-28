import { useEffect, useMemo, useState } from 'react'
import { tokenLabel, type DesignToken } from '../../shared/designTokens'
import { canvasPages, framePageId } from '../../shared/pages'
import { useT } from '../lib/i18n'
import { useCanvasFramesIgnoringBoxes } from '../lib/pages'
import { useStore } from '../lib/store'
import { frameTokenNames, tokenConsumers } from '../lib/tokenReferences'
import { loadPages, showFrames } from '../lib/ws'
import { Button } from './ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible'
import { FrameIcon, LinkIcon } from './ui/icons'

type FrameMatch = { id: string; name: string; direct: boolean; via: Set<string> }

export function useTokenReferences(
  canvasId: string,
  name: string | null,
  tokens: readonly DesignToken[],
  themes: readonly string[],
) {
  const t = useT()
  const frames = useCanvasFramesIgnoringBoxes()
  const pages = useStore((s) => s.canvas?.pages)
  const components = useStore((s) => s.canvas?.components)
  const stale = useStore((s) => s.stalePages)
  const pending = useStore((s) => s.pendingFrames)
  const streams = useStore((s) => s.streams)
  const namesOf = useMemo(() => frameTokenNames(components ?? []), [components])
  const links = useMemo(() => (name ? tokenConsumers(name, tokens, themes) : null), [name, tokens, themes])
  return useMemo(() => {
    if (!name || !links) return null
    const canvas = { id: canvasId, pages }
    const groups = new Map(canvasPages(canvas).map((page) => [page.id, { ...page, matches: [] as FrameMatch[] }]))
    const missing = new Set<string>()
    const waiting: string[] = []
    let streaming = 0
    let matches = 0
    for (const frame of frames) {
      const page = framePageId(canvas, frame)
      if (streams[frame.id]) {
        streaming++
        continue
      }
      if (stale[page] || pending[frame.id]) {
        missing.add(page)
        waiting.push(frame.id)
        continue
      }
      const refs = namesOf(frame)
      const direct = refs.has(name)
      const via = new Set([...refs].filter((ref) => links.consumers.has(ref)))
      if (!direct && !via.size) continue
      const group = groups.get(page) ?? { id: page, name: page, matches: [] as FrameMatch[] }
      group.matches.push({ id: frame.id, name: frame.name, direct, via })
      groups.set(page, group)
      matches++
    }
    const counts = [
      matches && t('home.frames', { count: matches }),
      links.readers.length && t('panels.tokensRefTokens', { count: links.readers.length }),
    ]
      .filter(Boolean)
      .join(' · ')
    const unchecked = waiting.length + streaming
    return {
      groups: [...groups.values()].filter((group) => group.matches.length),
      readers: links.readers,
      blocker: links.readers.find((reader) => reader.alias),
      counts,
      coverage: unchecked
        ? t('panels.tokensRefChecked', { done: frames.length - unchecked, count: frames.length })
        : '',
      streaming,
      missing: [...missing],
      waiting,
    }
  }, [canvasId, name, frames, pages, stale, pending, streams, namesOf, links, t])
}

type References = NonNullable<ReturnType<typeof useTokenReferences>>

/** Only load other pages on request. The viewport reader can release off-page
 * documents immediately after loadPages resolves, so keep them until close. */
export function TokenReferences({ refs, readOnly }: { refs: References; readOnly: boolean }) {
  const t = useT()
  const [held, setHeld] = useState<string[]>([])
  const [status, setStatus] = useState<'idle' | 'loading' | 'failed'>('idle')
  useEffect(() => (held.length ? showFrames(held) : undefined), [held])
  async function check() {
    setStatus('loading')
    try {
      await loadPages(refs.missing)
      setHeld((previous) => [...new Set([...previous, ...refs.waiting])])
      setStatus('idle')
    } catch {
      setStatus('failed')
    }
  }

  return (
    <div className="mt-3 border-t border-line-soft pt-2 text-label text-ink-soft">
      {refs.counts ? (
        <Collapsible>
          <CollapsibleTrigger className="w-full cursor-pointer rounded-row py-1.5 hover:text-ink">
            <span className="w-[136px] shrink-0 max-xs:w-auto">{t('panels.tokensReferences')}</span>
            <span className="flex-1 font-medium text-ink">{refs.counts}</span>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p className="mt-1 mb-2 text-caption">{t('panels.tokensRefHint')}</p>
            <div className="max-h-48 overflow-y-auto overscroll-contain rounded-control bg-sub px-3 py-2">
              {refs.readers.length > 0 && (
                <div className="mb-1 last:mb-0">
                  <div className="py-1 text-caption font-medium">{t('panels.tokensTitle')}</div>
                  {refs.readers.map((reader) => (
                    <ReferenceRow key={reader.name} {...reader} />
                  ))}
                </div>
              )}
              {refs.groups.map((page) => (
                <div key={page.id} className="mb-1 last:mb-0">
                  <div className="truncate py-1 text-caption font-medium" title={page.name}>
                    {page.name}
                  </div>
                  {page.matches.map((frame) => (
                    <ReferenceRow key={frame.id} {...frame} />
                  ))}
                </div>
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <p className="py-1.5">{t(refs.coverage ? 'panels.tokensRefNoneYet' : 'panels.tokensRefNone')}</p>
      )}
      {refs.coverage && (
        <div role="status" className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-caption">
          <span>{refs.coverage}</span>
          {refs.streaming > 0 && <span>{t('panels.tokensRefStreaming')}</span>}
          {refs.missing.length > 0 && (
            <>
              {status === 'failed' && <span className="text-accent-ink">{t('panels.tokensRefFailed')}</span>}
              <Button variant="link" size="inline" disabled={status === 'loading'} onClick={() => void check()}>
                {t(
                  status === 'failed'
                    ? 'common.retry'
                    : status === 'loading'
                      ? 'panels.tokensRefChecking'
                      : 'panels.tokensRefCheck',
                )}
              </Button>
            </>
          )}
        </div>
      )}
      {refs.blocker && !readOnly && (
        <p className="mt-1 text-caption wrap-anywhere">
          {t('panels.tokensRefBlocked', { name: tokenLabel(refs.blocker.name) })}
        </p>
      )}
    </div>
  )
}

function ReferenceRow({
  name,
  direct,
  via,
  alias,
  themes,
}: {
  name: string
  direct: boolean
  via: Set<string>
  alias?: boolean
  themes?: string[]
}) {
  const t = useT()
  const Icon = themes ? LinkIcon : FrameIcon
  const label = themes ? tokenLabel(name) : name || t('panels.exportUntitled')
  const detail = [
    direct && t(alias ? 'panels.tokensRefAlias' : 'panels.tokensRefDirect'),
    via.size > 0 && t('panels.tokensRefVia', { names: [...via].map(tokenLabel).join(', ') }),
    themes?.join(', '),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="flex items-center gap-2 py-1">
      <Icon size="rail" className="shrink-0 text-ink-faint" />
      <span className={themes ? 'truncate font-mono text-ink' : 'truncate text-ink'} title={label}>
        {label}
      </span>
      <span className="ml-auto max-w-[55%] truncate text-caption" title={detail}>
        {detail}
      </span>
    </div>
  )
}
