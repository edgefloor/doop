import { useEffect, useState } from 'react'
import { Input } from './ui/input'
import type { ExecutionOverview, UserQuota, WorkerStatus } from '../../shared/orbitExecution'
import { req } from '../lib/api'
import { useT, type Translate } from '../lib/i18n'
import { timeAgo } from '../lib/time'
import { Button } from './ui/button'
import { CardBody, CardHeader, CardTitle, SettingsCard } from './ui/card'
import { ConfirmDialog } from './ui/alert-dialog'

const url = '/api/orbit/environments'
type Action = { path: string; op: 'stop' | 'delete' | 'allow' | 'block' }
function activity(t: Translate, action: string) {
  const limits = /^limits (\d+)\/(\d+)$/.exec(action)
  if (limits) return t('connections.activity_limits', { runs: limits[1]!, workspaces: limits[2]! })
  switch (action) {
    case 'drain':
    case 'resume':
      return t(`connections.activity_${action}`)
    case 'running':
    case 'starting':
    case 'queued':
      return t(`connections.env_${action}`)
    case 'created':
      return t('connections.activity_created')
    case 'interrupted':
      return t('connections.activity_interrupted')
    case 'startup failed':
      return t('connections.activity_startup_failed')
    case 'operation failed':
      return t('connections.activity_operation_failed')
    case 'aborted':
      return t('connections.activity_aborted')
    case 'closed':
      return t('connections.activity_closed')
    case 'expired':
      return t('connections.activity_expired')
    case 'stopped':
      return t('connections.activity_stopped')
    case 'blocked':
      return t('connections.activity_blocked')
    case 'block':
      return t('connections.activity_block')
    case 'allow':
      return t('connections.activity_allow')
    case 'delete':
      return t('connections.activity_delete')
    case 'download':
      return t('connections.activity_download')
    case 'limits reset':
      return t('connections.activity_limits_reset')
    default:
      return action
  }
}

export function OrbitEnvironments() {
  const t = useT()
  const [all, setAll] = useState(false)
  const [data, setData] = useState<ExecutionOverview>()
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [confirm, setConfirm] = useState<Action>()
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    async function refresh() {
      try {
        const view = await req<ExecutionOverview>(url + (all ? '?all=1' : ''), { signal: controller.signal })
        if (controller.signal.aborted) return
        setData(view)
        if (view.workers?.some((w) => w.status?.environments.some((e) => e.state !== 'suspended')))
          timer = window.setTimeout(refresh, 5000)
      } catch {
        if (!controller.signal.aborted) setFailed(true)
      }
    }
    void refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [version, all])
  function reload() {
    setFailed(false)
    setVersion((n) => n + 1)
  }
  async function update(path: string, method: 'PUT' | 'POST', payload: object) {
    setBusy(true)
    try {
      await req(path, { method, body: JSON.stringify(payload) })
      reload()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  function manage({ op, path }: Action) {
    return update(path, 'POST', { action: op, all })
  }
  if (!failed && !data?.admin && !data?.workers?.length) return null
  return (
    <SettingsCard>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{t('connections.environments')}</CardTitle>
          <div className="flex flex-wrap gap-2">
            {data?.admin && all && (
              <Button size="sm" variant="bare" asChild>
                <a href="/api/orbit/diagnostics" download>
                  {t('connections.downloadDiagnostics')}
                </a>
              </Button>
            )}
            {data?.admin && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => {
                  setData(undefined)
                  setAll(!all)
                  reload()
                }}
              >
                {t(all ? 'connections.myEnvironments' : 'connections.allEnvironments')}
              </Button>
            )}
            <Button size="sm" variant="bare" onClick={reload}>
              {t('workspace.refresh')}
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardBody className="space-y-4 text-body">
        {failed && (
          <p role="alert" className="text-accent-ink">
            {t('connections.environmentError')}
          </p>
        )}
        {data?.workers.map(({ id, status }) => (
          <section key={id} className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <strong>{id}</strong>
              {status ? (
                <span className="text-ink-soft">
                  {status.runtime} · {status.cpus} CPU · {status.memoryMB} MiB RAM · {status.storageMB} MiB
                </span>
              ) : (
                <span>{t('connections.workerOffline')}</span>
              )}
            </div>
            {status && (
              <p className="break-all text-caption text-ink-soft">
                {t('connections.workerLimits', { days: status.retentionDays, runs: status.perUser })}
                {all && (
                  <>
                    {' '}
                    · {status.image} ·{' '}
                    {status.environments.filter((e) => e.state !== 'suspended' && e.state !== 'queued').length}/
                    {status.slots}
                  </>
                )}
              </p>
            )}
            {status?.draining && <p role="status">{t('connections.draining')}</p>}
            {status && all && typeof status.draining === 'boolean' && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => update(url + '/' + id + '/drain', 'PUT', { draining: !status.draining })}
              >
                {t(status.draining ? 'connections.resumeWorker' : 'connections.drainWorker')}
              </Button>
            )}
            {status && all && status.capacity && (
              <WorkerLimits
                status={status}
                busy={busy}
                changeAccess={(user, op) => setConfirm({ path: url + '/' + id + '/' + encodeURIComponent(user), op })}
                save={(user, quota) =>
                  update(url + '/' + id + '/' + encodeURIComponent(user) + '/quota', 'PUT', { quota })
                }
              />
            )}
            {status && status.history.length > 0 && (
              <details>
                <summary className="cursor-pointer">{t('connections.environmentHistory')}</summary>
                <ol className="mt-2 max-h-56 space-y-1 overflow-auto text-caption text-ink-soft">
                  {status.history.map((entry) => {
                    const e = status.environments.find((row) => row.id === entry.environment)
                    return (
                      <li key={entry.seq} className="break-all">
                        <time title={new Date(entry.at).toLocaleString()}>{timeAgo(entry.at)}</time>
                        {all && <> · {entry.user}</>}
                        {entry.environment && (
                          <> · {e ? e.canvas + ' / ' + e.thread : entry.environment.slice(0, 12)}</>
                        )}
                        {' · '}
                        {activity(t, entry.action)}
                        {entry.duration !== null && <> · {Math.ceil(entry.duration / 1000)} s</>}
                        {all && entry.attempt && (
                          <>
                            {' '}
                            · <code title={entry.attempt}>{entry.attempt.slice(0, 8)}</code>
                          </>
                        )}
                        {entry.actor && <> · {t('connections.environmentActor', { name: entry.actor })}</>}
                      </li>
                    )
                  })}
                </ol>
              </details>
            )}
            {status && !status.environments.length && <p>{t('connections.environmentEmpty')}</p>}
            {status?.environments.map((e) => {
              const path = url + '/' + id + '/' + e.id
              return (
                <div key={e.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                  <div className="min-w-0 space-y-1">
                    <p className="break-all font-medium">
                      {all && <>{e.user} · </>}
                      {e.canvas} / {e.thread}
                    </p>
                    <p className="text-ink-soft">
                      {t(`connections.env_${e.state}`)} · {(e.bytes / 1048576).toFixed(1)} MiB · {timeAgo(e.updated)}
                    </p>
                    <p className="text-caption text-ink-soft">
                      {t('connections.workerUsage', {
                        runs: e.runs,
                        seconds: Math.ceil((e.runtimeMs + (e.started ? Date.now() - e.started : 0)) / 1000),
                      })}{' '}
                      · {activity(t, e.lastEvent)}
                    </p>
                    {!!e.files.length && (
                      <details>
                        <summary className="cursor-pointer">{t('connections.savedFiles')}</summary>
                        <ul className="max-h-44 overflow-auto font-mono text-caption">
                          {e.files.map((f) => (
                            <li className="break-all" key={f}>
                              {f}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {!all && !e.blocked && e.bytes > 0 && (
                      <Button asChild size="sm">
                        <a href={path + '/download'} download>
                          {t('connections.downloadFiles')}
                        </a>
                      </Button>
                    )}
                    {e.state === 'suspended' ? (
                      <Button
                        variant="bare-danger"
                        size="sm"
                        disabled={busy}
                        onClick={() => setConfirm({ path, op: 'delete' })}
                      >
                        {t('connections.env_delete')}
                      </Button>
                    ) : (
                      <Button size="sm" disabled={busy} onClick={() => void manage({ path, op: 'stop' })}>
                        {t('connections.env_stop')}
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </section>
        ))}
      </CardBody>
      {confirm && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirm(undefined)
          }}
          destructive={confirm.op !== 'allow'}
          title={t(`connections.env_${confirm.op}`)}
          description={t(
            confirm.op === 'delete' ? 'connections.deleteEnvironmentHint' : 'connections.changeEnvironmentHint',
          )}
          confirmLabel={t(`connections.env_${confirm.op}`)}
          onConfirm={() => {
            void manage(confirm)
            setConfirm(undefined)
          }}
        />
      )}
    </SettingsCard>
  )
}

function WorkerLimits({
  status,
  busy,
  save,
  changeAccess,
}: {
  status: WorkerStatus
  busy: boolean
  changeAccess: (user: string, op: 'block' | 'allow') => void
  save: (user: string, quota: UserQuota | null) => Promise<void>
}) {
  const t = useT()
  const capacity = status.capacity
  if (!capacity) return null
  return (
    <div className="space-y-2">
      <p className="text-caption text-ink-soft">
        {t('connections.workerCapacity', {
          cpus: capacity.cpus,
          ram: Math.floor(capacity.freeMemory / 1048576),
          disk: (capacity.freeDisk / 1073741824).toFixed(1),
          queued: status.environments.filter((e) => e.state === 'queued').length,
        })}
      </p>
      <details>
        <summary className="cursor-pointer">{t('connections.accountLimits')}</summary>
        <p className="mt-2 text-caption text-ink-soft">{t('connections.limitsHint')}</p>
        {status.assignedUsers?.map((user) => {
          const action = status.blockedUsers.includes(user) ? 'allow' : 'block'
          const override = status.quotas?.find((q) => q.user === user)
          const runs = override?.concurrency ?? status.perUser
          const workspaces = override?.workspaces ?? status.perUserWorkspaces
          const owned = status.environments.filter((e) => e.user === user)
          return (
            <form
              key={JSON.stringify([user, runs, workspaces])}
              className="mt-3 flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                const fields = new FormData(event.currentTarget)
                void save(user, {
                  concurrency: Number(fields.get('runs')),
                  workspaces: Number(fields.get('workspaces')),
                })
              }}
            >
              <div className="w-full break-all">
                {user} · {owned.length}/{workspaces} ·{' '}
                {(owned.reduce((sum, e) => sum + e.bytes, 0) / 1048576).toFixed(1)} MiB
              </div>
              <label className="grid gap-1 text-caption">
                {t('connections.concurrentRuns')}
                <Input
                  required
                  type="number"
                  inputSize="sm"
                  name="runs"
                  min={1}
                  max={status.slots}
                  defaultValue={runs}
                />
              </label>
              <label className="grid gap-1 text-caption">
                {t('connections.maxWorkspaces')}
                <Input
                  required
                  type="number"
                  inputSize="sm"
                  name="workspaces"
                  min={1}
                  max={capacity.maxWorkspaces}
                  defaultValue={workspaces}
                />
              </label>
              <Button type="submit" size="sm" disabled={busy}>
                {t('common.save')}
              </Button>
              <Button type="button" size="sm" disabled={busy} onClick={() => changeAccess(user, action)}>
                {t(`connections.env_${action}`)}
              </Button>
              {override && (
                <Button type="button" size="sm" variant="bare" disabled={busy} onClick={() => void save(user, null)}>
                  {t('connections.defaultLimits')}
                </Button>
              )}
            </form>
          )
        })}
      </details>
    </div>
  )
}
