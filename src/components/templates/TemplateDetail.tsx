import { useEffect, useId, useRef, useState } from 'react'
import { nanoid } from 'nanoid'
import { MAX_CANVAS_NAME } from '../../../shared/pages'
import type { TemplateInstance, TemplatePreview, TemplateSummary } from '../../../shared/tondoTemplates'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Disclosure } from '@/components/ui/collapsible'
import { Field } from '@/components/ui/field'
import { ArrowRightIcon, BookOpenIcon, FullScreenIcon, LockIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Modal, ModalLede, ModalTitle } from '@/components/ui/modal'
import { Pressable } from '@/components/ui/pressable'
import { MetaLine } from '@/components/ui/tile'
import { ApiError, errorMessage } from '@/lib/api'
import { openCanvasTab } from '@/lib/desktop'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/navigate'
import { instantiateTemplate, previewTemplate } from '@/lib/tondoTemplates'
import { BrandPicker } from './BrandPicker'
import { TemplateCover } from './TemplateCover'
import { TemplateSelect } from './TemplateSelect'
import { TemplateSelection } from './TemplateSelection'

type Draft = Pick<TemplateInstance, 'selection' | 'brand'>
type Props = {
  versions: TemplateSummary[]
  selected: TemplateSummary
  initialSearch?: string
  workspaceId: string | null
  onClose: () => void
}

// Checkbox toggles can change insertion order without changing the copy.
function selectedIdsInOrder(inventory: { id: string }[], selected: string[]) {
  const ids = new Set(selected)
  return inventory.filter(({ id }) => ids.has(id)).map(({ id }) => id)
}

export function TemplateDetail({ versions, selected, initialSearch, workspaceId, onClose }: Props) {
  const t = useT()
  const nameId = useId()
  const [item, setItem] = useState(selected)
  const [name, setName] = useState<string>()
  const [brandReady, setBrandReady] = useState(!selected.brand)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // A published version has its own IDs, even if all the names are identical.
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const draft = drafts[item.version]
  const [preview, setPreview] = useState<TemplatePreview>()
  const [failure, setFailure] = useState<'unavailable' | 'contentsFailed'>()
  const [attempt, setAttempt] = useState(0)
  const requests = useRef(new Map<string, string>())
  const canvasName = (name ?? item.name).trim()

  useEffect(() => {
    const controller = new AbortController()
    previewTemplate(workspaceId, item, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setPreview(result)
      },
      (cause) => {
        if (controller.signal.aborted) return
        const denied = cause instanceof ApiError && [401, 403, 404].includes(cause.status)
        setFailure(denied ? 'unavailable' : 'contentsFailed')
      },
    )
    return () => controller.abort()
  }, [workspaceId, item, attempt])

  function update(patch: Draft) {
    setDrafts({ ...drafts, [item.version]: { ...draft, ...patch } })
    setError(undefined)
  }

  const selection =
    draft?.selection ??
    (preview && {
      pageIds: preview.pages.map((page) => page.id),
      frameIds: preview.frames.map((frame) => frame.id),
    })
  const partial =
    preview &&
    selection &&
    (selection.frameIds.length !== preview.frames.length || selection.pageIds.length !== preview.pages.length)
  const canCreate = brandReady && preview?.canCopy && !!selection?.frameIds.length && !!canvasName && !busy

  async function create() {
    if (!canCreate) return
    setBusy(true)
    setError(undefined)
    try {
      // Returning to the pinned kit and mode is the same request as leaving them untouched.
      const brand = draft?.brand
      const usesDefault =
        brand &&
        item.brand &&
        brand.mode === item.brand.mode &&
        brand.kit.id === item.brand.kit.id &&
        brand.kit.version === item.brand.kit.version
      const input = {
        template: { id: item.id, version: item.version },
        name: canvasName,
        brand: usesDefault ? undefined : brand,
        selection: partial
          ? {
              pageIds: selectedIdsInOrder(preview.pages, selection.pageIds),
              frameIds: selectedIdsInOrder(preview.frames, selection.frameIds),
            }
          : undefined,
      }
      // A lost response can mean the canvas already exists. Keep retry IDs
      // while comparing versions, but never reuse one for different contents.
      const payload = JSON.stringify(input)
      const requestId = requests.current.get(payload) ?? nanoid()
      requests.current.set(payload, requestId)
      const { canvasId } = await instantiateTemplate(workspaceId, { ...input, requestId })
      onClose()
      if (!openCanvasTab(canvasId, canvasName)) navigate('/c/' + canvasId)
    } catch (cause) {
      setError(errorMessage(cause, t('templates.copyUnconfirmed')))
      setBusy(false)
    }
  }

  return (
    <Modal
      size="xl"
      className="max-w-[min(864px,calc(100vw-24px))] p-0"
      showClose={!busy}
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <div className="flex flex-wrap items-center gap-2 pt-5 pr-12 pb-2 pl-5 sm:gap-6 sm:pb-4">
        <div className="min-w-0 flex-[1_1_11rem]">
          <ModalTitle className="text-heading font-semibold tracking-tight [overflow-wrap:anywhere] pr-0 sm:text-title">
            {item.name}
          </ModalTitle>
          <ModalLede asChild>
            <MetaLine className="text-ink-soft">
              <span>{t(`templates.${item.visibility}`)}</span>
              {item.category && <span className="min-w-0 [overflow-wrap:anywhere]">{item.category}</span>}
            </MetaLine>
          </ModalLede>
        </div>
        <div className="max-w-full">
          {versions.length > 1 ? (
            <TemplateSelect
              disabled={busy}
              label={t('templates.version')}
              value={String(item.version)}
              options={versions.map((v, index) => ({
                value: String(v.version),
                label: t(index === 0 ? 'templates.latest' : 'templates.revision', { version: v.version }),
              }))}
              onChange={(value) => {
                const next = versions.find((v) => String(v.version) === value)
                if (next && next !== item) {
                  setPreview(undefined)
                  setFailure(undefined)
                  setError(undefined)
                  setItem(next)
                }
              }}
            />
          ) : (
            <Badge tone="outline" className="w-fit">
              {t('templates.revision', { version: item.version })}
            </Badge>
          )}
        </div>
      </div>
      <div className="grid gap-2 px-5 pb-4 sm:pt-2 sm:pb-5 sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] sm:gap-6">
        <Overview key={item.version} item={item} />
        <div className="min-w-0">
          {failure ? (
            <div
              role="alert"
              className="flex min-h-32 flex-col items-center justify-center gap-3 rounded-card bg-sub p-4 text-center text-copy"
            >
              {t(`templates.${failure}`)}
              <Button
                onClick={() => {
                  setFailure(undefined)
                  setAttempt(attempt + 1)
                }}
              >
                {t('common.retry')}
              </Button>
            </div>
          ) : !preview || !selection ? (
            <p role="status" className="grid min-h-32 place-items-center rounded-card bg-sub text-copy text-ink-soft">
              {t('common.loading')}
            </p>
          ) : (
            <>
              <TemplateSelection
                key={item.version}
                source={preview}
                initialSearch={item === selected ? initialSearch : undefined}
                selection={selection}
                busy={busy}
                readOnly={!preview.canCopy}
                onChange={(selection) => update({ selection })}
              />
              {partial && selection.frameIds.length > 0 && (
                <p className="mt-2 text-label text-ink-soft">{t('templates.partialHint')}</p>
              )}
            </>
          )}
          <fieldset className="mt-3 min-w-0 empty:hidden" disabled={busy || !!failure || !preview?.canCopy}>
            <BrandPicker
              onReady={setBrandReady}
              workspaceId={workspaceId}
              defaultKit={item.brand}
              value={draft?.brand}
              onChange={(brand) => update({ brand })}
            />
          </fieldset>
        </div>
      </div>
      <form
        className="border-t border-line-soft px-5 py-4"
        onSubmit={(event) => {
          event.preventDefault()
          void create()
        }}
      >
        {preview && !preview.canCopy ? (
          <p role="alert" className="flex items-start gap-2 text-copy">
            <LockIcon className="shrink-0" />
            {t('templates.privateUnavailable')}
          </p>
        ) : (
          <>
            <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-end sm:gap-4">
              <Field className="flex-1" label={t('templates.canvasName')} labelVariant="form" htmlFor={nameId}>
                <Input
                  inputSize="lg"
                  maxLength={MAX_CANVAS_NAME}
                  id={nameId}
                  variant="well"
                  value={name ?? item.name}
                  onChange={(e) => {
                    setName(e.target.value)
                    setError(undefined)
                  }}
                  required
                />
              </Field>
              <Button type="submit" variant="primary" size="lg" className="whitespace-normal" disabled={!canCreate}>
                {busy ? t('templates.creating') : error ? t('common.retry') : t('templates.use')}
                <ArrowRightIcon />
              </Button>
            </fieldset>
            {error ? (
              <p role="alert" className="mt-2 text-body text-accent-ink [overflow-wrap:anywhere]">
                {error}
              </p>
            ) : (
              <p role="status" className="mt-2 flex items-start gap-1.5 text-label text-ink-soft">
                <LockIcon aria-hidden size={14} className="mt-px shrink-0" />
                {selection?.frameIds.length === 0 ? t('templates.selectFrame') : t('templates.privateHint')}
              </p>
            )}
          </>
        )}
      </form>
    </Modal>
  )
}

function Overview({ item }: { item: TemplateSummary }) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const details = (
    <div className="flex min-w-0 flex-col gap-3">
      {item.description && (
        <p className="max-h-28 overflow-auto whitespace-pre-wrap text-copy text-ink-soft [overflow-wrap:anywhere]">
          {item.description}
        </p>
      )}
      {item.tags.length > 0 && (
        <div className="flex max-h-16 flex-wrap gap-1 overflow-auto">
          {item.tags.map((tag) => (
            <Badge shape="pill" className="text-ink-soft" key={tag} title={tag}>
              {tag}
            </Badge>
          ))}
        </div>
      )}
      {item.lesson && (
        <p className="flex items-center gap-2 text-body text-ink-soft [overflow-wrap:anywhere]">
          <BookOpenIcon aria-hidden className="shrink-0" />
          {t('templates.lesson', { id: item.lesson.id, version: item.lesson.version })}
        </p>
      )}
    </div>
  )
  return (
    <div className="flex min-w-0 items-center gap-3 sm:flex-col sm:items-stretch max-sm:empty:hidden">
      {item.cover ? (
        <Pressable
          className="group relative shrink-0 overflow-hidden rounded-card shadow-ring max-sm:w-24"
          aria-label={t('templates.enlarge')}
          onClick={() => setExpanded(true)}
        >
          <TemplateCover cover={item.cover} />
          <span className="absolute right-1 bottom-1 grid size-6 sm:right-2 sm:bottom-2 sm:size-8 place-items-center rounded-row bg-surface/90 text-ink shadow-ring">
            <FullScreenIcon size={16} />
          </span>
        </Pressable>
      ) : (
        <div className="overflow-hidden rounded-card shadow-ring max-sm:hidden">
          <TemplateCover cover={null} pages={item.pages} />
        </div>
      )}
      {expanded && item.cover && (
        <Modal size="xl" onClose={() => setExpanded(false)} className="max-w-[min(960px,calc(100vw-24px))]">
          <ModalTitle className="truncate">{item.name}</ModalTitle>
          <ModalLede className="sr-only">{t('templates.revision', { version: item.version })}</ModalLede>
          <img src={item.cover} alt={item.name} className="mx-auto mt-3 max-h-[70dvh] object-contain" />
        </Modal>
      )}
      {(item.description || item.tags.length > 0 || item.lesson) && (
        <>
          <div className="max-sm:hidden">{details}</div>
          <Disclosure
            className="min-w-0 flex-1 text-body sm:hidden"
            triggerClassName="min-h-10 font-medium"
            label={t('common.details')}
          >
            {details}
          </Disclosure>
        </>
      )}
    </div>
  )
}
