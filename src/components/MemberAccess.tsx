import { useEffect, useRef, useState } from 'react'
import { higherRole, roleAllows, type CanvasRole, type LinkAccess } from '../../shared/canvasRole'
import { ApiError, type CanvasMember } from '../lib/api'
import { useT, type PlainMessageKey } from '../lib/i18n'
import { Avatar } from './ui/avatar'
import { Button } from './ui/button'
import { BuildingIcon, FolderIcon, LinkIcon } from './ui/icons'
import { Note } from './ui/note'
import { MenuButton } from './ui/menu-button'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Segmented, SegmentedItem } from './ui/segmented'

export const ROLE_LABELS: Record<CanvasRole, PlainMessageKey> = {
  view: 'panels.shareCanView',
  comment: 'panels.shareCanComment',
  edit: 'panels.shareCanEdit',
}

const CHOICES = [
  ['none', 'panels.shareNoDirect'],
  ['view', 'panels.shareAccessView'],
  ['comment', 'panels.shareAccessComment'],
  ['edit', 'panels.shareAccessEdit'],
] as const

const SOURCES = {
  workspace: { icon: BuildingIcon, name: 'panels.shareWorkspace', via: 'panels.shareViaWorkspace' },
  folder: { icon: FolderIcon, name: 'panels.shareFolder', via: 'panels.shareViaFolder' },
  link: { icon: LinkIcon, name: 'panels.shareLink', via: 'panels.shareViaLink' },
} as const

type Grant = { source: keyof typeof SOURCES; role: CanvasRole }

function AccessSource({ source, role }: Grant) {
  const t = useT()
  const { icon: Icon, name } = SOURCES[source]
  return (
    <div className="flex items-center gap-2 text-label text-ink-soft">
      <Icon size="rail" aria-hidden />
      <span className="flex-1">{t(name)}</span>
      <span>{t(ROLE_LABELS[role])}</span>
    </div>
  )
}

function byLink(link: LinkAccess): Grant | null {
  return link !== 'none' ? { source: 'link', role: link } : null
}

function strongestOther(inherited: CanvasMember['inherited'], link: Grant | null) {
  return link && !roleAllows(inherited?.role, link.role) ? link : inherited
}

export type MemberChange = { person: CanvasMember; role: CanvasRole | null }

export function SavedAccess({ change, link }: { change: MemberChange; link: LinkAccess }) {
  const t = useT()
  const { person, role } = change
  const remaining = strongestOther(person.inherited, byLink(link))
  const detail =
    person.inherited === undefined && link !== 'edit'
      ? t('panels.shareOtherAccess')
      : remaining && `${t(ROLE_LABELS[remaining.role])} · ${t(SOURCES[remaining.source].via)}`
  const receipt = useRef<HTMLDivElement>(null)
  // After removal the trigger no longer exists for the popover to restore focus to.
  useEffect(() => {
    if (!role) receipt.current?.focus()
  }, [role])
  return (
    <div
      ref={receipt}
      tabIndex={-1}
      role="status"
      className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 outline-none"
    >
      <Note tone="success" className="wrap-anywhere">
        {role
          ? t('panels.shareRoleSaved', { name: person.name, role: t(ROLE_LABELS[role]) })
          : t('panels.shareRemoved', { name: person.name })}
      </Note>
      {!role && detail && <span className="text-label text-ink-soft">{detail}</span>}
    </div>
  )
}

type MemberAccessProps = {
  person: CanvasMember
  link: LinkAccess
  busy: boolean
  onOpen: () => void
  onSave: (role: CanvasRole | null) => Promise<void>
  onRefresh: () => void
}

/* The trigger reports what the person can do. Only their direct grant is editable.
   Only preview the result when the server also disclosed inheritance. */
export function MemberAccess({ person, link, busy, onOpen, onSave, onRefresh }: MemberAccessProps) {
  const t = useT()
  const direct = person.role ?? 'edit'
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<CanvasRole | null>(direct)
  const [failed, setFailed] = useState<'save' | 'stale'>()
  const inherited = person.inherited
  const linkGrant = byLink(link)
  const other = strongestOther(inherited, linkGrant)
  const known = inherited !== undefined
  const stronger = other && !roleAllows(direct, other.role) ? other : null
  const via = stronger ? t(SOURCES[stronger.source].via) : !known ? t('panels.shareDirect') : undefined
  const label = t(ROLE_LABELS[stronger?.role ?? direct])
  const result = higherRole(draft, other?.role)
  const changed = draft !== direct
  const outcome = !changed
    ? t('panels.shareCurrent')
    : draft
      ? t('panels.shareAfterSave')
      : t('panels.shareAfterRemoval')
  const action = draft ? t('common.save') : t('panels.shareRemoveDirect')
  const failure = draft ? t('panels.shareRoleFailed') : t('panels.shareRemoveFailed')

  async function save() {
    try {
      await onSave(draft)
      setOpen(false)
    } catch (error) {
      setFailed(error instanceof ApiError && (error.status === 403 || error.status === 404) ? 'stale' : 'save')
    }
  }

  return (
    <Popover
      modal
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        if (next) onOpen()
        setDraft(direct)
        setFailed(undefined)
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <MenuButton
          variant="quiet"
          className="h-10"
          disabled={busy && !open}
          aria-label={[t('panels.shareRoleAria', { name: person.name }), label, via].filter(Boolean).join(' · ')}
        >
          <span className="flex flex-col items-end">
            <span className="font-medium text-ink">{label}</span>
            {via && <span className="text-caption">{via}</span>}
          </span>
        </MenuButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[min(340px,calc(100vw-24px))] p-3.5"
        aria-label={t('panels.shareRoleAria', { name: person.name })}
      >
        <div className="flex items-center gap-2.5">
          <Avatar name={person.name} image={person.image} size={28} />
          <div className="min-w-0 wrap-anywhere">
            <p className="font-medium">{person.name}</p>
            <p className="text-label text-ink-soft">{person.email}</p>
          </div>
        </div>
        <p className="mt-3 mb-1.5 text-label font-medium">{t('panels.shareDirect')}</p>
        <Segmented
          aria-label={t('panels.shareDirect')}
          disabled={busy || failed === 'stale'}
          value={draft ?? 'none'}
          onValueChange={(value) => {
            setDraft(value === 'none' ? null : (value as CanvasRole))
            setFailed(undefined)
          }}
        >
          {CHOICES.map(([value, key]) => (
            <SegmentedItem
              key={value}
              value={value}
              className="min-w-0 flex-auto px-1 py-2 wrap-anywhere sm:flex-auto phone:min-h-9"
            >
              {t(key)}
            </SegmentedItem>
          ))}
        </Segmented>
        <div className="mt-3 space-y-2">
          {inherited && <AccessSource {...inherited} />}
          {linkGrant && <AccessSource {...linkGrant} />}
          {known ? (
            <p
              role="status"
              className="flex items-center justify-between gap-2 border-t border-line-soft pt-2.5 font-medium"
            >
              <span>{outcome}</span>
              <span>{result ? t(ROLE_LABELS[result]) : t('folders.accessNone')}</span>
            </p>
          ) : (
            <p className="text-label text-warning-ink">{t('panels.shareOtherAccess')}</p>
          )}
          {failed && (
            <p role="alert" className="text-label text-accent-ink">
              {failed === 'stale' ? t('panels.shareAccessChanged') : failure}
            </p>
          )}
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <Button size="sm" className="phone:h-10" variant="bare" disabled={busy} onClick={() => setOpen(false)}>
            {t('common.cancel')}
          </Button>
          {failed === 'stale' ? (
            <Button size="sm" className="phone:h-10" onClick={onRefresh}>
              {t('panels.shareRefresh')}
            </Button>
          ) : (
            <Button
              size="sm"
              className="phone:h-10"
              variant={draft ? 'primary' : 'danger-solid'}
              disabled={!changed || busy}
              onClick={() => void save()}
            >
              {busy ? t('panels.shareSaving') : failed ? t('common.retry') : action}
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
