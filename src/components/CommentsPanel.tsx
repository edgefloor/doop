import { agentDisplayName, commentAuthor } from '../lib/roleDisplayName'
import { memo, useEffect, useMemo, useRef } from 'react'
import { colorFor, type ElementComment } from '../../shared/types'
import { Avatar } from './ui/avatar'
import { useCommentReply } from '../hooks/use-comment-reply'
import { readCanvasLayout } from '../hooks/use-mobile'
import { canCommentOpenCanvas, useStore } from '../lib/store'
import { useThreadActions } from './useThreadActions'
import { timeAgo } from '../lib/time'
import { isComposingEnter } from '../lib/keys'
import { isCanvasComment } from '../../shared/comments'
import { canvasThreads, matchThread, threadState, type CommentThreadGroup } from '../lib/comments'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'
import { Pressable } from './ui/pressable'
import { PanelBody } from './ui/panel'
import { SearchField } from './ui/search-field'
import { MenuButton } from './ui/menu-button'
import { IconButton } from './ui/icon-button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from './ui/dropdown-menu'
import { CheckIcon, ChevronRightIcon, LinkIcon, XIcon } from './ui/icons'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu'
import { MentionText, useMentionPicker } from './MentionPicker'
import { copyCommentLink } from '../lib/commentLink'
import { Disclosure } from './ui/collapsible'
import { useT } from '../lib/i18n'

const emptyNote = 'px-4 py-6 text-center text-label text-ink-faint'

/* The sheet closes when a phone opens a pin. Keep the search and scope with
   this canvas so reopening it returns to the same set of conversations. */
export function CommentsPanel() {
  const comments = useStore((s) => s.comments)
  const canvas = useStore((s) => s.canvas)
  const activePageId = useStore((s) => s.activePageId)
  const openId = useStore((s) => s.openCommentThreadId)
  const canComment = useStore(canCommentOpenCanvas)
  const { query, pageOnly, filter } = useStore((s) => s.commentFilters)
  const update = useStore((s) => s.setCommentFilters)
  const field = useRef<HTMLInputElement>(null)
  const t = useT()
  const multiple = (canvas?.pages?.length ?? 0) > 1
  const threads = useMemo(() => canvasThreads(comments, canvas), [comments, canvas])
  const needle = query.trim()
  const results = useMemo(() => {
    const matches = { open: [] as ThreadMatch[], resolved: [] as ThreadMatch[] }
    for (const thread of threads) {
      if (pageOnly && activePageId && thread.page.id !== activePageId) continue
      const message = matchThread(thread, needle)
      if (message) matches[threadState(thread)].push({ thread, message })
    }
    return matches
  }, [threads, pageOnly, activePageId, needle])

  if (!threads.length) {
    return (
      <PanelBody className="py-2">
        <div className={emptyNote}>{canComment ? t('stage.noComments') : t('stage.noCommentsViewer')}</div>
      </PanelBody>
    )
  }

  return (
    <>
      <div className="flex items-center gap-1 px-2.5 pt-2">
        <SearchField
          ref={field}
          className="min-w-0 flex-1 phone:h-10"
          placeholder={t('stage.searchComments')}
          aria-label={t('stage.searchComments')}
          value={query}
          onChange={(e) => update({ query: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query && !e.nativeEvent.isComposing) {
              e.stopPropagation()
              update({ query: '' })
            }
          }}
          trailing={
            query && (
              <IconButton
                size="sm"
                className="-mr-1.5 phone:size-9"
                aria-label={t('rail.clearSearch')}
                onClick={() => {
                  update({ query: '' })
                  field.current?.focus()
                }}
              >
                <XIcon size={13} />
              </IconButton>
            )
          }
        />
        {multiple && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <MenuButton variant="quiet" className="phone:h-10">
                {t(pageOnly ? 'stage.thisPage' : 'stage.allPages')}
              </MenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent width="sm">
              <DropdownMenuRadioGroup
                value={pageOnly ? 'page' : 'all'}
                onValueChange={(scope) => update({ pageOnly: scope === 'page' })}
              >
                <DropdownMenuRadioItem value="all">{t('stage.allPages')}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="page">{t('stage.thisPage')}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div role="group" aria-label={t('stage.commentFilter')} className="flex gap-0.5 px-2.5 pt-2 pb-1">
        <FilterTab active={filter === 'open'} count={results.open.length} onClick={() => update({ filter: 'open' })}>
          {t('stage.filterOpen')}
        </FilterTab>
        <FilterTab
          active={filter === 'resolved'}
          count={results.resolved.length}
          onClick={() => update({ filter: 'resolved' })}
        >
          {t('stage.filterResolved')}
        </FilterTab>
      </div>
      <PanelBody className="pb-2">
        {results[filter].length === 0 ? (
          <div role="status" className={emptyNote}>
            {needle
              ? t('stage.noMatchingComments')
              : t(filter === 'open' ? 'stage.noOpenThreads' : 'stage.noResolvedThreads')}
          </div>
        ) : (
          results[filter].map(({ thread, message }) => (
            <ThreadRow
              key={thread.root.id}
              thread={thread}
              active={thread.root.id === openId}
              showPage={multiple && !pageOnly}
              match={needle ? message : undefined}
            />
          ))
        )}
      </PanelBody>
    </>
  )
}

interface ThreadMatch {
  thread: CommentThreadGroup
  message: ElementComment
}

function FilterTab({
  active,
  count,
  children,
  onClick,
}: {
  active: boolean
  count: number
  children: string
  onClick: () => void
}) {
  return (
    <Pressable
      layout="inline"
      focus="ring"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'flex h-[26px] phone:h-10 items-center gap-1.5 rounded-row px-2 text-label transition-colors',
        active ? 'bg-paper-deep font-medium text-ink' : 'text-ink-soft hover:bg-sub hover:text-ink',
      )}
    >
      {children}
      <span className={cn('text-caption tabular-nums', active ? 'text-ink-soft' : 'text-ink-faint')}>{count}</span>
    </Pressable>
  )
}

/** One thread, in the same shape as a task row: who and when on the first
 *  line, the comment under it, then where it is pinned and how many replies.
 *  Open threads carry a reply field and a Resolve action. */
const ThreadRow = memo(function ThreadRow({
  thread,
  active,
  showPage,
  match,
}: {
  thread: CommentThreadGroup
  active: boolean
  showPage: boolean
  match?: ElementComment
}) {
  const { root, frame } = thread
  const resolved = threadState(thread) === 'resolved'
  /* a view link reads threads; it neither replies nor resolves */
  const canComment = useStore(canCommentOpenCanvas)
  const t = useT()
  const last = thread.replies.at(-1)
  const preview = match?.parentId ? match : resolved ? undefined : last
  const page = showPage ? thread.page.name : undefined
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active) row.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const actions = useThreadActions(root.id)
  const { reply: draft, onChange, onSend, persistedPicks, failed, sending } = useCommentReply(root, actions.reply)
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const mentions = useMentionPicker({ value: draft, onChange, fieldRef, persistedPicks })

  /* fly to the pin (its frame, or its point on the canvas) and pop it — the
     pin shows the whole conversation, this row is the index entry */
  const goToThread = () => {
    const s = useStore.getState()
    if (frame) {
      s.select(frame.id)
      s.requestFlyTo(frame.id)
    } else if (isCanvasComment(root)) {
      s.select(null)
      s.setActivePage(root.pageId)
      s.requestFlyToPoint(root.x, root.y)
    }
    if (readCanvasLayout() === 'phone') s.setAgentsOpen(false)
    s.setOpenCommentThread(root.id, match?.id)
  }

  return (
    <div ref={row} className="mx-1.5 py-1">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            title={frame ? t('stage.goToFrame', { name: frame.name }) : t('stage.goToPin')}
            onClick={goToThread}
            className={cn(
              'relative isolate grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-[2px] rounded-control px-1.5 py-2 text-label/4.5 hover:bg-sub has-focus-visible:bg-sub',
              active && 'bg-brand/5 ring-1 ring-inset ring-brand/20',
            )}
          >
            {/* The row opens its thread on a click anywhere; this button,
                behind the content, is the keyboard's way in. The comment
                text holds links (MentionText), which cannot sit inside a
                button, so the button lies under the content, not around it. */}
            <Pressable
              focus="none"
              className="absolute inset-0 -z-10 rounded-control"
              aria-current={active || undefined}
              aria-label={[
                `${commentAuthor(root)}: ${root.text}`,
                match?.parentId && `${commentAuthor(match)}: ${match.text}`,
                page,
                frame?.name,
              ]
                .filter(Boolean)
                .join(' · ')}
            />
            <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
              <Avatar name={commentAuthor(root)} color={colorFor(root.from)} size={18} />
              <b className="truncate font-medium text-ink">{commentAuthor(root)}</b>
            </span>
            <span className="text-caption text-ink-faint tabular-nums">
              {root.editedAt && <>{t('stage.commentEdited')} · </>}
              {timeAgo(root.at)}
            </span>
            {/* Keep the resolved archive readable without leaving the panel. */}
            <span className={cn('col-span-2 min-w-0 break-words pl-[24px] text-ink-soft', !resolved && 'line-clamp-3')}>
              <MentionText text={root.text} />
            </span>
            {preview && (
              <span className="col-span-2 ml-[24px] my-1 line-clamp-2 min-w-0 border-l-2 border-line pl-2 break-words text-ink-soft">
                <b className="font-medium text-ink">{commentAuthor(preview)}</b> <MentionText text={preview.text} />
              </span>
            )}
            {(page || frame || resolved || last) && (
              <span className="col-span-2 flex min-w-0 items-center gap-[7px] pl-[24px] text-caption text-ink-faint">
                {resolved && (
                  <span className="grid size-3 flex-none place-items-center rounded-full bg-ink text-paper">
                    <CheckIcon className="size-[8px]" strokeWidth={2.4} />
                  </span>
                )}
                {page && (
                  <span className="min-w-0 truncate" title={page}>
                    {page}
                  </span>
                )}
                {page && frame && <ChevronRightIcon size={11} className="-mx-1 shrink-0" />}
                {frame && (
                  <span className="min-w-0 truncate" title={frame.name}>
                    {frame.name}
                  </span>
                )}
                {!resolved && last && (
                  <span className="shrink-0">
                    {(page || frame) && '· '}
                    {t('stage.replies', { count: thread.replies.length })}
                  </span>
                )}
                {resolved && root.resolvedBy && (
                  <span className="min-w-0 truncate">
                    {page || frame ? '· ' : ''}
                    {t('stage.resolvedBy', { name: agentDisplayName(root.resolvedBy) })}
                  </span>
                )}
              </span>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => void copyCommentLink(root)}>
            <LinkIcon size="rail" />
            {t('stage.copyCommentLink')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {resolved && thread.replies.length > 0 && (
        <Disclosure
          label={t('stage.replies', { count: thread.replies.length })}
          className="py-1 pr-1.5 pl-[30px] text-label text-ink-soft"
        >
          <ol className="space-y-3" aria-label={t('stage.resolvedReplies')}>
            {thread.replies.map((reply) => (
              <li key={reply.id}>
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-ink">{commentAuthor(reply)}</span>
                  <span className="shrink-0 text-caption text-ink-faint">
                    {reply.editedAt && <>{t('stage.commentEdited')} · </>}
                    {timeAgo(reply.at)}
                  </span>
                </div>
                <p className="whitespace-pre-wrap break-words">
                  <MentionText text={reply.text} />
                </p>
              </li>
            ))}
          </ol>
        </Disclosure>
      )}
      {!resolved && canComment && !active && (
        <div className="flex items-center gap-1.5 py-1 pr-1.5 pl-[30px]">
          <div className="relative min-w-0 flex-1">
            <Textarea
              ref={fieldRef}
              variant="bare"
              rows={1}
              enterKeyHint="send"
              className="block field-sizing-content min-h-7 max-h-24 phone:min-h-10 w-full min-w-0 rounded-row bg-surface px-2.5 py-1.5 shadow-ring focus:shadow-elevation-1-focus desktop:text-label"
              placeholder={t('stage.replyEllipsis')}
              aria-label={t('stage.replyTo', { name: commentAuthor(root) })}
              value={draft}
              disabled={sending || actions.resolving}
              onChange={(e) => {
                onChange(e.target.value)
                mentions.onCaret(e)
              }}
              {...mentions.fieldProps}
              onKeyDown={(e) => {
                if (mentions.onKeyDown(e)) return
                if (e.key === 'Enter' && !e.shiftKey && !isComposingEnter(e)) {
                  e.preventDefault()
                  void onSend(mentions.picked(draft))
                }
              }}
            />
            {mentions.list}
          </div>
          {draft.trim() ? (
            <Button
              size="sm"
              variant="primary"
              className="h-7 phone:h-10"
              disabled={sending}
              onClick={() => void onSend(mentions.picked(draft))}
            >
              {t(sending ? 'stage.posting' : 'stage.reply')}
            </Button>
          ) : (
            <Button
              variant="bare"
              className="h-7 phone:h-10 flex-none gap-1 rounded-row px-2 text-label font-normal"
              title={t('stage.markResolved')}
              disabled={actions.resolving}
              aria-busy={actions.resolving}
              onClick={() => void actions.resolve()}
            >
              <CheckIcon className="size-3.5" />
              {t('stage.resolve')}
            </Button>
          )}
        </div>
      )}
      {failed && !active && canComment && (
        <div role="alert" className="pl-[30px] text-caption text-accent-ink">
          {t('stage.replyFailed')}
        </div>
      )}
    </div>
  )
})
