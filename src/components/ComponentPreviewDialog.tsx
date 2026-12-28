import { useRef, useState } from 'react'
import { choiceDefault, isDeleted, isHollow, type WireComponentDef } from '../../shared/components'
import { api } from '../lib/api'
import { trackComponentInteraction } from '../lib/componentEvents'
import { matchingChoices } from '../lib/componentSearch'
import { placeComponent } from '../lib/components'
import { useT } from '../lib/i18n'
import { isLayerLocked, linkedLayers, takesLayers } from '../lib/layerTargets'
import { elementExportTarget } from '../lib/layers'
import { usePageFramesIgnoringBoxes } from '../lib/pages'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { CardPreview } from './ComponentThumb'
import { Button } from './ui/button'
import { ComponentIcon, InstanceIcon } from './ui/icons'
import { Modal, ModalLede, ModalTitle } from './ui/modal'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { Switch } from './ui/switch'
import { ToggleChipGroup, ToggleChipItem } from './ui/toggle-chip'

/** Only differences from the main travel with a placement. In particular,
 * trying a choice and putting it back must not pin today's default. */
function overrides(def: WireComponentDef, values: Record<string, string>) {
  return Object.fromEntries(
    def.props.flatMap((prop) => {
      const value = values[prop.name]
      const fallback = choiceDefault(prop, value)
      return fallback !== undefined && value !== undefined && value !== fallback ? [[prop.name, value]] : []
    }),
  )
}

export function ComponentPreviewDialog({
  canvasId,
  initial,
  query,
  stamp,
  onClose,
}: {
  canvasId: string
  initial: WireComponentDef
  query: string
  stamp: string
  onClose: (placed: boolean) => void
}) {
  const t = useT()
  const opener = useRef<HTMLElement | null>(null)
  const canEdit = useStore(canEditOpenCanvas)
  const current = useStore((s) => s.canvas?.components?.find((item) => item.id === initial.id))
  const frames = usePageFramesIgnoringBoxes()
  const [picked] = useState(() => {
    const { selectedId, selectedElement } = useStore.getState()
    const frame = frames.find((item) => item.id === selectedId)
    const target = frame && selectedElement?.frameId === frame.id ? selectedElement.selector : undefined
    const layer = frame && target ? elementExportTarget(frame, target).name : undefined
    return { frame, target, layer }
  })
  const [destination, setDestination] = useState(picked.target ? 'after:' : (picked.frame?.id ?? 'new:'))
  const [def, setDef] = useState(initial)
  const [props, setProps] = useState(() => matchingChoices(initial, query))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [ready, setReady] = useState<string>()
  const key = JSON.stringify([def.id, def.rev, stamp, props, retry])
  const missing = !current || isDeleted(current) || isHollow(current)
  const stale = current?.rev !== def.rev
  const choices = def.props.filter((prop) => choiceDefault(prop, undefined) !== undefined)
  const after = destination === 'after:'
  const target = after ? picked.target : undefined
  const frame = frames.find((item) => item.id === (after ? picked.frame?.id : destination))
  const blocked =
    destination === 'new:'
      ? null
      : !frame || (after && picked.frame?.html !== frame.html)
        ? t('actions.frameChanged')
        : !takesLayers(frame, true) || (target && isLayerLocked(frame, target))
          ? t('components.locked')
          : target && linkedLayers(frame, [target]) === 'internal'
            ? t('components.detachFirst')
            : null
  const change = (name: string, value: string) => {
    setProps(overrides(def, { ...props, [name]: value }))
    setReady(undefined)
    setFailed(false)
  }
  const insert = async () => {
    if (busy || !canEdit || stale || missing || blocked || ready !== key) return
    setBusy(true)
    trackComponentInteraction('insert_instance')
    const placed = await placeComponent(def, { frame: frame ?? null, target, props })
    setBusy(false)
    if (placed) onClose(true)
    else setFailed(true)
  }

  return (
    <Modal
      onClose={() => !busy && onClose(false)}
      size="sm"
      className="flex flex-col gap-4 overflow-hidden"
      showClose={!busy}
      onEscapeKeyDown={(event) => event.stopPropagation()}
      onOpenAutoFocus={() => {
        if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
      }}
      onCloseAutoFocus={(event) => {
        if (!opener.current?.isConnected) return
        event.preventDefault()
        opener.current.focus({ preventScroll: true })
      }}
      data-component-preview
    >
      <div className="-m-1 min-h-0 overflow-y-auto overscroll-contain p-1">
        <ModalTitle className="flex items-start gap-2 wrap-anywhere">
          <ComponentIcon className="mt-0.5 shrink-0 text-brand" />
          {def.name}
        </ModalTitle>
        <ModalLede className={def.description ? 'line-clamp-3 wrap-anywhere' : 'sr-only'}>
          {def.description || t('components.previewTitle', { name: def.name })}
        </ModalLede>
        <div className="relative mt-4 h-[190px] overflow-hidden rounded-card bg-surface shadow-ring">
          {missing || stale ? (
            <div
              role="status"
              className="flex h-full flex-col items-center justify-center gap-3 p-5 text-center text-copy"
            >
              {missing ? t('components.previewUnavailable') : t('components.previewChanged')}
              {!missing && (
                <Button
                  size="sm"
                  onClick={() => {
                    setDef(current)
                    setProps(overrides(current, props))
                    setFailed(false)
                  }}
                >
                  {t('components.refreshPreview')}
                </Button>
              )}
            </div>
          ) : (
            <CardPreview
              key={key}
              sheetKey={key}
              height={190}
              title={t('components.previewTitle', { name: def.name })}
              load={() => api.componentVariant(canvasId, def, props)}
              onReady={setReady}
              onRetry={() => setRetry(retry + 1)}
            />
          )}
        </div>
        {choices.length > 0 && !missing && !stale && (
          <fieldset disabled={busy} className="mt-4 flex min-w-0 flex-col gap-3">
            {choices.map((prop) => (
              <div key={prop.name} className="flex flex-wrap items-center justify-between gap-2 text-body">
                <span className="font-medium wrap-anywhere">{prop.name}</span>
                {prop.type === 'boolean' ? (
                  <Switch
                    aria-label={prop.name}
                    checked={(props[prop.name] ?? prop.default) === 'true'}
                    onCheckedChange={(checked) => change(prop.name, String(checked))}
                  />
                ) : (
                  <ToggleChipGroup
                    aria-label={prop.name}
                    className="gap-1.5"
                    value={props[prop.name] ?? prop.default ?? ''}
                    onValueChange={(value) => change(prop.name, value)}
                  >
                    {prop.options?.map((option) => (
                      <ToggleChipItem
                        key={option}
                        size="sm"
                        value={option}
                        className="min-h-8 max-w-full wrap-anywhere"
                      >
                        {option}
                      </ToggleChipItem>
                    ))}
                  </ToggleChipGroup>
                )}
              </div>
            ))}
          </fieldset>
        )}
      </div>
      {canEdit && !missing && !stale && (
        <footer className="flex shrink-0 flex-col gap-2 border-t border-line-soft pt-3">
          <span className="text-label text-ink-soft">{t('components.insertInto')}</span>
          <div className="flex gap-2 max-xs:flex-col">
            <Select
              value={destination}
              disabled={busy}
              onValueChange={(value) => {
                setDestination(value)
                setFailed(false)
              }}
            >
              <SelectTrigger aria-label={t('components.insertInto')} className="w-full flex-1 max-xs:flex-none">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-w-[min(420px,calc(100vw-32px))] wrap-anywhere">
                {picked.frame && picked.layer && (
                  <SelectItem value="after:">
                    {t('components.afterLayer', {
                      frame: picked.frame.name,
                      layer: picked.layer,
                    })}
                  </SelectItem>
                )}
                {frames.map((item) => (
                  <SelectItem key={item.id} value={item.id} disabled={!takesLayers(item, true)}>
                    {item.name}
                  </SelectItem>
                ))}
                <SelectItem value="new:">{t('components.newFrame')}</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="primary" disabled={busy || !!blocked || ready !== key} onClick={() => void insert()}>
              <InstanceIcon size="rail" aria-hidden />
              {t('components.insertInstance')}
            </Button>
          </div>
          {(blocked || failed) && (
            <p role="alert" className="text-label text-accent-ink">
              {blocked || t('components.placeFailed')}
            </p>
          )}
        </footer>
      )}
    </Modal>
  )
}
