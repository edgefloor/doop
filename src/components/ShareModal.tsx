import { useTondo } from '../lib/tondo'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { COMMUNITY_CATEGORIES, type ClientCanvas, type CommunityCategory } from '../../shared/types'
import { roleAllows, toLinkAccess, type CanvasRole, type LinkAccess } from '../../shared/canvasRole'
import { navigate } from '../lib/navigate'
import type { WorkspaceSummary } from '../../shared/types'
import { api, ApiError, paywalledWorkspace, type CanvasMember } from '../lib/api'
import { PERSONAL_WORKSPACE, UpgradeModal } from './WorkspaceModals'
import { authClient } from '../lib/auth'
import { posthog } from '../lib/posthog'
import { Avatar } from './ui/avatar'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { MenuButton } from './ui/menu-button'
import { readCanvasLayout } from '../hooks/use-mobile'
import { BuildingIcon, CopyIcon, FolderIcon, LinkIcon, LockIcon } from './ui/icons'
import { useAccessSummary } from './FolderModals'
import { Input } from './ui/input'
import { MemberAccess, ROLE_LABELS, SavedAccess, type MemberChange } from './MemberAccess'
import { PersonRow } from './ui/list'
import { Modal, ModalTitle } from './ui/modal'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { Textarea } from './ui/textarea'
import { ToggleChipGroup, ToggleChipItem } from './ui/toggle-chip'
import { useT, type PlainMessageKey } from '@/lib/i18n'

type ShareableCanvas = Pick<
  ClientCanvas,
  | 'id'
  | 'name'
  | 'role'
  | 'ownerId'
  | 'linkAccess'
  | 'memberIds'
  | 'workspaceId'
  | 'folderId'
  | 'publishedAt'
  | 'description'
  | 'category'
>
type SharePatch = Partial<
  Pick<
    ShareableCanvas,
    'linkAccess' | 'memberIds' | 'workspaceId' | 'folderId' | 'publishedAt' | 'description' | 'category'
  >
>

/* What each share-link level grants, as the picker and the read-out say it. */
const LINK_ACCESS_LABELS: Record<LinkAccess, PlainMessageKey> = {
  none: 'panels.shareAccessNone',
  view: 'panels.shareAccessView',
  comment: 'panels.shareAccessComment',
  edit: 'panels.shareAccessEdit',
}

const LINK_ACCESS_SUMMARY: Record<LinkAccess, PlainMessageKey> = {
  none: 'panels.shareSummaryNone',
  view: 'panels.shareSummaryView',
  comment: 'panels.shareSummaryComment',
  edit: 'panels.shareSummaryEdit',
}

/* the gallery shelves; the ids are what the server stores */
const CATEGORY_LABELS: Record<CommunityCategory, PlainMessageKey> = {
  website: 'panels.shareCategoryWebsite',
  app: 'panels.shareCategoryApp',
  dashboard: 'panels.shareCategoryDashboard',
  mobile: 'panels.shareCategoryMobile',
  marketing: 'panels.shareCategoryMarketing',
  other: 'panels.shareCategoryOther',
}

const LINK_ACCESS_ORDER: readonly LinkAccess[] = ['none', 'view', 'comment', 'edit']

const INVITE_ROLE_ORDER: readonly CanvasRole[] = ['view', 'comment', 'edit']

/* One sharing surface for the canvas and dashboard. The caller owns canvas
   state; this component reports saved access changes back to it. */
type ShareProps = {
  canvas: ShareableCanvas
  onChange: (patch: SharePatch) => void
  onClose: () => void
  onCopied: () => void
  /** An open editor keeps its canvas after dismissal. Home fetches a new copy on each open. */
  isCurrentVisit?: () => boolean
  listingSave?: { pending: boolean; setPending: (pending: boolean) => void }
}
export function ShareModal(props: ShareProps) {
  const hosted = useTondo()
  if (!hosted) return <SelfHostedShare {...props} />
  return <OrganizationShare {...props} org={hosted.org} source={hosted.config.source} />
}

/* A missing response must never look like an empty list or a permissive policy.
   Each section can retry without replacing another section's saved changes. */
function useShareResource<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    void load().then(
      (value) => {
        if (active) setData(value)
      },
      () => {
        if (active) setFailed(true)
      },
    )
    return () => {
      active = false
    }
  }, [load, attempt])
  function retry() {
    setData(undefined)
    setFailed(false)
    setAttempt((n) => n + 1)
  }
  return { data, setData, failed, retry }
}

function LoadError({ message, retry, refresh }: { message: string; retry: () => void; refresh?: boolean }) {
  const t = useT()
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (refresh) button.current?.focus()
  }, [refresh])
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-label text-accent-ink">
      {message}
      <Button size="sm" className="phone:h-10" ref={button} onClick={retry}>
        {refresh ? t('panels.shareRefresh') : t('common.retry')}
      </Button>
    </div>
  )
}

function OrganizationShare({
  canvas,
  org,
  source,
  onClose,
}: ShareProps & { org: { name: string; id: string }; source: string }) {
  const { data: session } = authClient.useSession()
  const t = useT()
  const owner = !!canvas.ownerId && canvas.ownerId === session?.user.id
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const load = useCallback(
    async (op?: 'share' | 'unshare') => {
      if (!owner) return undefined
      const r = await fetch(
        '/api/tondo/membership',
        op
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-tondo': '1' },
              body: JSON.stringify({ op, target: canvas.id, workspaceId: canvas.workspaceId }),
            }
          : {},
      )
      if (!r.ok) throw Error()
      const p = (await r.json()).projects.find((item: { id: string }) => item.id === canvas.id)
      if (!p) throw Error()
      return !!p.shared
    },
    [canvas.id, canvas.workspaceId, owner],
  )
  const { data: shared, setData: setShared, failed, retry } = useShareResource(load)
  return (
    <Modal size="sm" onClose={onClose}>
      <ModalTitle className="wrap-anywhere">{t('panels.shareTitle', { name: canvas.name })}</ModalTitle>
      <p className="my-4 text-body wrap-anywhere text-ink-soft">
        {org.name}
        {!failed && (
          <>
            {' '}
            ·{' '}
            {!owner
              ? t('teams.shared')
              : shared === undefined
                ? t('common.loading')
                : shared
                  ? t('teams.shared')
                  : t('teams.private')}
          </>
        )}
      </p>
      <p className="my-4 text-body text-ink-soft">{t('teams.libraryHelp')}</p>
      {failed && <LoadError message={t('panels.shareLoadAccess')} retry={retry} />}
      {error && (
        <p role="alert" className="mb-2 text-label text-accent-ink">
          {t('panels.shareAccessFailed')}
        </p>
      )}
      {owner && shared !== undefined && (
        <Button
          disabled={busy}
          onClick={() => {
            setBusy(true)
            setError(false)
            void load(shared ? 'unshare' : 'share')
              .then(setShared, () => setError(true))
              .finally(() => setBusy(false))
          }}
        >
          {shared ? t('teams.unshare') : t('teams.share')}
        </Button>
      )}
      <a href="/organization" className="mt-4 block text-caption text-ink-soft">
        {t('teams.organization')}
      </a>
      <a href={source} className="mt-4 block text-caption text-ink-soft">
        {t('teams.source')}
      </a>
    </Modal>
  )
}

type ChangeTarget = 'people' | 'invite' | 'workspace' | 'link' | 'gallery' | `member-${string}`
type RunChange = (target: ChangeTarget, failure: PlainMessageKey, change: () => Promise<void>) => Promise<void>

function SelfHostedShare(props: ShareProps) {
  const { data: session } = authClient.useSession()
  const meId = session?.user.id
  const t = useT()
  // Keep the modal itself mounted so its exit animation never copies the previous account's details.
  return (
    <Modal onClose={props.onClose} className="max-xs:p-4">
      <ModalTitle className="line-clamp-2 wrap-anywhere" title={props.canvas.name}>
        {t('panels.shareTitle', { name: props.canvas.name })}
      </ModalTitle>
      {meId && <ShareControls key={JSON.stringify([props.canvas.id, meId])} {...props} meId={meId} />}
    </Modal>
  )
}

function ShareControls({
  canvas,
  onChange: applyChange,
  onCopied,
  meId,
  isCurrentVisit,
  listingSave,
}: ShareProps & { meId: string }) {
  const t = useT()
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  function onChange(patch: SharePatch) {
    if (active.current) applyChange(patch)
  }
  // Unlike grants, publication state isn't refreshed by reopening Share in the editor.
  function onListingChange(patch: SharePatch) {
    if (isCurrentVisit ? isCurrentVisit() : active.current) applyChange(patch)
  }
  const sharing = useShareResource(useCallback(() => api.canvasSharing(canvas.id), [canvas.id]))
  const members = sharing.data?.members
  const teams = useShareResource(api.listWorkspaces)
  const workspaces = teams.data?.workspaces
  const workspace = workspaces?.find((w) => w.id === canvas.workspaceId)
  const [upgrade, setUpgrade] = useState<string | null>(null)
  const [saved, setSaved] = useState<MemberChange>()
  const [email, setEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<CanvasRole>('edit')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ target: ChangeTarget; message: string } | null>(null)
  const canEdit = canvas.role === undefined || canvas.role === 'edit'
  // A workspace canvas's creator may have edit access only through the link.
  const creator = canEdit && !!canvas.ownerId && canvas.ownerId === meId
  const canInvite = canEdit && sharing.data?.canManage === true
  const isOwner = creator && canInvite
  const policyKnown = !canvas.workspaceId || !!workspace
  const sharingOff = workspace?.linkSharing === 'off'
  // The sharing response already applies policy. A separate workspace read can be stale.
  const linkAccess = sharing.data?.linkAccess ?? 'none'
  const policyConflict = sharingOff && linkAccess !== 'none'
  const peopleError = error?.target === 'people' ? error.message : sharing.failed ? t('panels.shareLoadPeople') : null

  function strongerLink(role: CanvasRole) {
    if (!sharing.data || linkAccess === 'none' || roleAllows(role, linkAccess)) return null
    return (
      <p role="status" className="col-span-full pb-1 text-label text-warning-ink">
        {linkAccess === 'edit' ? t('panels.shareLinkEdits') : t('panels.shareLinkComments')}
      </p>
    )
  }

  const run: RunChange = async (target, failure, change) => {
    const listing = target === 'gallery' ? listingSave : undefined
    // A move into a locked workspace removes the listing. Don't let an
    // earlier publication response restore it after the dialog reopens.
    if (busy || listing?.pending || (target === 'workspace' && listingSave?.pending)) return
    listing?.setPending(true)
    setBusy(true)
    setError(null)
    setSaved(undefined)
    try {
      await change()
    } catch (caught) {
      const walled = paywalledWorkspace(caught)
      if (walled) setUpgrade(walled)
      else if (caught instanceof ApiError && caught.body.code === 'link_sharing_off' && workspace) {
        /* The workspace policy changed while the dialog was open. */
        sharing.retry()
        teams.setData(
          (current) =>
            current && {
              ...current,
              workspaces: current.workspaces.map((item) =>
                item.id === workspace.id ? { ...item, linkSharing: 'off' } : item,
              ),
            },
        )
      } else {
        const detail = caught instanceof ApiError ? (caught.body.message ?? caught.body.error) : undefined
        setError({ target, message: typeof detail === 'string' ? detail : t(failure) })
      }
    } finally {
      listing?.setPending(false)
      setBusy(false)
    }
  }

  function failure(target: ChangeTarget) {
    return (
      error?.target === target && (
        <p role="alert" className="mt-1 text-label wrap-anywhere text-accent-ink">
          {error.message}
        </p>
      )
    )
  }

  function move(target: string) {
    const workspaceId = target === PERSONAL_WORKSPACE ? null : target
    void run('workspace', 'panels.shareMoveFailed', async () => {
      await api.moveCanvas(canvas.id, workspaceId)
      sharing.retry()
      posthog.capture('canvas_moved', { into: !!workspaceId })
      /* Moves land at the root and a locked destination closes public sharing. */
      const closes = workspaces?.find((w) => w.id === workspaceId)?.linkSharing === 'off'
      onChange({
        workspaceId: workspaceId ?? undefined,
        folderId: undefined,
        ...(closes
          ? { linkAccess: undefined, publishedAt: undefined, description: undefined, category: undefined }
          : {}),
      })
    })
  }

  function invite() {
    const clean = email.trim()
    if (!clean || !canInvite || !members) return
    void run('invite', 'panels.shareInviteFailed', async () => {
      const member = await api.inviteMember(canvas.id, clean, inviteRole)
      // An invite response alone doesn't say what the person inherits.
      sharing.retry()
      if (!canvas.memberIds?.includes(member.userId)) {
        onChange({ memberIds: [...(canvas.memberIds ?? []), member.userId] })
      }
      setEmail('')
    })
  }

  function memberRemoved(userId: string) {
    onChange({ memberIds: canvas.memberIds?.filter((id) => id !== userId) })
    if (active.current && userId === meId) navigate('/')
  }

  async function leave() {
    await api.removeMember(canvas.id, meId)
    memberRemoved(meId)
  }

  async function saveMember(person: CanvasMember, role: CanvasRole | null) {
    const { userId } = person
    if (busy || !sharing.data) return
    setBusy(true)
    setSaved(undefined)
    setError(null)
    let receipt = person
    try {
      if (role) await api.setMemberRole(canvas.id, userId, role)
      else await api.removeMember(canvas.id, userId)
      sharing.setData({
        ...sharing.data,
        members: role
          ? sharing.data.members.map((row) => (row.userId === userId ? { ...row, role } : row))
          : sharing.data.members.filter((row) => row.userId !== userId),
      })
    } catch (caught) {
      if (caught instanceof ApiError && caught.status < 500 && caught.status !== 408) throw caught
      if (!active.current) return
      // A timeout or a lost response can follow a committed change. Never replay it automatically.
      const latest = await api.canvasSharing(canvas.id).catch(() => undefined)
      sharing.setData(latest)
      if (!latest) {
        setError({ target: 'people', message: t('panels.shareUnconfirmed') })
        return
      }
      const current = latest.members.find((row) => row.userId === userId)
      if (!latest.canManage || (role && !current)) {
        setError({ target: 'people', message: t('panels.shareAccessChanged') })
        return
      }
      const confirmed = role ? current?.role === role : !current
      if (!confirmed) throw caught
      // A removed person no longer has a row to verify their inherited access against.
      receipt = current ?? { ...person, inherited: undefined }
    } finally {
      setBusy(false)
    }
    if (!role) memberRemoved(userId)
    setSaved({ person: receipt, role })
  }

  function setLink(next: LinkAccess) {
    if (next === linkAccess) return
    void run('link', 'panels.shareAccessFailed', async () => {
      await api.setLinkAccess(canvas.id, next)
      sharing.setData((current) => current && { ...current, linkAccess: next })
      onChange({ linkAccess: next === 'none' ? undefined : next })
    })
  }

  return (
    <>
      <CanvasLink
        canvasId={canvas.id}
        access={linkAccess}
        editable={isOwner && policyKnown && !policyConflict}
        lockedBy={sharingOff && linkAccess === 'none' ? workspace.name : undefined}
        loading={!sharing.data}
        failed={!!peopleError}
        busy={busy}
        onPick={setLink}
        onCopied={onCopied}
      />
      {failure('link')}
      {teams.failed && (
        <div className="mt-3">
          <LoadError message={t('panels.shareLoadWorkspace')} retry={teams.retry} />
        </div>
      )}

      <h3 className="mt-4 mb-2 flex items-center gap-1.5 text-body font-medium">
        {t('panels.sharePeopleHeading')}
        {members && <span className="text-label font-normal text-ink-soft">{members.length}</span>}
      </h3>
      {(canInvite || (creator && !sharing.data)) && (
        <form
          className="grid grid-cols-[1fr_auto] items-center gap-2 sm:grid-cols-[1fr_auto_auto]"
          onSubmit={(event) => {
            event.preventDefault()
            invite()
          }}
        >
          <Input
            type="email"
            variant="well"
            className="max-sm:col-span-2 phone:h-10"
            autoFocus={readCanvasLayout() !== 'phone'}
            aria-label={t('panels.shareInvitePlaceholder')}
            placeholder={t('panels.shareInvitePlaceholder')}
            value={email}
            readOnly={busy}
            onChange={(event) => setEmail(event.target.value)}
          />
          <Select value={inviteRole} disabled={busy} onValueChange={(next) => setInviteRole(next as CanvasRole)}>
            <SelectTrigger className="text-body phone:h-10" aria-label={t('panels.shareInviteRoleAria')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {INVITE_ROLE_ORDER.map((role) => (
                <SelectItem key={role} value={role}>
                  {t(ROLE_LABELS[role])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="submit" className="h-9 phone:h-10" disabled={busy || !canInvite || !email.trim()}>
            {t('panels.shareInvite')}
          </Button>
          {strongerLink(inviteRole)}
        </form>
      )}
      {failure('invite')}
      {saved && <SavedAccess change={saved} link={linkAccess} />}
      <div className="-mx-1 mt-2 max-h-[36vh] overflow-y-auto px-1 py-0.5">
        {peopleError ? (
          <LoadError
            message={peopleError}
            refresh={error?.target === 'people'}
            retry={() => {
              setError(null)
              sharing.retry()
            }}
          />
        ) : (
          !members && <p className="text-label text-ink-soft">{t('common.loading')}</p>
        )}
        {members?.map((person) => (
          <div key={person.userId}>
            <PersonRow
              className="py-1.5"
              avatar={<Avatar name={person.name} image={person.image} size={28} />}
              name={person.userId === meId ? t('panels.shareYou', { name: person.name }) : person.name}
              detail={person.email}
              trailing={
                canInvite && !person.owner ? (
                  <MemberAccess
                    person={person}
                    link={linkAccess}
                    busy={busy}
                    onOpen={() => setSaved(undefined)}
                    onSave={(role) => saveMember(person, role)}
                    onRefresh={sharing.retry}
                  />
                ) : (
                  <MemberLabel
                    person={person}
                    self={person.userId === meId}
                    otherAccess={!!canvas.workspaceId || linkAccess !== 'none'}
                    busy={busy}
                    onLeave={() => void run(`member-${person.userId}`, 'panels.shareRemoveFailed', leave)}
                  />
                )
              }
            />
            {!canInvite && !person.owner && strongerLink(person.role ?? 'edit')}
            {failure(`member-${person.userId}`)}
          </div>
        ))}
      </div>
      {isOwner && workspaces && workspaces.length > 0 && policyKnown && (
        <div className="mt-2 flex items-center justify-between gap-3 border-t border-line-soft pt-3">
          <div>
            <span className="text-body font-medium">{t('panels.shareWorkspace')}</span>
            {workspace && !canvas.folderId && (
              <p className="text-label text-ink-soft">
                {t('panels.sharePeople', { count: workspace.memberCount })} · {t('panels.shareCanEdit')}
              </p>
            )}
          </div>
          <Select
            value={canvas.workspaceId ?? PERSONAL_WORKSPACE}
            disabled={busy || listingSave?.pending}
            onValueChange={move}
          >
            <SelectTrigger size="sm" className="max-w-[55%] phone:h-10" aria-label={t('panels.shareWorkspaceAria')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-w-[calc(100vw-24px)] wrap-anywhere">
              <SelectItem value={PERSONAL_WORKSPACE}>{t('panels.sharePersonal')}</SelectItem>
              {workspaces.map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name}
                  {w.active ? '' : ` ${t('panels.shareNeedsPlan')}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {failure('workspace')}
      {workspace && canvas.folderId ? (
        <FolderAccess key={canvas.folderId} workspace={workspace} folderId={canvas.folderId} />
      ) : (
        teams.data &&
        canvas.workspaceId &&
        sharing.data &&
        !isOwner &&
        !canvas.folderId && (
          <PersonRow
            className="mt-2"
            avatar={<BuildingIcon size="rail" aria-hidden />}
            name={
              workspace ? t('panels.shareEveryoneIn', { name: workspace.name }) : t('panels.shareEveryoneInWorkspace')
            }
            detail={
              workspace ? t('panels.sharePeople', { count: workspace.memberCount }) : t('panels.shareWorkspaceMembers')
            }
            trailing={<span className="text-label text-ink-soft">{t('panels.shareCanEdit')}</span>}
          />
        )
      )}
      {creator && sharing.data?.canManage !== false && policyKnown && !sharingOff && (
        <div hidden={!isOwner}>
          <CommunityListing
            canvas={canvas}
            busy={busy || !isOwner}
            saving={listingSave?.pending}
            run={run}
            onChange={onListingChange}
          />
        </div>
      )}
      {failure('gallery')}
      {upgrade && (
        <UpgradeModal workspaceId={upgrade} reason={t('panels.shareUpgradeReason')} onClose={() => setUpgrade(null)} />
      )}
    </>
  )
}

function CanvasLink({
  canvasId,
  access,
  editable,
  lockedBy,
  loading,
  failed,
  busy,
  onPick,
  onCopied,
}: {
  canvasId: string
  access: LinkAccess
  editable: boolean
  lockedBy?: string
  loading: boolean
  failed: boolean
  busy: boolean
  onPick: (access: LinkAccess) => void
  onCopied: () => void
}) {
  const t = useT()
  const url = `${location.origin}/c/${canvasId}`
  const [manual, setManual] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const Icon = access === 'none' ? LockIcon : LinkIcon
  const label = t(LINK_ACCESS_LABELS[access])
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      setManual(true)
      field.current?.select()
      return
    }
    posthog.capture('canvas_link_shared')
    onCopied()
  }
  return (
    <div className="mt-4 rounded-card bg-sub p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {loading ? (
          <span className="text-body text-ink-soft">{failed ? t('panels.shareLink') : t('common.loading')}</span>
        ) : editable ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <MenuButton
                variant="quiet"
                className="-ml-1.5 h-9 text-body font-medium text-ink phone:h-10"
                icon={<Icon aria-hidden />}
                disabled={lockedBy !== undefined}
                aria-label={`${t('panels.shareLinkAria')} · ${label}`}
              >
                {label}
              </MenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent width="lg" align="start">
              <DropdownMenuRadioGroup value={access} onValueChange={(next) => onPick(toLinkAccess(next))}>
                {LINK_ACCESS_ORDER.map((level) => (
                  <DropdownMenuRadioItem
                    disabled={busy}
                    key={level}
                    value={level}
                    description={t(LINK_ACCESS_SUMMARY[level])}
                  >
                    {t(LINK_ACCESS_LABELS[level])}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="flex items-center gap-1.5 text-body font-medium">
            <Icon aria-hidden />
            {label}
          </span>
        )}
        <Button variant="primary" className="phone:h-10" disabled={busy} onClick={copy}>
          <CopyIcon size="rail" aria-hidden />
          {t('panels.shareCopyLink')}
        </Button>
      </div>
      {!loading && (
        <p aria-live="polite" className="mt-1.5 text-label wrap-anywhere text-ink-soft">
          {lockedBy !== undefined
            ? t('panels.shareLinkSharingOff', { name: lockedBy })
            : t(LINK_ACCESS_SUMMARY[access])}
        </p>
      )}
      {manual && (
        <>
          <p role="alert" className="mt-2 text-label text-accent-ink">
            {t('panels.shareCopyFailed')}
          </p>
          <Input
            ref={field}
            className="mt-2"
            aria-label={t('panels.shareLink')}
            value={url}
            readOnly
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
            onClick={(event) => event.currentTarget.select()}
          />
        </>
      )}
    </div>
  )
}

function MemberLabel({
  person,
  self,
  otherAccess,
  busy,
  onLeave,
}: {
  person: CanvasMember
  self: boolean
  otherAccess: boolean
  busy: boolean
  onLeave: () => void
}) {
  const t = useT()
  const label = person.owner ? t('panels.shareOwner') : t(ROLE_LABELS[person.role ?? 'edit'])
  if (person.owner || !self) return <span className="text-label text-ink-soft">{label}</span>
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <MenuButton
          variant="quiet"
          className="h-8 phone:h-10"
          aria-label={`${t('panels.shareRoleAria', { name: person.name })} · ${label}`}
        >
          {label}
        </MenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent width="md">
        <DropdownMenuLabel className="px-2.5 py-2 text-body font-medium wrap-anywhere">
          {person.name}
          <span className="block text-label font-normal text-ink-soft">{person.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuItem disabled={busy} tone="danger" onSelect={onLeave}>
          {t('panels.shareLeave')}
        </DropdownMenuItem>
        {otherAccess && <p className="px-2.5 py-1.5 text-caption text-ink-soft">{t('panels.shareMayRetain')}</p>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function FolderAccess({ workspace, folderId }: { workspace: WorkspaceSummary; folderId: string }) {
  const t = useT()
  const accessSummary = useAccessSummary()
  const { data, failed, retry } = useShareResource(useCallback(() => api.listFolders(workspace.id), [workspace.id]))
  const folder = data?.folders.find((item) => item.id === folderId)
  if (failed) return <LoadError message={t('panels.shareLoadFolder')} retry={retry} />
  return (
    folder && (
      <PersonRow
        className="mt-2"
        avatar={<FolderIcon size="rail" aria-hidden />}
        name={t('panels.shareInFolder', { folder: folder.name })}
        detail={accessSummary(folder.access, workspace.name)}
      />
    )
  )
}

/* The gallery is opt-in and owner-only. Listing hands out previews and
   copies, never access — so it sits apart from the access controls above,
   with its own switch and its own blurb. */
function CommunityListing({
  canvas,
  busy,
  saving,
  run,
  onChange,
}: {
  canvas: ShareableCanvas
  busy: boolean
  saving?: boolean
  run: RunChange
  onChange: (patch: SharePatch) => void
}) {
  const published = canvas.publishedAt !== undefined
  // A reopened dialog may mount before the previous save supplies the new fields.
  const [descriptionDraft, setDescription] = useState<string>()
  const [categoryDraft, setCategory] = useState<CommunityCategory>()
  const description = descriptionDraft ?? canvas.description ?? ''
  const category = categoryDraft ?? canvas.category ?? 'website'
  const disabled = busy || saving
  const dirty = published && (description.trim() !== (canvas.description ?? '') || category !== canvas.category)
  const t = useT()

  function save(next: boolean) {
    void run('gallery', 'panels.sharePublishFailed', async () => {
      if (next) {
        const listing = await api.publishCanvas(canvas.id, { description: description.trim(), category })
        if (!published) posthog.capture('canvas_published')
        onChange(listing)
      } else {
        await api.unpublishCanvas(canvas.id)
        posthog.capture('canvas_unpublished')
        onChange({ publishedAt: undefined, description: undefined, category: undefined })
      }
    })
  }

  return (
    <div className="mt-3.5 border-t border-line-soft pt-3.5">
      <label className="flex cursor-pointer items-center gap-2 text-body font-medium text-ink">
        <Checkbox checked={published} disabled={disabled} onChange={(event) => save(event.target.checked)} />
        {t('panels.shareGallery')}
        {saving && (
          <span role="status" className="text-label font-normal text-ink-soft">
            {t('panels.shareSaving')}
          </span>
        )}
      </label>
      <p className="mt-1 pl-7 text-label leading-snug text-ink-soft">{t('panels.shareGalleryBlurb')}</p>
      {published && (
        <div className="mt-3 flex flex-col gap-2.5 pl-7">
          <Textarea
            rows={2}
            maxLength={280}
            variant="well"
            aria-label={t('panels.shareDescriptionPlaceholder')}
            placeholder={t('panels.shareDescriptionPlaceholder')}
            value={description}
            disabled={disabled}
            onChange={(event) => setDescription(event.target.value)}
          />
          <ToggleChipGroup
            aria-label={t('panels.shareShelf')}
            className="gap-1.5"
            value={category}
            onValueChange={(next) => setCategory(next as CommunityCategory)}
          >
            {COMMUNITY_CATEGORIES.map((value) => (
              <ToggleChipItem
                key={value}
                value={value}
                size="sm"
                className="disabled:cursor-default disabled:opacity-50"
                disabled={disabled}
              >
                {t(CATEGORY_LABELS[value])}
              </ToggleChipItem>
            ))}
          </ToggleChipGroup>
          {dirty && (
            <Button size="sm" className="self-start" disabled={disabled} onClick={() => save(true)}>
              {t('panels.shareUpdateListing')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
