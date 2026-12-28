import { useId, useState } from 'react'
import type { ResourceVisibility } from '../../../shared/tondoResources'
import { MAX_CANVAS_NAME } from '../../../shared/pages'
import type { TemplatePublish, TemplateSummary } from '../../../shared/tondoTemplates'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { ArrowRightIcon, CheckIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Modal, ModalActions, ModalLede, ModalTitle } from '@/components/ui/modal'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage } from '@/lib/api'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/navigate'
import { publishTemplate, templatesPath } from '@/lib/tondoTemplates'
import { BrandPicker } from './BrandPicker'
import { useTemplateCatalog } from './catalog'
import { CoverUpload } from './CoverUpload'
import { TemplateContents } from './TemplateContents'
import { TemplateSelect } from './TemplateSelect'

type Props = {
  workspaceId: string | null
  canvas: { id: string; name: string }
  onClose: () => void
}

export function TemplatePublisher({ workspaceId, canvas, onClose }: Props) {
  const t = useT()
  const { catalog, error, retry } = useTemplateCatalog(workspaceId)
  const [saved, setSaved] = useState<TemplateSummary>()
  const [busy, setBusy] = useState(false)
  const editable = catalog?.groups.flatMap(([latest]) => (latest?.canPublish ? [latest] : [])) ?? []

  if (saved) {
    return (
      <Modal onClose={onClose} size="sm">
        <ModalTitle className="flex items-center gap-2">
          <CheckIcon />
          {t('templates.published')}
        </ModalTitle>
        <ModalLede className="[overflow-wrap:anywhere]">
          {t('templates.saved', { name: saved.name, version: saved.version })}
        </ModalLede>
        <ModalActions>
          <Button onClick={onClose}>{t('common.close')}</Button>
          <Button
            variant="primary"
            onClick={() => {
              onClose()
              navigate(templatesPath(workspaceId))
            }}
          >
            {t('templates.view')}
            <ArrowRightIcon />
          </Button>
        </ModalActions>
      </Modal>
    )
  }

  return (
    <Modal
      size="xl"
      showClose={!busy}
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <ModalTitle>{t('templates.saveTemplate')}</ModalTitle>
      <ModalLede className="truncate">{canvas.name}</ModalLede>
      {error !== null ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2" role="alert">
          <span className="text-body text-accent-ink">{t('templates.loadFailed')}</span>
          <Button onClick={retry}>{t('common.retry')}</Button>
        </div>
      ) : !catalog ? (
        <p role="status" className="mt-4 text-body">
          {t('common.loading')}
        </p>
      ) : !catalog.scopes.length ? (
        <p role="alert" className="mt-4 text-body">
          {t('templates.noAccess')}
        </p>
      ) : (
        <PublishForm
          workspaceId={workspaceId}
          canvas={canvas}
          onClose={onClose}
          editable={editable}
          scopes={catalog.scopes}
          busy={busy}
          onBusy={setBusy}
          onSaved={setSaved}
        />
      )}
    </Modal>
  )
}

function PublishForm({
  workspaceId,
  canvas,
  onClose,
  editable,
  scopes,
  busy,
  onBusy,
  onSaved,
}: Props & {
  editable: TemplateSummary[]
  scopes: ResourceVisibility[]
  busy: boolean
  onBusy: (busy: boolean) => void
  onSaved: (item: TemplateSummary) => void
}) {
  const t = useT()
  const id = useId()
  // The target contributes metadata only. Switching it must not include
  // pages or frames the publisher has already excluded from this canvas.
  function draftFor(target?: TemplateSummary) {
    return {
      target,
      name: target?.name ?? canvas.name,
      visibility: target?.visibility ?? scopes[0]!,
      description: target?.description ?? '',
      category: target?.category ?? '',
      tags: target?.tags.join(', ') ?? '',
      lessonId: target?.lesson?.id ?? '',
      lessonVersion: target?.lesson?.version.toString() ?? '',
      brand: target?.brand,
      cover: target?.cover ?? null,
      coverFrameId: undefined as string | undefined,
    }
  }
  const [draft, setDraft] = useState(() => draftFor())
  const { target, name, visibility, description, category, tags, lessonId, lessonVersion, brand, cover } = draft
  function update(patch: Partial<typeof draft>) {
    setDraft((current) => ({ ...current, ...patch }))
  }
  const [selection, setSelection] = useState<TemplatePublish['selection']>()
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string>()
  const emptySelection = selection?.frameIds.length === 0
  const tagList = [
    ...new Set(
      tags
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ]
  const invalidTags = tagList.length > 30 || tagList.some((tag) => tag.length > 64)
  const canSave = !!selection && !invalidTags && !busy && !uploading && !!name.trim() && !emptySelection

  async function save() {
    if (!canSave) return
    const input: TemplatePublish = {
      canvasId: canvas.id,
      id: target?.id,
      name: name.trim(),
      visibility,
      description: description.trim(),
      category: category.trim(),
      tags: tagList,
      selection,
      brand,
      cover,
      lesson: lessonId.trim() ? { id: lessonId.trim(), version: Number(lessonVersion) } : undefined,
    }
    onBusy(true)
    setError(undefined)
    try {
      onSaved(await publishTemplate(workspaceId, input))
    } catch (cause) {
      setError(errorMessage(cause, t('templates.publishFailed')))
    } finally {
      onBusy(false)
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      {editable.length > 0 && (
        <div className="mt-4">
          <TemplateSelect
            label={t('templates.destination')}
            value={target ? 'version-' + target.id : 'new'}
            onChange={(value) => {
              setDraft(draftFor(editable.find((item) => 'version-' + item.id === value)))
              setError(undefined)
            }}
            disabled={busy || uploading}
            options={[
              { value: 'new', label: t('templates.new') },
              ...editable.map((item) => ({
                value: 'version-' + item.id,
                label: t('templates.update', {
                  name: item.name,
                  scope: t(`templates.${item.visibility}`),
                  version: item.version,
                }),
              })),
            ]}
          />
        </div>
      )}
      <fieldset disabled={busy} className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2 sm:gap-5">
        <div className="flex min-w-0 flex-col gap-3">
          <Field label={t('templates.title')} labelVariant="form" htmlFor={id + '-title'}>
            <Input
              required
              maxLength={MAX_CANVAS_NAME}
              variant="well"
              id={id + '-title'}
              value={name}
              onChange={(e) => update({ name: e.target.value })}
            />
          </Field>
          <Field label={t('templates.description')} labelVariant="form" htmlFor={id + '-description'}>
            <Textarea
              maxLength={2000}
              variant="well"
              rows={3}
              id={id + '-description'}
              value={description}
              onChange={(e) => update({ description: e.target.value })}
            />
          </Field>
          <Field label={t('templates.category')} labelVariant="form" htmlFor={id + '-category'}>
            <Input
              maxLength={100}
              variant="well"
              id={id + '-category'}
              value={category}
              onChange={(e) => update({ category: e.target.value })}
            />
          </Field>
          <Field label={t('templates.tags')} labelVariant="form" htmlFor={id + '-tags'}>
            <Input
              variant="well"
              id={id + '-tags'}
              value={tags}
              placeholder={t('templates.tagsHint')}
              onChange={(e) => update({ tags: e.target.value })}
            />
          </Field>
          {invalidTags && (
            <p role="alert" className="text-body text-accent-ink">
              {t('templates.tagLimit')}
            </p>
          )}
          <CoverUpload
            cover={cover}
            onChange={(cover) => update({ cover, coverFrameId: undefined })}
            busy={uploading}
            onBusy={setUploading}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <Field label={t('templates.scope')} labelVariant="form" hint={t(`templates.${visibility}Hint`)}>
            <TemplateSelect
              label={t('templates.scope')}
              value={visibility}
              disabled={!!target || scopes.length === 1}
              options={scopes.map((value) => ({ value, label: t(`templates.${value}`) }))}
              onChange={(value) => {
                const scope = scopes.find((s) => s === value)
                if (scope) update({ visibility: scope })
              }}
            />
          </Field>
          <TemplateContents
            busy={uploading}
            onBusy={setUploading}
            workspaceId={workspaceId}
            canvasId={canvas.id}
            selection={selection}
            onChange={(next) => {
              setSelection(next)
              if (draft.coverFrameId && !next?.frameIds.includes(draft.coverFrameId)) {
                update({ cover: null, coverFrameId: undefined })
              }
            }}
            onCover={(cover, coverFrameId) => update({ cover, coverFrameId })}
          />
          {emptySelection && (
            <p role="alert" className="text-body text-accent-ink">
              {t('templates.selectFrame')}
            </p>
          )}
          <BrandPicker
            workspaceId={workspaceId}
            visibility={visibility}
            value={brand}
            onChange={(brand) => update({ brand })}
          />
          <div className="grid grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)] items-end gap-3">
            <Field label={t('templates.lessonId')} labelVariant="form" htmlFor={id + '-lesson'}>
              <Input
                variant="well"
                id={id + '-lesson'}
                value={lessonId}
                maxLength={128}
                pattern={String.raw`[\w.:\-]{1,128}`}
                autoCapitalize="none"
                spellCheck={false}
                onChange={(e) => update({ lessonId: e.target.value })}
              />
            </Field>
            <Field label={t('templates.version')} labelVariant="form" htmlFor={id + '-version'}>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={2147483647}
                step={1}
                required
                disabled={!lessonId.trim()}
                variant="well"
                id={id + '-version'}
                value={lessonId.trim() ? lessonVersion : ''}
                onChange={(e) => update({ lessonVersion: e.target.value })}
              />
            </Field>
          </div>
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="mt-4 text-body text-accent-ink [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
      <ModalActions>
        <Button onClick={onClose} disabled={busy}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" className="min-h-10 whitespace-normal" disabled={!canSave} variant="primary">
          {busy ? t('templates.publishing') : target ? t('templates.publishVersion') : t('templates.publish')}
        </Button>
      </ModalActions>
    </form>
  )
}
