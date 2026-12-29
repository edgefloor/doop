import { useEffect, useRef, useState } from 'react'
import { useStore as useDraftStore } from 'zustand'
import { discardHtmlDraft, saveHtmlDraft } from '../hooks/use-frame-html-editor'
import { editorSession, type HtmlChange } from '../lib/editorSession'
import { useFrameSaves } from '../lib/frameSaves'
import { useT } from '../lib/i18n'
import { navigate } from '../lib/navigate'
import { frameHtmlReady } from '../lib/pages'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { cn } from '../lib/utils'
import { showFrames } from '../lib/ws'
import { ConfirmDialog } from './ui/alert-dialog'
import { Button } from './ui/button'
import { AlertIcon, CopyIcon, SyncIcon } from './ui/icons'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { AuthCard, AuthCardText, AuthScreen } from './ui/screen'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { Textarea } from './ui/textarea'

/* A draft belongs to this visit even if the Inspector closed, the frame was
   deleted, or the editor lost write access. Keep the way back in the title. */
export function CanvasSaveStatus({ connected, readOnly }: { connected: boolean; readOnly: boolean }) {
  const t = useT()
  const pending = useFrameSaves((state) => Object.keys(state.pending).length > 0)
  const count = useDraftStore(
    editorSession().htmlDrafts,
    (drafts) => Object.values(drafts).filter((draft) => draft.state === 'dirty' && draft.failure).length,
  )
  const [open, setOpen] = useState(false)
  const review = t('inspector.reviewDrafts', { count })
  return (
    <>
      {!connected && (
        <span role="status" title={t('canvas.reconnecting')} className="shrink-0 whitespace-nowrap text-accent-ink">
          <SyncIcon className="size-3.5 motion-safe:animate-spin sm:hidden" aria-hidden />
          <span className="max-sm:sr-only">{t('canvas.reconnecting')}</span>
        </span>
      )}
      {count > 0 ? (
        <Button
          variant="bare"
          size="sm"
          className="gap-1.5 bg-warning/10 px-2 text-warning-ink hover:bg-warning/20 hover:text-warning-ink phone:h-9 phone:min-w-9"
          aria-haspopup="dialog"
          aria-label={review}
          title={review}
          onClick={() => setOpen(true)}
        >
          <AlertIcon size="rail" />
          <span className="max-sm:hidden">{t('inspector.unsaved')}</span>
          {count > 1 && count}
        </Button>
      ) : !readOnly && pending ? (
        <span role="status" className="ml-1 whitespace-nowrap text-ink-soft">
          {connected && <SyncIcon className="hidden size-3.5 motion-safe:animate-spin max-sm:inline" aria-hidden />}
          <span className="max-sm:sr-only">{t('inspector.saving')}</span>
        </span>
      ) : (
        !readOnly &&
        connected && (
          <span className="ml-1 whitespace-nowrap text-ink-faint max-xl:hidden">{t('canvas.autoSaved')}</span>
        )
      )}
      {open && <HtmlDraftRecovery onClose={() => setOpen(false)} />}
    </>
  )
}

/* A 4404 ends the room, but the last canvas snapshot may still look editable.
   Include pending edits too, even if a save has yet to report its failure. */
export function MissingCanvas({ canvasId }: { canvasId: string }) {
  const t = useT()
  const count = useDraftStore(
    editorSession().htmlDrafts,
    (drafts) => Object.values(drafts).filter((draft) => draft.state === 'dirty').length,
  )
  const [open, setOpen] = useState(false)
  const review = count === 1 ? t('inspector.reviewHtml') : t('inspector.reviewDrafts', { count })
  return (
    <AuthScreen>
      <AuthCard title={t('canvas.notFoundTitle')} align="center">
        <AuthCardText>{count ? t('inspector.canvasGone') : t('canvas.notFoundBody', { id: canvasId })}</AuthCardText>
        {count > 0 && (
          <Button
            variant="primary"
            aria-haspopup="dialog"
            aria-label={review}
            className="whitespace-normal phone:min-h-10"
            onClick={() => setOpen(true)}
          >
            {review}
          </Button>
        )}
        <Button
          className="self-center phone:min-h-10"
          variant={count ? 'bare' : 'default'}
          onClick={() => navigate('/')}
        >
          {t('canvas.backToCanvases')}
        </Button>
      </AuthCard>
      {open && <HtmlDraftRecovery copyOnly onClose={() => setOpen(false)} />}
    </AuthScreen>
  )
}

export function HtmlDraftRecovery({
  frameId,
  copyOnly = false,
  onClose,
}: {
  frameId?: string
  copyOnly?: boolean
  onClose: () => void
}) {
  const t = useT()
  const drafts = useDraftStore(editorSession().htmlDrafts)
  const opener = useRef<HTMLElement | null>(null)
  const [id, setSelected] = useState(
    () =>
      frameId ??
      Object.keys(drafts).find((key) => {
        const draft = drafts[key]
        return draft?.state === 'dirty' && (copyOnly || draft.failure)
      }),
  )
  const ids = Object.keys(drafts).filter((key) => {
    const draft = drafts[key]
    return draft?.state === 'dirty' && (copyOnly || draft.failure || key === id)
  })
  const draft = id ? drafts[id] : undefined
  // Only the mounted review can close its parent when its own save finishes.
  // An earlier retry may still be running while a different review is open.
  const resolved = draft?.state !== 'dirty'
  useEffect(() => {
    if (resolved) onClose()
  }, [resolved, onClose])
  if (!id || resolved) return null
  return (
    <Modal
      onClose={onClose}
      size={!copyOnly && draft.remote ? 'xl' : 'md'}
      onOpenAutoFocus={() => {
        if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
      }}
      onCloseAutoFocus={() => opener.current?.focus({ preventScroll: true })}
    >
      <ModalTitle className="truncate">{t('inspector.reviewHtml')}</ModalTitle>
      {ids.length > 1 ? (
        <Select disabled={!copyOnly && !draft.failure} value={id} onValueChange={setSelected}>
          <SelectTrigger className="mt-3 w-full" aria-label={t('inspector.frameName')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ids.map((key) => (
              <SelectItem key={key} value={key}>
                <DraftName id={key} />
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <p className="mt-1 truncate text-copy font-medium">
          <DraftName id={id} />
        </p>
      )}
      <Review key={id} id={id} draft={draft} copyOnly={copyOnly} />
    </Modal>
  )
}

function DraftName({ id }: { id: string }) {
  const name = useStore((s) => s.canvas?.frames.find((f) => f.id === id)?.name)
  const draft = useDraftStore(editorSession().htmlDrafts, (drafts) => drafts[id])
  return name || (draft?.state === 'dirty' && draft.name) || id
}

function Review({ id, draft, copyOnly }: { id: string; draft: HtmlChange; copyOnly: boolean }) {
  const t = useT()
  const session = editorSession()
  const canEdit = useStore(canEditOpenCanvas)
  const present = useStore((s) => s.canvas?.frames.some((f) => f.id === id))
  const ready = useStore((s) => frameHtmlReady(s, id) && !s.streams[id])
  const [confirm, setConfirm] = useState<'replace' | 'discard'>()
  const [changedAgain, setChangedAgain] = useState(false)
  const [copied, setCopied] = useState<'done' | 'failed'>()
  const remote = copyOnly ? undefined : draft.remote
  const saving = !draft.failure
  const writable = !copyOnly && canEdit && present
  // A rejoin may have brought only the active page. Request the reviewed
  // frame while the dialog is open, without moving the camera or selection.
  useEffect(() => {
    if (!copyOnly) return showFrames([id])
  }, [id, copyOnly])
  // The dialog now carries the failure. Its toast would cover the phone controls.
  useEffect(() => {
    if (draft.notice && useStore.getState().notice === draft.notice) useStore.setState({ notice: null })
  }, [draft.notice])

  async function save() {
    await saveHtmlDraft(id, draft)
    const result = session.htmlDrafts.getState()[id]
    if (remote && result?.state === 'dirty' && result.remote) setChangedAgain(true)
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(draft.html)
      if (session.htmlDrafts.getState()[id] === draft) setCopied('done')
    } catch {
      setCopied('failed')
    }
  }
  function description() {
    if (copyOnly) return t('inspector.visitOnly')
    if (!present) return t('stage.compareMissing')
    if (!canEdit) return t('canvas.viewOnly')
    if (saving) return t('inspector.saving')
    if (!ready) return t('stage.pageLoading')
    if (remote && changedAgain) return t('inspector.changedAgain')
    if (remote) return t('inspector.mergeHint')
    return draft.notice?.text ?? t('inspector.draftFailed')
  }
  return (
    <>
      <ModalLede role="status" className={cn('mt-2 wrap-anywhere', changedAgain && 'text-warning-ink')}>
        {description()}
      </ModalLede>
      <div className={cn('mt-4 grid gap-3', remote && 'sm:grid-cols-2')}>
        {remote && (
          <label className="grid min-w-0 gap-1.5 text-body font-medium">
            {t('inspector.savedHtml')}
            <Textarea
              variant="code"
              key={remote.updatedAt}
              className="h-[20dvh] rounded-control font-normal focus:ring-2 focus:ring-brand sm:h-[30dvh]"
              spellCheck={false}
              readOnly
              value={remote.html}
            />
          </label>
        )}
        <div className="grid min-w-0 gap-1.5">
          <div className="flex items-center justify-between gap-2 text-body font-medium">
            {t('inspector.yourDraft')}
            <Button
              size={copyOnly ? 'md' : 'inline'}
              variant={copyOnly ? 'primary' : 'bare'}
              className="phone:min-h-9"
              onClick={copy}
            >
              <CopyIcon size="rail" />
              {copied === 'done' ? t('common.copied') : t('common.copy')}
            </Button>
          </div>
          <Textarea
            aria-label={t('inspector.yourDraft')}
            variant="code"
            className="h-[20dvh] rounded-control focus:ring-2 focus:ring-brand sm:h-[30dvh]"
            spellCheck={false}
            readOnly={!writable || saving}
            value={draft.html}
            onChange={(e) => {
              if (session.htmlDrafts.getState()[id] !== draft) return
              setCopied(undefined)
              session.htmlDrafts.setState({ [id]: { ...draft, html: e.target.value } })
            }}
          />
        </div>
      </div>
      {copied === 'failed' && (
        <p role="alert" className="mt-2 text-body text-accent-ink">
          {t('inspector.copyHtmlFailed')}
        </p>
      )}
      {!copyOnly && (
        <>
          <p className="mt-3 text-body text-ink-soft">{t('inspector.visitOnly')}</p>
          <ModalActions>
            <Button
              variant="bare-danger"
              className="phone:min-h-10"
              disabled={saving}
              onClick={() => setConfirm('discard')}
            >
              {t('inspector.discardHtml')}
            </Button>
            {writable && (
              <Button
                variant="primary"
                className="phone:min-h-10"
                disabled={saving || !ready}
                onClick={() => (remote ? setConfirm('replace') : void save())}
              >
                {saving ? t('inspector.saving') : remote ? t('inspector.applyDraft') : t('common.retry')}
              </Button>
            )}
          </ModalActions>
        </>
      )}
      {confirm && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirm(undefined)
          }}
          title={confirm === 'replace' ? t('inspector.applyDraft') : t('inspector.discardHtml')}
          description={confirm === 'replace' ? t('inspector.replaceHint') : t('inspector.discardHtmlHint')}
          confirmLabel={confirm === 'replace' ? t('inspector.applyDraft') : t('inspector.discardHtml')}
          destructive={confirm === 'discard'}
          onConfirm={() => {
            if (confirm === 'replace') void save()
            else discardHtmlDraft(id, draft)
          }}
        />
      )}
    </>
  )
}
