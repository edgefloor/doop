import { useId, useRef, useState } from 'react'
import { nanoid } from 'nanoid'
import type { BrandApplication } from '../../../shared/tondoResources'
import { MAX_CANVAS_NAME } from '../../../shared/pages'
import type { TemplateSummary } from '../../../shared/tondoTemplates'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Disclosure } from '@/components/ui/collapsible'
import { Field } from '@/components/ui/field'
import { ArrowRightIcon, BookOpenIcon, FrameIcon, PageIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Modal, ModalActions, ModalLede, ModalTitle } from '@/components/ui/modal'
import { MetaLine } from '@/components/ui/tile'
import { errorMessage } from '@/lib/api'
import { openCanvasTab } from '@/lib/desktop'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/navigate'
import { instantiateTemplate } from '@/lib/tondoTemplates'
import { BrandPicker } from './BrandPicker'
import { TemplateCover } from './TemplateCover'
import { TemplateSelect } from './TemplateSelect'

export function TemplateDetail({
  versions,
  selected,
  workspaceId,
  onClose,
}: {
  versions: TemplateSummary[]
  selected: TemplateSummary
  workspaceId: string | null
  onClose: () => void
}) {
  const t = useT()
  const nameId = useId()
  const [item, setItem] = useState(selected)
  const [name, setName] = useState<string>()
  const [brand, setBrand] = useState<BrandApplication>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const request = useRef<{ payload: string; id: string } | null>(null)
  const canvasName = (name ?? item.name).trim()

  async function create() {
    if (busy || !canvasName) return
    setBusy(true)
    setError(undefined)
    try {
      const input = { template: { id: item.id, version: item.version }, name: canvasName, brand }
      // A lost response can mean the canvas already exists. Retry the same
      // request unless the user has changed what they want to create.
      const payload = JSON.stringify(input)
      if (request.current?.payload !== payload) request.current = { payload, id: nanoid() }
      const { canvasId } = await instantiateTemplate(workspaceId, { ...input, requestId: request.current.id })
      onClose()
      if (!openCanvasTab(canvasId, canvasName)) navigate('/c/' + canvasId)
    } catch (cause) {
      setError(errorMessage(cause, t('home.createCanvasFailed')))
      setBusy(false)
    }
  }

  return (
    <Modal
      size="xl"
      showClose={!busy}
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <ModalTitle className="pr-6 text-heading font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-title">
        {item.name}
      </ModalTitle>
      <ModalLede asChild>
        <MetaLine className="flex-wrap text-ink-soft">
          <span>{t(`templates.${item.visibility}`)}</span>
          {item.category && <span className="[overflow-wrap:anywhere]">{item.category}</span>}
          <span>{t('templates.revision', { version: item.version })}</span>
        </MetaLine>
      </ModalLede>
      <form
        className="mt-5 grid gap-5 sm:grid-cols-2 sm:gap-6"
        onSubmit={(event) => {
          event.preventDefault()
          void create()
        }}
      >
        <div className="flex min-w-0 flex-col gap-3">
          <div className="overflow-hidden rounded-card shadow-ring">
            <TemplateCover cover={item.cover} />
          </div>
          {item.description && (
            <p className="whitespace-pre-wrap text-copy text-ink-soft [overflow-wrap:anywhere]">{item.description}</p>
          )}
          {item.tags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {item.tags.map((tag) => (
                <Badge shape="pill" className="text-ink-soft" key={tag}>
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
        <div className="flex min-w-0 flex-col gap-4">
          <Field label={t('templates.version')} labelVariant="form">
            <TemplateSelect
              disabled={busy || versions.length < 2}
              label={t('templates.version')}
              value={String(item.version)}
              options={versions.map((v, index) => ({
                value: String(v.version),
                label: t(index === 0 ? 'templates.latest' : 'templates.revision', { version: v.version }),
              }))}
              onChange={(value) => {
                const next = versions.find((v) => String(v.version) === value)
                if (next) {
                  setItem(next)
                  setBrand(undefined)
                  setError(undefined)
                }
              }}
            />
          </Field>
          <div key={item.version} className="grid gap-3 rounded-card bg-sub p-3 xs:grid-cols-2">
            <ContentsList
              label={t('templates.pages', { count: item.pages.length })}
              names={item.pages}
              icon={PageIcon}
            />
            <ContentsList
              label={t('templates.frames', { count: item.frames.length })}
              names={item.frames}
              icon={FrameIcon}
            />
          </div>
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
            <Field label={t('templates.canvasName')} labelVariant="form" htmlFor={nameId}>
              <Input
                className="max-md:h-11"
                maxLength={MAX_CANVAS_NAME}
                id={nameId}
                variant="well"
                value={name ?? item.name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </Field>
            <BrandPicker workspaceId={workspaceId} defaultKit={item.brand} value={brand} onChange={setBrand} />
          </fieldset>
          {error && (
            <p role="alert" className="text-body text-accent-ink [overflow-wrap:anywhere]">
              {error}
            </p>
          )}
          <ModalActions className="mt-auto">
            <Button type="submit" variant="primary" size="lg" block disabled={busy || !canvasName}>
              {busy ? t('templates.creating') : t('templates.use')}
              <ArrowRightIcon />
            </Button>
          </ModalActions>
        </div>
      </form>
    </Modal>
  )
}

function ContentsList({ label, names, icon: Icon }: { label: string; names: string[]; icon: typeof FrameIcon }) {
  return (
    <Disclosure
      defaultOpen={names.length <= 3}
      className="min-w-0 text-body"
      triggerClassName="w-full gap-1.5 font-medium max-md:min-h-11"
      label={
        <>
          <Icon className="shrink-0" aria-hidden size="rail" />
          {label}
        </>
      }
    >
      <ul className="space-y-1.5 text-ink-soft [overflow-wrap:anywhere]">
        {names.map((name, i) => (
          <li key={i}>{name}</li>
        ))}
      </ul>
    </Disclosure>
  )
}
