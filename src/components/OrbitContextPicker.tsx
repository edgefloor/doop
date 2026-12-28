import { useEffect, useState } from 'react'
import { MAX_ORBIT_REFERENCES, type OrbitInstructions, type OrbitReference } from '../../shared/orbitContext'
import type { FrameVersionInfo } from '../../shared/types'
import { api } from '@/lib/api'
import { versionReference } from '@/lib/orbitContext'
import { useStore } from '@/lib/store'
import { getLocale, useT } from '@/lib/i18n'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { ArrowLeftIcon, BookOpenIcon, ClockIcon, FrameIcon, ImageIcon, PaletteIcon, TextIcon } from './ui/icons'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { Note } from './ui/note'
import { SearchField } from './ui/search-field'
import { Textarea } from './ui/textarea'
import { imageFrame, referenceKey } from './OrbitSelection'

type InstructionScope = keyof OrbitInstructions

interface PickerProps {
  canvasId: string
  references: OrbitReference[]
  onChange: (references: OrbitReference[]) => void
  onInsert: (text: string) => void
  onClose: () => void
}

export function OrbitContextPicker({ canvasId, references, onChange, onInsert, onClose }: PickerProps) {
  const t = useT()
  const canvas = useStore((s) => s.canvas)
  const [query, setQuery] = useState('')
  const [history, setHistory] = useState<string>()
  const [editor, setEditor] = useState<InstructionScope | 'task'>()
  const [instructions, setInstructions] = useState<OrbitInstructions>()
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let active = true
    api
      .orbitInstructions(canvasId)
      .then((result) => active && setInstructions(result))
      .catch(() => active && setFailed(true))
    return () => {
      active = false
    }
  }, [canvasId])

  if (canvas?.id !== canvasId) return null
  const full = references.length >= MAX_ORBIT_REFERENCES
  const selected = new Set(references.map(referenceKey))
  function toggle(ref: OrbitReference, checked: boolean) {
    if (!checked) onChange(references.filter((item) => referenceKey(item) !== referenceKey(ref)))
    else if (!full && !selected.has(referenceKey(ref))) onChange([...references, ref])
  }
  function choice(ref: OrbitReference, label: string, icon: React.ReactNode, disabled = false) {
    const checked = selected.has(referenceKey(ref))
    return (
      <label className="relative flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-row px-2 text-body hover:bg-sub has-disabled:cursor-default has-disabled:opacity-50 phone:min-h-11">
        <Checkbox
          checked={checked}
          disabled={!checked && (disabled || full)}
          onChange={(e) => toggle(ref, e.target.checked)}
          boxClassName="size-4"
        />
        {icon}
        <span className="truncate" title={label}>
          {label}
        </span>
      </label>
    )
  }
  const names = {
    project: t('panels.orbitProject'),
    organization: t('panels.orbitOrganization'),
    task: t('panels.orbitTask'),
  }
  function sharedRow(scope: InstructionScope) {
    const item = instructions?.[scope]
    if (!item) return null
    return (
      <div className="flex items-center gap-1">
        {choice({ kind: scope }, names[scope], <BookOpenIcon size="rail" />, !item.text.trim())}
        <Button variant="bare" size="sm" onClick={() => setEditor(scope)}>
          {item.canEdit ? t('panels.memoryEdit') : t('common.details')}
        </Button>
      </div>
    )
  }
  const name = canvas.frames.find((f) => f.id === history)?.name
  const matches = (label: string) => label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  const frames = canvas.frames.filter((f) => !f.demo && matches(f.name))
  const guidelines = canvas.guidelines?.filter((g) => matches(g.title ?? '') || matches(g.name)) ?? []
  const brand = Boolean(canvas.guidelines?.length || canvas.tokens?.length) && matches(t('panels.orbitBrand'))
  return (
    <Modal
      size="sm"
      onClose={() => {
        if (!saving) onClose()
      }}
      showClose={!saving}
    >
      {(history || editor) && (
        <Button
          variant="bare"
          size="sm"
          className="mb-2"
          disabled={saving}
          onClick={() => {
            setHistory(undefined)
            setEditor(undefined)
          }}
        >
          <ArrowLeftIcon />
          {t('common.back')}
        </Button>
      )}
      <ModalTitle>
        {editor
          ? names[editor]
          : history
            ? t('panels.historyTitle', { name: name ?? history })
            : t('panels.orbitContext')}
      </ModalTitle>
      {editor ? (
        <InstructionEditor
          scope={editor}
          label={names[editor]}
          item={editor === 'task' ? undefined : instructions?.[editor]}
          saving={saving}
          onInsert={onInsert}
          onSave={async (scope, value) => {
            setSaving(true)
            try {
              const next = await api.saveOrbitInstructions(canvasId, scope, value, canvas.workspaceId ?? null)
              if (useStore.getState().canvas?.id !== canvasId) return
              setInstructions(next)
              if (!next[scope]?.text) toggle({ kind: scope }, false)
              setEditor(undefined)
            } finally {
              setSaving(false)
            }
          }}
        />
      ) : (
        <>
          <ModalLede>{t('panels.orbitContextHint')}</ModalLede>
          {full && <Note tone="error">{t('panels.orbitLimit', { count: MAX_ORBIT_REFERENCES })}</Note>}
          {history ? (
            name === undefined ? (
              <Note tone="error">{t('panels.orbitStale')}</Note>
            ) : (
              <Versions frameId={history} choice={choice} />
            )
          ) : (
            <>
              <div className="my-3 rounded-card bg-sub p-1">
                <Button
                  variant="bare"
                  size="sm"
                  className="min-h-9 w-full justify-start"
                  onClick={() => setEditor('task')}
                >
                  <TextIcon />
                  {names.task}
                </Button>
                {sharedRow('project')}
                {sharedRow('organization')}
                {failed && (
                  <Note className="px-2" tone="error">
                    {t('panels.orbitLoadFailed')}
                  </Note>
                )}
                {!instructions && !failed && <Note className="px-2">{t('common.loading')}</Note>}
              </div>
              <SearchField
                aria-label={t('panels.orbitSearch')}
                placeholder={t('panels.orbitSearch')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="mt-2 max-h-[34dvh] overflow-y-auto overscroll-contain">
                {brand && choice({ kind: 'brand' }, t('panels.orbitBrand'), <PaletteIcon size="rail" />)}
                {guidelines.map((guide) => (
                  <div key={guide.name}>
                    {choice(
                      { kind: 'guideline', name: guide.name },
                      guide.title || guide.name,
                      <BookOpenIcon size="rail" />,
                    )}
                  </div>
                ))}
                {frames.map((frame) => {
                  const image = imageFrame(frame.html)
                  const label = frame.name || t('panels.exportUntitled')
                  const title = t('panels.historyTitle', { name: label })
                  return (
                    <div key={frame.id} className="flex items-center">
                      {choice(
                        { kind: image ? 'image' : 'frame', frameId: frame.id },
                        label,
                        image ? <ImageIcon size="rail" /> : <FrameIcon size="rail" />,
                      )}
                      <Button
                        variant="bare"
                        size="icon"
                        title={title}
                        aria-label={title}
                        onClick={() => setHistory(frame.id)}
                      >
                        <ClockIcon />
                      </Button>
                    </div>
                  )
                })}
                {!brand && !frames.length && !guidelines.length && <Note>{t('panels.orbitNoMatches')}</Note>}
              </div>
            </>
          )}
          <ModalActions className="mt-3">
            <Button variant="primary" onClick={onClose}>
              {t('common.close')}
            </Button>
          </ModalActions>
        </>
      )}
    </Modal>
  )
}

function Versions({
  frameId,
  choice,
}: {
  frameId: string
  choice: (ref: OrbitReference, label: string, icon: React.ReactNode) => React.ReactNode
}) {
  const t = useT()
  const [versions, setVersions] = useState<FrameVersionInfo[]>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    api
      .frameVersions(frameId)
      .then((list) => active && setVersions(list))
      .catch(() => active && setFailed(true))
    return () => {
      active = false
    }
  }, [frameId])
  if (failed) return <Note tone="error">{t('panels.historyLoadFailed')}</Note>
  if (!versions) return <Note>{t('common.loading')}</Note>
  if (!versions.length) return <Note>{t('panels.historyEmpty')}</Note>
  return (
    <div className="mt-3 max-h-[45dvh] overflow-y-auto">
      {versions.map((v, index) => (
        <div key={v.id}>
          {choice(
            versionReference(frameId, v.id, 'v' + (versions.length - index)),
            'v' +
              (versions.length - index) +
              ' · ' +
              t('panels.memorySavedBy', {
                name: v.savedBy,
                date: new Date(v.savedAt).toLocaleString(getLocale()),
              }),
            <ClockIcon size="rail" />,
          )}
        </div>
      ))}
    </div>
  )
}

/** Inserting text is local. Only the explicitly shared action writes instructions. */
function InstructionEditor({
  scope,
  label,
  item,
  saving,
  onSave,
  onInsert,
}: {
  scope: InstructionScope | 'task'
  label: string
  item?: OrbitInstructions['project']
  saving: boolean
  onSave: (scope: InstructionScope, value: string) => Promise<void>
  onInsert: (text: string) => void
}) {
  const t = useT()
  const [text, setText] = useState(item?.text ?? '')
  const [failed, setFailed] = useState(false)
  const shared = scope !== 'task'
  const value = text.trim()
  const hint =
    scope === 'task'
      ? t('panels.orbitTaskHint')
      : scope === 'project'
        ? t('panels.orbitProjectHint')
        : t('panels.orbitOrgHint')
  return (
    <>
      <ModalLede>{hint}</ModalLede>
      <Textarea
        className="mt-3"
        aria-label={label}
        rows={6}
        maxLength={8000}
        variant="well"
        value={text}
        readOnly={shared && !item?.canEdit}
        disabled={saving}
        onChange={(e) => setText(e.target.value)}
      />
      {failed && <Note tone="error">{t('panels.memorySaveFailed')}</Note>}
      <ModalActions className="mt-3">
        {!shared && (
          <Button variant="primary" disabled={!value || saving} onClick={() => onInsert(value)}>
            {t('panels.orbitInsert')}
          </Button>
        )}
        {shared && item?.canEdit && (
          <>
            {item.text && value && (
              <Button variant="bare-danger" disabled={saving} onClick={() => setText('')}>
                {t('panels.orbitClear')}
              </Button>
            )}
            <Button
              variant={value ? 'primary' : 'danger'}
              disabled={saving || value === item.text}
              onClick={() => {
                setFailed(false)
                void onSave(scope, value).catch(() => setFailed(true))
              }}
            >
              {saving ? t('panels.memorySaving') : value ? t('panels.orbitSave') : t('panels.orbitDelete')}
            </Button>
          </>
        )}
      </ModalActions>
    </>
  )
}
