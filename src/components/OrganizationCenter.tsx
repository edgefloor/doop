import { useState } from 'react'
import { ArrowUpRight, Check, Clock3, LockKeyhole, UsersRound } from 'lucide-react'
import { useLocale, useT, type PlainMessageKey } from '../lib/i18n'
import type { Config, Organization } from '../lib/tondo'
import { ConfirmDialog } from './ui/alert-dialog'
import { Button } from './ui/button'
import { CodeBlock } from './ui/code-block'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import { MoreHorizontalIcon } from './ui/icons'
import { Input } from './ui/input'
import { Switch } from './ui/switch'

type Seat = { id: string; name: string; role: string; active: boolean; priority: boolean }
export type Membership = {
  needsWhop?: boolean
  selected?: Organization
  orgs: Organization[]
  unavailable: boolean
  subject: string
  invitations: { id: string; name: string; workspaceId: string; expiresAt: number }[]
  seats?: Seat[]
  offer?: { userId: string; expiresAt: number }
  pending?: { id: string; subject: string; expiresAt: number }[]
  projects: { id: string; name: string; shared: string | null; mine: boolean }[]
  adminsOnly: boolean
  activity?: { id: string; actor: string | null; action: string; detail: string; createdAt: number }[]
}
type Controls = {
  busy: boolean
  perform: (op: string, target?: string, workspaceId?: string) => Promise<boolean>
}
type Props = Controls & { org: Organization; state: Membership; userId: string; config: Config }

type Confirmation = { op: string; target: string; label: string; description: string }
type SectionProps = Props & { ask: (action: Confirmation) => void }

function SeatMenu({ org, state, seat, busy, perform, ask }: SectionProps & { seat: Seat }) {
  const t = useT()
  const owner = org.role === 'owner'
  if (seat.role === 'owner' || (!owner && seat.role !== 'member')) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="bare" disabled={busy} aria-label={t('workspace.roleOf', { name: seat.name })}>
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent width="lg">
        {owner && (
          <>
            <DropdownMenuItem onSelect={() => void perform(seat.role === 'admin' ? 'demote' : 'promote', seat.id)}>
              {t(seat.role === 'admin' ? 'teams.demote' : 'teams.promote')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void perform(seat.priority ? 'deprioritize' : 'prioritize', seat.id)}>
              {t(seat.priority ? 'teams.deprioritize' : 'teams.prioritize')}
            </DropdownMenuItem>
            {seat.active && !state.offer && (
              <DropdownMenuItem
                onSelect={() => {
                  ask({
                    op: 'offer',
                    target: seat.id,
                    label: t('teams.offer'),
                    description: t('teams.offerConfirm', { name: seat.name }),
                  })
                }}
              >
                {t('teams.offer')}
              </DropdownMenuItem>
            )}
          </>
        )}
        <DropdownMenuItem
          tone="danger"
          onSelect={() => {
            ask({
              op: 'remove',
              target: seat.id,
              label: t('workspace.remove'),
              description: t('connect.removeMember', { name: seat.name }),
            })
          }}
        >
          {t('workspace.remove')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function People(props: SectionProps) {
  const { org, state, busy, perform, userId, ask } = props
  const t = useT()
  const { locale } = useLocale()
  const [target, setTarget] = useState('')
  const seats = state.seats ?? []
  const used = seats.filter((s) => s.active).length
  const reserved = state.pending?.length ?? 0
  const offer = state.offer
  return (
    <section>
      <h2>
        <UsersRound />
        {t('workspace.people')}
      </h2>
      {state.seats ? (
        <>
          <p>{t('teams.seats', { used, total: org.capacity, reserved })}</p>
          <div className="td-seats" aria-hidden>
            <span style={{ width: (100 * used) / org.capacity + '%' }} />
            <span style={{ width: (100 * reserved) / org.capacity + '%' }} />
          </div>
          <div className="td-list">
            {seats.map((seat) => (
              <div key={seat.id} className="td-person">
                <div className="td-initial" aria-hidden>
                  {Array.from(seat.name.trim())[0]?.toLocaleUpperCase(locale)}
                </div>
                <div className="flex-1 min-w-0">
                  <strong>{seat.id === userId ? t('workspace.you', { name: seat.name }) : seat.name}</strong>
                  <div className="text-caption text-ink-soft">
                    {t(
                      seat.role === 'owner'
                        ? 'workspace.roleOwner'
                        : seat.role === 'admin'
                          ? 'workspace.roleAdmin'
                          : 'workspace.roleMember',
                    )}
                    {seat.priority && ' · ' + t('teams.priority')}
                    {!seat.active && ' · ' + t('teams.suspended')}
                  </div>
                </div>
                <SeatMenu {...props} seat={seat} />
              </div>
            ))}
          </div>
          {org.role === 'owner' && seats.length > 1 && <p className="text-caption">{t('teams.retention')}</p>}
          {state.pending?.map((p) => (
            <div className="td-reservation ph-no-capture ph-mask" key={p.id}>
              <div className="td-row">
                <div className="min-w-0 flex-1">
                  <strong>{p.subject.startsWith('link_') ? t('teams.openLink') : p.subject}</strong>
                  <div className="text-caption text-ink-soft">
                    {t('teams.expires', { date: new Date(p.expiresAt).toLocaleString(locale) })}
                  </div>
                </div>
                <Button size="sm" disabled={busy} onClick={() => perform('cancel', p.id)}>
                  {t('workspace.revoke')}
                </Button>
              </div>
              <CodeBlock text={location.origin + '/organization?invite=' + encodeURIComponent(p.id)} />
            </div>
          ))}
          {seats.length + reserved < org.capacity && (
            <form
              className="td-invite"
              onSubmit={async (e) => {
                e.preventDefault()
                if (await perform('invite', target.trim())) setTarget('')
              }}
            >
              <strong>{t('teams.inviteTitle')}</strong>
              <p>{t('teams.linkHelp')}</p>
              <div className="td-row">
                <Input
                  maxLength={100}
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  aria-label={t('teams.lock')}
                  placeholder={t('teams.lock')}
                />
                <Button variant="primary" type="submit" disabled={busy}>
                  {t('teams.create')}
                </Button>
              </div>
            </form>
          )}
        </>
      ) : (
        <p>{t('teams.sponsored')}</p>
      )}
      {offer && (
        <div className="td-invite">
          <strong>{t('teams.offer')}</strong>
          {offer.userId === userId ? (
            <>
              <p>{t('teams.takeoverHelp')}</p>
              <div className="td-row">
                <a href={props.config.manage}>
                  {t('teams.manage')} <ArrowUpRight size={15} />
                </a>
              </div>
              <Button
                disabled={busy}
                onClick={() => {
                  ask({
                    op: 'takeover',
                    target: userId,
                    label: t('teams.takeover'),
                    description: t('teams.takeoverHelp'),
                  })
                }}
              >
                {t('teams.takeover')}
              </Button>
            </>
          ) : (
            <>
              <p>
                {t('teams.awaiting', {
                  name: seats.find((s) => s.id === offer.userId)?.name ?? '',
                  date: new Date(offer.expiresAt).toLocaleString(locale),
                })}
              </p>
              <Button disabled={busy} onClick={() => perform('withdraw', offer.userId)}>
                {t('teams.withdraw')}
              </Button>
            </>
          )}
        </div>
      )}
      <p>{t('teams.whopId')}</p>
      <CodeBlock text={state.subject} />
      {org.role !== 'owner' && (
        <>
          <p className="text-caption">{t('teams.leaveHelp')}</p>
          <Button
            variant="bare-danger"
            disabled={busy}
            onClick={() => {
              ask({
                op: 'leave',
                target: userId,
                label: t('workspace.leave'),
                description: t('workspace.leaveTitle', { name: org.name }) + ' ' + t('teams.leaveHelp'),
              })
            }}
          >
            {t('workspace.leave')}
          </Button>
        </>
      )}
    </section>
  )
}

function Library({ org, state, busy, perform, ask }: SectionProps) {
  const t = useT()
  const [query, setQuery] = useState('')
  const term = query.trim().toLocaleLowerCase()
  const matches = state.projects.filter((p) => p.name.toLocaleLowerCase().includes(term))
  const manage = org.role === 'owner' || org.role === 'admin'
  return (
    <section>
      <h2>
        <LockKeyhole />
        {t('teams.library')}
      </h2>
      <p>{t('teams.libraryHelp')}</p>
      <a href={'/w/' + encodeURIComponent(org.id) + '?pane=libraries'}>
        {t('workspace.librariesTitle')} <ArrowUpRight size={15} />
      </a>
      {manage && (
        <div className="td-row text-label">
          <span className="min-w-0 flex-1">{t('teams.publish')}</span>
          <Switch
            aria-label={t('teams.publish')}
            disabled={busy}
            checked={!!state.adminsOnly}
            onCheckedChange={(v) => perform('library', v ? 'admins' : 'everyone')}
          />
        </div>
      )}
      {(state.projects.length > 5 || query) && (
        <Input
          type="search"
          aria-label={t('rail.searchCanvases')}
          placeholder={t('rail.searchCanvases')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="td-list">
        {!matches.length && <p role="status">{term ? t('rail.noMatch', { query }) : t('teams.empty')}</p>}
        {matches.map((p) => (
          <div className="td-project" key={p.id}>
            <a href={'/c/' + encodeURIComponent(p.id)}>{p.name}</a>
            <div className="text-caption text-ink-soft">{p.shared ? t('teams.shared') : t('teams.private')}</div>
            <div className="td-row">
              {p.mine && (
                <Button size="sm" disabled={busy} onClick={() => perform(p.shared ? 'unshare' : 'share', p.id)}>
                  {p.shared ? t('teams.unshare') : t('teams.share')}
                </Button>
              )}
              {p.mine && org.role !== 'owner' && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    ask({
                      op: 'handoff',
                      target: p.id,
                      label: t('teams.handoff'),
                      description: t('teams.handoffConfirm', { name: p.name, org: org.name }),
                    })
                  }}
                >
                  {t('teams.handoff')}
                </Button>
              )}
              {!p.mine && manage && (
                <Button size="sm" disabled={busy} onClick={() => perform('unshare', p.id)}>
                  {t('teams.unlist')}
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

const actionKeys: Record<string, PlainMessageKey> = {
  promote: 'teams.promoted',
  demote: 'teams.demoted',
  prioritize: 'teams.prioritized',
  deprioritize: 'teams.deprioritized',
  offer: 'teams.offered',
  withdraw: 'teams.withdrew',
  takeover: 'teams.accepted',
  leave: 'teams.left',
  remove: 'teams.removed',
  released: 'teams.released',
  invited: 'teams.invited',
  revoked: 'teams.revoked',
  joined: 'teams.joined',
  share: 'teams.didShare',
  unshare: 'teams.didUnshare',
  handoff: 'teams.didHandoff',
  rename: 'teams.renamed',
  library: 'teams.policy',
}
function History({ activity }: { activity: NonNullable<Membership['activity']> }) {
  const { locale } = useLocale()
  const t = useT()
  return (
    <section>
      <h2>
        <Clock3 />
        {t('teams.activity')}
      </h2>
      {!activity.length && <p>{t('teams.noEvents')}</p>}
      <div className="td-list">
        {activity.map((event) => (
          <div key={event.id} className="td-event">
            <div>
              <strong>{event.actor ?? 'Whop'}</strong> · {t(actionKeys[event.action] ?? 'teams.updated')}
            </div>
            <div className="text-caption text-ink-soft">
              {event.detail && event.detail !== 'Invite link' && event.detail + ' · '}
              {new Date(event.createdAt).toLocaleString(locale)}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

export function OrganizationCenter(props: Props) {
  const { org, state, config, perform, busy } = props
  const t = useT()
  const [name, setName] = useState('')
  const [confirmation, ask] = useState<Confirmation>()
  return (
    <>
      {confirmation && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) ask(undefined)
          }}
          title={confirmation.label}
          description={confirmation.description}
          confirmLabel={confirmation.label}
          destructive={confirmation.op === 'leave' || confirmation.op === 'remove'}
          onConfirm={() => void perform(confirmation.op, confirmation.target)}
        />
      )}
      <div className="td-row">
        <h1>{org.name}</h1>
        <Button asChild>
          <a href="/connections">
            {t('teams.connections')} <ArrowUpRight size={14} />
          </a>
        </Button>
      </div>
      <div className="td-workspace">
        <div className="min-w-0">
          <People {...props} ask={ask} />
          {org.role === 'owner' && (
            <section>
              <h2>{t('workspace.billing')}</h2>
              <div className="td-row">
                <a href={config.manage}>
                  {t('teams.manage')} <ArrowUpRight size={15} />
                </a>
                <Button disabled={busy} onClick={() => perform('refresh')}>
                  {t('teams.check')}
                </Button>
              </div>
            </section>
          )}
        </div>
        <div className="min-w-0">
          {state.orgs.length > 1 && (
            <section>
              <h2>{t('teams.organizations')}</h2>
              {state.orgs.map((o) => (
                <div className="td-row" key={o.id}>
                  {o.name}
                  {o.id === org.id ? (
                    <Check size={16} />
                  ) : (
                    <Button disabled={busy} onClick={() => perform('select', '', o.id)}>
                      {t('teams.switch')}
                    </Button>
                  )}
                </div>
              ))}
            </section>
          )}
          <Library {...props} ask={ask} />
          {org.role !== 'member' && (
            <section>
              <h2>{t('workspace.general')}</h2>
              <form
                className="td-row"
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (await perform('rename', name.trim())) setName('')
                }}
              >
                <Input
                  aria-label={t('teams.name')}
                  maxLength={80}
                  placeholder={org.name}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <Button type="submit" disabled={busy || !name.trim()}>
                  {t('teams.rename')}
                </Button>
              </form>
            </section>
          )}
          {state.activity && <History activity={state.activity} />}
        </div>
      </div>
    </>
  )
}
