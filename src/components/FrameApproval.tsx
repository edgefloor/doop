import { useId, useState } from 'react'
import type { Frame } from '../../shared/types'
import {
  DEFAULT_FRAME_STATUSES,
  FRAME_STATUS_CATEGORIES,
  frameStatusOf,
  isApproved,
  isReopened,
  isSignOff,
  type FrameStatus,
  type FrameStatusCategory,
} from '../../shared/frameStatuses'
import { setFramesStatus, useFrameStatuses } from '../lib/frameApproval'
import { canApproveOpenCanvas, hasUnconfirmedDesign, useStore } from '../lib/store'
import { getLocale, useT, type PlainMessageKey, type Translate } from '../lib/i18n'
import { useFrameSaves } from '../lib/frameSaves'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Dot } from './ui/dot'
import { ArrowRightIcon, ClockIcon } from './ui/icons'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from './ui/select'
import { Spinner } from './ui/toast'

export const CATEGORY_LABEL: Record<FrameStatusCategory, PlainMessageKey> = {
  draft: 'stage.statusCategoryDraft',
  review: 'stage.statusCategoryReview',
  approved: 'stage.statusCategoryApproved',
  done: 'stage.statusCategoryDone',
}

const CATEGORY_HINT: Record<FrameStatusCategory, PlainMessageKey> = {
  draft: 'stage.statusHintDraft',
  review: 'stage.statusHintReview',
  approved: 'stage.statusHintApproved',
  done: 'stage.statusHintDone',
}

/** Who set the frame's status (and through which agent), and when; for a
 *  sign-off an edit reopened, who had approved it. */
function statusLine(t: Translate, frame: Frame, format?: Intl.DateTimeFormatOptions): string | undefined {
  const approval = frame.approval
  if (!approval) return undefined
  const name = approval.approvedVia
    ? t('stage.approverVia', { name: approval.approvedBy, agent: approval.approvedVia })
    : approval.approvedBy
  const vars = { name, date: new Date(approval.approvedAt).toLocaleString(getLocale(), format) }
  return isReopened(approval) ? t('stage.previouslyApprovedByOn', vars) : t('stage.statusSetByOn', vars)
}

export function StatusDot({ status }: { status: FrameStatus }) {
  return <Dot size="md" style={{ color: status.color }} />
}

/** The frame's status as a tag, shown once it has left the first draft status. */
export function FrameApprovalBadge({ frame, compact = false }: { frame: Frame; compact?: boolean }) {
  if (!frame.approval) return null
  return <StatusBadge frame={frame} compact={compact} />
}

function StatusBadge({ frame, compact }: { frame: Frame; compact: boolean }) {
  const t = useT()
  const statuses = useFrameStatuses()
  const saving = useFrameSaves((s) => !!s.pending[frame.id])
  const unconfirmed = useStore((s) => {
    if (s.tool !== 'inspect' || !isApproved(frame.approval)) return false
    if (saving || s.streams[frame.id]) return true
    // Layers keeps the pre-resize object so a drag doesn't redraw the tree.
    const current = s.canvas?.frames.find((f) => f.id === frame.id)
    return !current || hasUnconfirmedDesign(current)
  })
  if (unconfirmed) return null
  const status = frameStatusOf(frame.approval, statuses)
  const reopened = isReopened(frame.approval)
  const label = reopened ? t('stage.changedSinceApproval') : status.name
  return (
    <Badge
      tone={reopened ? 'banned' : 'outline'}
      className="shrink-0"
      title={`${label} · ${statusLine(t, frame)}`}
      aria-label={label}
      data-status={status.id}
    >
      {reopened ? <ClockIcon className="size-3" aria-hidden /> : <StatusDot status={status} />}
      {!compact && label}
    </Badge>
  )
}

/** Keep sign-off tied to the revision visible when the picker opened. A remote
 *  edit can land while a reviewer has their finger over Approved. */
export function FrameApprovalControl({
  frame,
  hasUnsavedChanges = false,
  onHistory,
}: {
  frame: Frame
  hasUnsavedChanges?: boolean
  onHistory: () => void
}) {
  const t = useT()
  const descriptionId = useId()
  const statuses = useFrameStatuses()
  const [saving, setSaving] = useState(false)
  const [openedAt, setOpenedAt] = useState<number | null>(null)
  const streaming = useStore((s) => !!s.streams[frame.id])
  const approver = useStore(canApproveOpenCanvas)
  const pendingSave = useFrameSaves((s) => !!s.pending[frame.id])
  const current = frameStatusOf(frame.approval, statuses)
  const reopened = isReopened(frame.approval)
  const line = statusLine(t, frame, { dateStyle: 'medium', timeStyle: 'short' })
  if (!approver && openedAt !== null) setOpenedAt(null)
  // A dirty HTML draft outlives a failed save. Waiting longer won't save it.
  let hold: string | undefined
  if (streaming || pendingSave) hold = t('stage.approvalWait')
  else if (hasUnsavedChanges) hold = t('stage.approvalUnsaved')
  else if (openedAt !== null && openedAt !== frame.updatedAt) hold = t('stage.approvalStale')

  async function pick(id: string) {
    const status = statuses.find((s) => s.id === id)
    // Radix also selects by typing on a closed trigger. A status change needs an explicit pick.
    if (!status || !approver || saving || openedAt === null || (isSignOff(status.category) && hold)) return
    setSaving(true)
    try {
      await setFramesStatus([frame], status)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-2 text-caption text-ink-soft">
      <div className="flex items-center justify-between gap-2">
        <span className="text-label text-ink-faint">{t('stage.status')}</span>
        <Select
          value={current.id}
          onValueChange={(id) => void pick(id)}
          open={openedAt !== null}
          onOpenChange={(open) => {
            if (!open || !saving) setOpenedAt(open ? frame.updatedAt : null)
          }}
          disabled={!approver}
        >
          <SelectTrigger
            size="sm"
            className="w-42 aria-busy:cursor-wait aria-busy:opacity-60 phone:h-10"
            aria-label={t('stage.status')}
            aria-describedby={descriptionId}
            // Stay focusable while saving so Radix can return the keyboard here, even on a conflict.
            aria-disabled={saving || !approver}
            aria-busy={saving}
            title={current.name}
          >
            <SelectValue>
              <span className="flex items-center gap-2">
                <StatusDot status={current} />
                <span className="truncate">{current.name}</span>
              </span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent
            align="end"
            className="max-w-[min(260px,calc(100vw-24px))]"
            onEscapeKeyDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <StatusOptions statuses={statuses} current={current} hold={hold} />
          </SelectContent>
        </Select>
      </div>
      <div id={descriptionId} className="flex flex-col gap-1 [overflow-wrap:anywhere]">
        {reopened && (
          <p className="flex items-center gap-1.5 text-label font-medium text-warning-ink">
            <ClockIcon size="rail" aria-hidden />
            {t('stage.changedSinceApproval')}
          </p>
        )}
        {line && <p className="text-balance">{line}</p>}
        {!approver ? (
          <p>{t('stage.approvalApproversOnly')}</p>
        ) : saving ? (
          <p role="status" className="flex items-center gap-1.5">
            <Spinner />
            {t('stage.saving')}
          </p>
        ) : hold ? (
          <p role="status">{hold}</p>
        ) : (
          !reopened && <p>{t(CATEGORY_HINT[current.category])}</p>
        )}
      </div>
      {reopened && (
        <Button variant="link" size="inline" className="self-start phone:min-h-10" onClick={onHistory}>
          {t('stage.approvalHistory')}
          <ArrowRightIcon size="rail" aria-hidden />
        </Button>
      )}
    </div>
  )
}

/** The defaults need only the sign-off divider. Custom names also need their category. */
function StatusOptions({
  statuses,
  current,
  hold,
}: {
  statuses: readonly FrameStatus[]
  current: FrameStatus
  hold?: string
}) {
  const t = useT()
  const groups = FRAME_STATUS_CATEGORIES.map((category) => ({
    category,
    items: statuses.filter((s) => s.category === category),
  })).filter((g) => g.items.length)
  const custom = statuses.some(
    (status, i) =>
      status.name !== DEFAULT_FRAME_STATUSES[i]?.name || status.category !== DEFAULT_FRAME_STATUSES[i]?.category,
  )
  return (
    <>
      {groups.map(({ category, items }) => (
        <SelectGroup key={category} aria-label={t(CATEGORY_LABEL[category])}>
          {category === 'approved' && (
            <>
              <SelectSeparator />
              {hold ? (
                <p role="status" className="max-w-52 px-2.5 py-1.5 text-caption text-ink-soft">
                  {hold}
                </p>
              ) : (
                !custom && <p className="px-2.5 py-1.5 text-caption text-ink-faint">{t('stage.signOff')}</p>
              )}
            </>
          )}
          {custom && (
            <div className="px-2.5 pt-1.5 pb-1 text-caption text-ink-faint">{t(CATEGORY_LABEL[category])}</div>
          )}
          {items.map((status) => (
            <SelectItem
              key={status.id}
              value={status.id}
              // Keep focus on an option disabled mid-pick so Enter cannot reach the canvas.
              tabIndex={-1}
              disabled={isSignOff(status.category) && !!hold && status.id !== current.id}
            >
              <span className="flex items-center gap-2 [overflow-wrap:anywhere]">
                <StatusDot status={status} />
                {status.name}
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      ))}
    </>
  )
}
