import { useState } from 'react'
import { ConfirmDialog } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Card, CardTitle } from '@/components/ui/card'
import { DashTitle } from '@/components/ui/dash'
import { Field } from '@/components/ui/field'
import { IconButton } from '@/components/ui/icon-button'
import { PlusIcon, TrashIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Modal, ModalTitle } from '@/components/ui/modal'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, req } from '@/lib/api'
import { useT } from '@/lib/i18n'
import {
  learnApi,
  type LearnDashboard,
  type LearnDraft,
  type LearnEntry,
  type LearnSave,
  type LearnScope,
} from '../../../shared/learn'
import { LessonBrief } from './LessonBrief'
import { useLearn } from './locale'
import { Resources } from './Resources'

function blankDraft(scope: LearnScope): LearnDraft {
  return {
    slug: '',
    scope,
    title: '',
    summary: '',
    course: '',
    courseOrder: 1,
    module: '',
    moduleOrder: 1,
    lessonOrder: 1,
    whopUrl: '',
    model: '',
    effort: '',
    settings: '',
    date: '',
    assets: [],
    prompts: [],
    expectedElements: [],
    references: [],
    criteria: [],
    template: null,
    brand: null,
  }
}

const lists = ['assets', 'references', 'prompts', 'expectedElements', 'criteria'] as const
type ListField = (typeof lists)[number]

function ListEditor({
  name,
  values,
  onChange,
}: {
  name: ListField
  values: string[]
  onChange: (next: string[]) => void
}) {
  const labels = useLearn()
  const t = useT()
  const url = name === 'assets' || name === 'references'
  const items = values.length ? values : ['']
  return (
    <section className="space-y-2">
      <CardTitle>{labels[name]}</CardTitle>
      {items.map((value, i) => {
        const field = {
          'aria-label': labels[name] + ' ' + (i + 1),
          value,
          onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
            onChange(items.map((item, j) => (i === j ? e.target.value : item))),
        }
        return (
          <div key={i} className="flex items-start gap-2">
            {url ? (
              <Input
                {...field}
                type="url"
                variant="well"
                maxLength={2048}
                placeholder="https://"
                className="max-md:h-11"
              />
            ) : (
              <Textarea
                {...field}
                variant="well"
                maxLength={name === 'prompts' ? 32000 : 4000}
                rows={name === 'prompts' ? 6 : 2}
                className="resize-y desktop:leading-relaxed"
              />
            )}
            {items.length > 1 && (
              <IconButton
                variant="danger"
                className="max-md:size-11"
                aria-label={t('common.delete') + ' · ' + field['aria-label']}
                onClick={() => onChange(items.filter((_, j) => i !== j))}
              >
                <TrashIcon />
              </IconButton>
            )}
          </div>
        )
      })}
      {items.length < (name === 'prompts' ? 50 : 100) && (
        <Button
          size="sm"
          className="max-md:min-h-11"
          aria-label={labels.add + ' · ' + labels[name]}
          onClick={() => onChange([...items, ''])}
        >
          <PlusIcon />
          {labels.add}
        </Button>
      )}
    </section>
  )
}

type EditorProps = {
  entry: LearnEntry | null
  dashboard: LearnDashboard
  initialScope: LearnScope
  entries: LearnEntry[]
  onSaved: (entry: LearnEntry, published: boolean) => void
  onCancel: () => void
}

export function LessonEditor({ entry, dashboard, initialScope, entries, onSaved, onCancel }: EditorProps) {
  const labels = useLearn()
  const t = useT()
  const [draft, setDraft] = useState(() => entry?.draft ?? blankDraft(initialScope))
  const [error, setError] = useState('')
  const [preview, setPreview] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const { scopes, workspaces, providers } = dashboard
  const [workspaceId, setWorkspaceId] = useState(
    entry?.workspaceId ?? (workspaces.length === 1 ? workspaces[0]!.id : ''),
  )
  const chooseWorkspace = !entry && draft.scope === 'organization' && workspaces.length > 1
  const workspace = draft.scope === 'organization' ? workspaces.find((item) => item.id === workspaceId) : null
  const target = workspace?.name ?? labels[draft.scope]
  const update = (patch: Partial<LearnDraft>) => {
    setError('')
    setDraft((current) => ({ ...current, ...patch }))
  }

  const content = { ...draft }
  // Preserve whitespace inside prompts, including blank lines and indentation.
  for (const key of lists) content[key] = draft[key].filter((value) => value.trim())

  async function save(publish: boolean) {
    if (busy || (draft.scope === 'organization' && !workspace)) return
    if (!entry && entries.some((item) => item.draft.slug === draft.slug)) {
      setError(labels.duplicate)
      return
    }
    setBusy(true)
    setError('')
    try {
      const body: LearnSave = { draft: content, publish }
      // A different tab may have switched organizations since this form opened.
      const url = workspace
        ? learnApi.instructor + '?workspaceId=' + encodeURIComponent(workspace.id)
        : learnApi.instructor
      const saved = await req<LearnEntry>(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tondo': '1' },
        body: JSON.stringify(body),
      })
      onSaved(saved, publish)
    } catch (err) {
      setError(err instanceof ApiError && typeof err.body.error === 'string' ? err.body.error : labels.saveError)
    } finally {
      setBusy(false)
    }
  }

  function field(
    key: 'title' | 'summary' | 'course' | 'module' | 'model' | 'date' | 'effort' | 'settings' | 'whopUrl',
  ) {
    const props = {
      id: key,
      value: draft[key],
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => update({ [key]: e.target.value }),
    }
    return (
      <Field label={labels[key]} labelVariant="form" htmlFor={key}>
        {key === 'summary' || key === 'settings' ? (
          <Textarea {...props} variant="well" rows={3} className="resize-y" maxLength={4000} />
        ) : (
          <Input
            {...props}
            variant="well"
            className="max-md:h-11"
            type={key === 'date' ? 'date' : key === 'whopUrl' ? 'url' : 'text'}
            maxLength={key === 'whopUrl' ? 2048 : 200}
          />
        )}
      </Field>
    )
  }
  function position(key: 'courseOrder' | 'moduleOrder' | 'lessonOrder') {
    return (
      <Field label={labels[key]} labelVariant="form" htmlFor={key}>
        <Input
          variant="well"
          id={key}
          type="number"
          inputMode="numeric"
          min={0}
          max={1000000}
          className="max-md:h-11"
          defaultValue={draft[key]}
          required
          onChange={(event) => update({ [key]: event.target.valueAsNumber })}
        />
      </Field>
    )
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        void save(false)
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <DashTitle className="font-semibold tracking-tight md:text-workspace">
          {entry ? labels.edit : labels.newLesson}
        </DashTitle>
        <Button className="max-md:min-h-11" variant="bare" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <Card className="space-y-4 p-4 sm:p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={labels.slug} labelVariant="form" htmlFor="slug" hint={labels.slugHint}>
              <Input
                required
                id="slug"
                className="max-md:h-11"
                variant="well"
                maxLength={100}
                readOnly={!!entry}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                pattern="(?!instructor$)[a-z0-9]+(-[a-z0-9]+)*"
                value={draft.slug}
                onChange={(event) => update({ slug: event.target.value })}
              />
            </Field>
            <Field label={labels.scope} labelVariant="form">
              {entry || scopes.length === 1 ? (
                <p className="py-2">{target}</p>
              ) : (
                <Select
                  value={draft.scope}
                  onValueChange={(scope) => {
                    if (scope === 'organization' || scope === 'platform') update({ scope, brand: null, template: null })
                  }}
                >
                  <SelectTrigger aria-label={labels.scope} className="w-full max-md:h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {scopes.map((scope) => (
                      <SelectItem key={scope} value={scope}>
                        {scope === 'organization'
                          ? ((workspaces.length === 1 ? workspaces[0]?.name : null) ?? labels.organization)
                          : labels.platform}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
          </div>
          {chooseWorkspace && (
            <Field label={t('home.workspacesEyebrow')} labelVariant="form">
              <Select value={workspaceId} onValueChange={setWorkspaceId} required>
                <SelectTrigger aria-label={t('home.workspacesEyebrow')} className="w-full max-md:h-11">
                  <SelectValue placeholder={t('home.workspaceNameAria')} />
                </SelectTrigger>
                <SelectContent>
                  {workspaces.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
          {field('title')}
          {field('summary')}
          <div className="grid gap-4 sm:grid-cols-2">
            {field('course')}
            {field('module')}
          </div>
          <p className="text-label text-ink-soft">{labels.orderHint}</p>
          <div className="grid gap-3 xs:grid-cols-3">
            {position('courseOrder')}
            {position('moduleOrder')}
            {position('lessonOrder')}
          </div>
          {field('whopUrl')}
        </Card>
        <Card className="space-y-4 p-4 sm:p-5">
          <CardTitle>{labels.setup}</CardTitle>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(150px,1fr)]">
            {field('model')}
            {field('effort')}
            {field('date')}
          </div>
          {field('settings')}
          <div className="grid gap-4 empty:hidden sm:grid-cols-2">
            <Resources providers={providers} draft={draft} update={update} />
          </div>
        </Card>
        <Card className="space-y-5 divide-y divide-line-soft p-4 sm:p-5 [&>section:not(:last-child)]:pb-5">
          {lists.map((name) => (
            <ListEditor key={name} name={name} values={draft[name]} onChange={(values) => update({ [name]: values })} />
          ))}
        </Card>
      </fieldset>
      <Card className="sticky bottom-0 z-10 space-y-2 p-3 shadow-float max-md:pb-[calc(12px+env(safe-area-inset-bottom))]">
        {error && (
          <Callout role="alert" tone="error">
            {error}
          </Callout>
        )}
        <div className="flex flex-wrap justify-end gap-2 max-xs:[&>button]:flex-1 max-xs:[&>button]:whitespace-normal">
          <Button
            className="mr-auto max-md:min-h-11 max-xs:basis-full"
            disabled={busy}
            onClick={() => setPreview(true)}
          >
            {labels.preview}
          </Button>
          <Button type="submit" className="max-md:min-h-11" disabled={busy || (chooseWorkspace && !workspace)}>
            {labels.saveDraft}
          </Button>
          <Button
            variant="primary"
            className="max-md:min-h-11"
            disabled={busy || (chooseWorkspace && !workspace)}
            onClick={(event) => {
              if (!event.currentTarget.form?.reportValidity()) return
              if (
                ![draft.title, draft.course, draft.module, draft.model, draft.effort, draft.date].every((value) =>
                  value.trim(),
                ) ||
                !content.prompts.length ||
                !content.expectedElements.length ||
                !content.criteria.length
              ) {
                setError(labels.required)
                return
              }
              setConfirm(true)
            }}
          >
            {labels.publish} v{(entry?.publishedVersion ?? 0) + 1}
          </Button>
        </div>
      </Card>
      {preview && (
        <Modal size="xl" onClose={() => setPreview(false)} className="[overflow-wrap:anywhere]">
          <ModalTitle className="mb-5">{labels.preview}</ModalTitle>
          <LessonBrief lesson={content} />
        </Modal>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={labels.publish + ' · ' + target}
        description={labels.immutable}
        confirmLabel={labels.publish}
        onConfirm={() => void save(true)}
      />
    </form>
  )
}
