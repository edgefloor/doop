import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Frame } from '../../shared/types'
import { useMobileDetail } from '../hooks/use-mobile-detail'
import { frameShows, inspectHandoff, onFrameChange, type CssDeclaration, type HandoffInfo } from '../lib/frameBridge'
import { useT } from '../lib/i18n'
import { ALT_KEY } from '../lib/keys'
import { formatDistance } from '../lib/measure'
import { rgbToHex } from '../lib/cssValues'
import { FrameApprovalBadge } from './FrameApproval'
import { useStore } from '../lib/store'
import { cn } from '../lib/utils'
import { Button } from './ui/button'
import { IconButton } from './ui/icon-button'
import { ArrowUpIcon, CheckIcon, CodeIcon, CopyIcon, LockIcon } from './ui/icons'
import { Panel, PanelBody, PanelClose, PanelHeader, type PanelSurface } from './ui/panel'
import { Pressable } from './ui/pressable'
import { Textarea } from './ui/textarea'
import { Tooltip } from './ui/tooltip'

interface Target {
  frame: Frame
  selector: string
}

// A new selection mounts a fresh reader. With the same selector, a delayed
// render, font load or peer resize can change every value under the pointer.
function useHandoff({ frame, selector }: Target) {
  const [snapshot, setSnapshot] = useState<{ frame: Frame; info: HandoffInfo | null }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let latest = 0
    async function read() {
      const request = ++latest
      const shown = await frameShows(frame.id, frame.html)
      if (request !== latest) return
      const info = shown ? await inspectHandoff(frame.id, selector) : null
      if (request === latest) setSnapshot({ frame, info })
    }
    const off = onFrameChange(frame.id, () => void read())
    void read()
    return () => {
      latest++
      off()
    }
  }, [frame, selector, attempt])
  return {
    info: snapshot?.frame === frame ? snapshot.info : undefined,
    retry: () => {
      setSnapshot(undefined)
      setAttempt(attempt + 1)
    },
  }
}

function nameOf(info: HandoffInfo) {
  return info.tag + (info.id ? '#' + info.id : info.classes.map((name) => '.' + name).join(''))
}

function useCopy() {
  const [feedback, setFeedback] = useState<{ key: string; ok: true } | { key: string; ok: false; value: string }>()
  const request = useRef(0)
  useEffect(() => {
    if (!feedback?.ok) return
    const timer = window.setTimeout(() => setFeedback(undefined), 1600)
    return () => window.clearTimeout(timer)
  }, [feedback])
  async function copy(key: string, value: string) {
    const mine = ++request.current
    try {
      await navigator.clipboard.writeText(value)
      if (mine === request.current) setFeedback({ key, ok: true })
    } catch {
      if (mine === request.current) setFeedback({ key, ok: false, value })
    }
  }
  return { copy, feedback, dismiss: () => setFeedback(undefined) }
}

type Clipboard = ReturnType<typeof useCopy>

function Bounds({ frame, info, clipboard }: { frame: Frame; info: HandoffInfo; clipboard: Clipboard }) {
  const t = useT()
  const { x, y, width, height } = info.rect
  function dimension(label: string, value: number, position: string) {
    const px = formatDistance(value) + 'px'
    const action = t('inspector.copyValue', { name: label })
    return (
      <Pressable
        layout="inline"
        key={label}
        title={action}
        aria-label={action + ' · ' + px}
        onClick={() => void clipboard.copy(label, px)}
        className={cn(
          'justify-center whitespace-nowrap rounded-tag py-1 hover:bg-brand/10 hover:text-brand phone:min-h-9 phone:min-w-10',
          position,
          clipboard.feedback?.ok && clipboard.feedback.key === label && 'text-brand',
        )}
      >
        {formatDistance(value)}
      </Pressable>
    )
  }
  return (
    <div className="px-3.5 pb-3">
      <div className="mb-1.5 flex justify-between text-caption text-ink-soft">
        <span>{t('inspector.frameBounds')}</span>
        <span className="font-mono">px</span>
      </div>
      <div
        data-bounds=""
        className="grid grid-cols-[1fr_auto_1fr] items-center rounded-control border border-dashed border-line bg-sub font-mono text-caption text-ink-soft"
      >
        {dimension(t('inspector.sideTop'), y, 'col-start-2')}
        {dimension(t('inspector.sideLeft'), x, 'row-start-2')}
        <div className="col-start-2 row-start-2 flex min-w-20 items-center justify-center rounded-tag bg-brand/10 px-1 font-medium text-brand ring-1 ring-brand/40 phone:min-w-28">
          {dimension(t('inspector.width'), width, 'px-1')}
          <span aria-hidden>×</span>
          {dimension(t('inspector.height'), height, 'px-1')}
        </div>
        {dimension(t('inspector.sideRight'), frame.width - x - width, 'row-start-2')}
        {dimension(t('inspector.sideBottom'), frame.height - y - height, 'col-start-2 row-start-3')}
      </div>
    </div>
  )
}

function CssGroup({ title, rows, clipboard }: { title: string; rows: CssDeclaration[]; clipboard: Clipboard }) {
  const t = useT()
  if (!rows.length) return null
  // Opaque sRGB fits on one line as hex. Leave wide-gamut and alpha colors intact.
  const values = rows.map(({ property, value }) => ({
    property,
    value: property.endsWith('color') && value.startsWith('rgb(') ? (rgbToHex(value) ?? value) : value,
  }))
  const css = values.map(({ property, value }) => property + ': ' + value + ';').join('\n')
  const label = t('inspector.copyGroup', { name: title })
  const copied = clipboard.feedback?.ok && clipboard.feedback.key
  return (
    <section className="border-t border-line-soft px-2 py-2">
      <div className="flex items-center justify-between pl-1.5">
        <h3 className="text-body font-medium text-ink">{title}</h3>
        <Tooltip label={label} side="left">
          <IconButton
            title=""
            aria-label={label}
            size="sm"
            className="w-7 phone:size-10"
            onClick={() => void clipboard.copy(title, css)}
          >
            {copied === title ? <CheckIcon size="rail" className="text-brand" /> : <CopyIcon size="rail" />}
          </IconButton>
        </Tooltip>
      </div>
      {values.map(({ property, value }) => {
        const action = t('inspector.copyValue', { name: property })
        const swatch = property.endsWith('color') && CSS.supports('color', value)
        return (
          <Pressable
            key={property}
            title={action}
            aria-label={action + ' · ' + value}
            data-css-property={property}
            className="group flex min-h-7 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 rounded-row px-1.5 py-1 text-label hover:bg-sub focus-visible:bg-sub phone:min-h-10"
            onClick={() => void clipboard.copy(property, value)}
          >
            <span className={cn('flex items-center gap-1 text-ink-soft', copied === property && 'text-brand')}>
              {property}
            </span>
            <span className="ml-auto min-w-0 text-right font-mono text-caption text-ink group-hover:text-brand [overflow-wrap:anywhere]">
              {swatch && (
                <span
                  className="mr-1.5 inline-block size-3 rounded-tag align-middle shadow-ring"
                  style={{ backgroundColor: value }}
                />
              )}
              {value}
            </span>
          </Pressable>
        )
      })}
    </section>
  )
}

function Details({ frame, info }: { frame: Frame; info: HandoffInfo }) {
  const t = useT()
  const clipboard = useCopy()
  return (
    <>
      <PanelBody className="flex-auto">
        <Bounds frame={frame} info={info} clipboard={clipboard} />
        <CssGroup title={t('inspector.spacing')} rows={info.spacing} clipboard={clipboard} />
        <CssGroup title={t('inspector.sectionAppearance')} rows={info.appearance} clipboard={clipboard} />
        <CssGroup title={t('inspector.sectionText')} rows={info.typography} clipboard={clipboard} />
        <CssGroup title={t('inspector.sectionLayout')} rows={info.layout} clipboard={clipboard} />
      </PanelBody>
      {clipboard.feedback && !clipboard.feedback.ok ? (
        <div className="shrink-0 border-t border-line-soft px-3 py-2">
          <div className="mb-1 flex items-center justify-between gap-1">
            <span role="status" className="text-caption text-ink-soft">
              {t('inspector.copyManually')}
            </span>
            <PanelClose className="phone:size-10" onClick={clipboard.dismiss} />
          </div>
          <Textarea
            variant="well"
            readOnly
            aria-label={t('inspector.copyManually')}
            value={clipboard.feedback.value}
            className="h-14 px-2 py-1 font-mono desktop:text-label"
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      ) : (
        <div
          role="status"
          className="shrink-0 border-t border-line-soft px-3 py-2 text-center text-caption text-ink-soft"
        >
          {clipboard.feedback ? t('common.copied') : t('inspector.copyHint')}
        </div>
      )}
    </>
  )
}

function Layer({ frame, info }: { frame: Frame; info: HandoffInfo }) {
  const t = useT()
  const name = nameOf(info)
  const parent = info.parent
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate font-mono text-label font-medium" title={name}>
            {name}
          </span>
          {(frame.locked || info.locked) && (
            <LockIcon size="rail" aria-label={t('inspector.locked')} className="shrink-0 text-ink-soft" />
          )}
        </div>
        <span className="block truncate text-caption text-ink-soft">{frame.name}</span>
        {frame.approval && (
          <div className="mt-1 overflow-hidden empty:hidden">
            <FrameApprovalBadge frame={frame} />
          </div>
        )}
      </div>
      {parent && (
        <IconButton
          size="sm"
          className="phone:size-10"
          aria-label={t('inspector.selectParent')}
          onClick={() => useStore.getState().pickElement({ frameId: frame.id, selector: parent }, true)}
        >
          <ArrowUpIcon size="rail" />
        </IconButton>
      )}
    </div>
  )
}

function Reader({ frame, selector, mobile }: Target & { mobile?: { expanded: boolean; toggle: () => void } }) {
  const t = useT()
  const { info, retry } = useHandoff({ frame, selector })
  if (!info)
    return (
      <div className="flex items-center justify-between gap-1 px-3.5 py-4 text-label text-ink-soft">
        {info === undefined ? (
          t('inspector.readingElement')
        ) : (
          <>
            {t('inspector.inspectUnavailable')}
            <Button variant="link" onClick={retry}>
              {t('common.retry')}
            </Button>
          </>
        )}
        {mobile?.expanded && <PanelClose onClick={mobile.toggle} />}
      </div>
    )
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 px-3.5 py-3 phone:py-1.5 phone:pr-1.5">
        <Layer frame={frame} info={info} />
        {mobile && (
          <Button
            variant={mobile.expanded ? 'bare' : 'primary'}
            className="h-11"
            aria-expanded={mobile.expanded}
            onClick={mobile.toggle}
          >
            {mobile.expanded ? t('stage.done') : t('inspector.inspect')}
          </Button>
        )}
      </div>
      {(!mobile || mobile.expanded) && <Details frame={frame} info={info} />}
    </>
  )
}

export function HandoffPanel({
  selection,
  surface,
  style,
}: {
  selection: { frameId: string; selector: string } | null
  surface: PanelSurface
  style: CSSProperties
}) {
  const frame = useStore((s) => selection && s.canvas?.frames.find((f) => f.id === selection.frameId))
  const t = useT()
  return (
    <Panel
      surface={surface}
      style={style}
      aria-label={t('inspector.inspect')}
      data-handoff=""
      className={cn(
        'w-[244px]',
        surface === 'floating' ? 'top-2.5 max-h-[calc(100%-24px)] transition-[right] duration-150' : 'border-l',
      )}
    >
      <PanelHeader>
        <span className="flex items-center gap-2">
          <CodeIcon size="rail" />
          {t('inspector.inspect')}
        </span>
        <PanelClose onClick={() => useStore.getState().setTool('select')} />
      </PanelHeader>
      {frame && selection ? (
        <Reader key={frame.id + ':' + selection.selector} frame={frame} selector={selection.selector} />
      ) : (
        <div className="space-y-2 px-3.5 py-4 text-label text-ink-soft">
          <p className="text-ink">{t('inspector.inspectHint')}</p>
          <p>{t('inspector.measureHint', { key: ALT_KEY.replace('+', '') })}</p>
        </div>
      )}
    </Panel>
  )
}

export function MobileHandoff({
  frame,
  selector,
  expanded,
  toggle,
}: Target & { expanded: boolean; toggle: () => void }) {
  const t = useT()
  const root = useRef<HTMLElement>(null)
  useMobileDetail(root, frame.id, frame.html, selector, expanded)
  return (
    <section
      ref={root}
      aria-label={t('inspector.inspect')}
      data-handoff=""
      className={cn(
        'pointer-events-auto absolute inset-x-2 z-[36] mx-auto flex max-w-[410px] flex-col overflow-hidden rounded-panel bg-surface shadow-pop',
        expanded
          ? 'bottom-[calc(8px+env(safe-area-inset-bottom))] max-h-[min(60dvh,max(116px,calc(var(--app-height)-154px)))]'
          : 'bottom-[calc(64px+env(safe-area-inset-bottom))] data-above:bottom-auto data-above:top-[52px]',
      )}
    >
      <Reader key={frame.id + ':' + selector} frame={frame} selector={selector} mobile={{ expanded, toggle }} />
    </section>
  )
}
