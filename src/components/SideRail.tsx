import type { CSSProperties } from 'react'
import { canEditOpenCanvas, useStore, type PanelTab } from '../lib/store'
import { agentActivity } from '../lib/agentActivity'
import { useOpenThreadCount } from '../lib/comments'
import { navigate } from '../lib/navigate'
import { cn } from '@/lib/utils'
import { Tooltip } from './ui/tooltip'
import { Toolbar, ToolbarButton, ToolbarControl, ToolbarDot } from './ui/toolbar'
import { offersFeedback, openFeedback } from '../lib/feedback'
import { currentMe } from '../lib/me'
import {
  BookOpenIcon,
  CommentIcon,
  GearIcon,
  HelpIcon,
  MegaphoneIcon,
  PulseIcon,
  SlidersIcon,
  SparkIcon,
} from './ui/icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import { DOCS_URL } from '../lib/siteLinks'
import { openSupportChat } from '../lib/posthog'
import { AccountMenu } from './DashShell'
import { useT } from '../lib/i18n'

/** Inspector and activity share a palette. Each group disappears
 *  when its panel opens. Account controls stay at the foot of the column. */
export function SideRail({
  style,
  agentsOpen,
  onToggleAgents,
  inspectorOpen,
  inspectorAvailable,
  inspectTarget = 'frame',
  onToggleInspector,
  docked = false,
  guest = false,
}: {
  /** carries `right`, so the islands follow the panels as they open */
  style: CSSProperties
  docked?: boolean
  /** a signed-out visitor: no panels to open, no settings, no name to change */
  guest?: boolean
  agentsOpen: boolean
  onToggleAgents: () => void
  inspectorOpen: boolean
  /** the properties slot has something to show: a frame, or the page itself */
  inspectorAvailable: boolean
  /** what the slot would open: the picked element, the selected frame, or the page's settings */
  inspectTarget?: 'element' | 'frame' | 'page'
  onToggleInspector: () => void
}) {
  const t = useT()
  const setPanelTab = useStore((s) => s.setPanelTab)
  const openTab = (tab: PanelTab) => {
    setPanelTab(tab)
    onToggleAgents()
  }
  const showInspector = inspectorAvailable && !inspectorOpen
  const showTabs = !agentsOpen && !guest
  const island = cn('pointer-events-auto shrink-0', docked && 'rounded-none bg-transparent shadow-none')

  return (
    <div
      className={cn(
        'absolute inset-y-0 z-[38] flex flex-col items-center overflow-y-auto [scrollbar-width:none]',
        docked
          ? 'pointer-events-auto w-10 scroll-py-1.5 border-l border-line-soft bg-surface pb-3'
          : 'pointer-events-none -mr-10 scroll-pt-4 scroll-pb-5 gap-2.5 px-10 pt-2.5 pb-3.5',
      )}
      style={style}
    >
      {(showInspector || showTabs) && (
        /* Reserve the expanded height (39px inspector + 128px activity) so opening
           a panel never moves the next shortcut. Yield that space on short screens. */
        <div className={docked ? 'shrink-0' : 'my-auto basis-[167px]'}>
          <div className={cn(!docked && 'rounded-card bg-surface shadow-float')}>
            {showInspector && (
              <Toolbar
                aria-label={t('canvas.canvasPanels')}
                orientation="vertical"
                className={cn(
                  'pointer-events-auto rounded-none bg-transparent shadow-none',
                  showTabs && 'border-b border-line-soft',
                )}
              >
                <ToolbarControl
                  label={
                    inspectTarget === 'element'
                      ? t('canvas.inspectElement')
                      : inspectTarget === 'frame'
                        ? t('canvas.inspectFrame')
                        : t('canvas.pageSettings')
                  }
                  onClick={onToggleInspector}
                >
                  <SlidersIcon />
                </ToolbarControl>
              </Toolbar>
            )}
            {showTabs && (
              <Toolbar
                aria-label={t('canvas.canvasActivity')}
                orientation="vertical"
                className="pointer-events-auto rounded-none bg-transparent shadow-none"
              >
                <PanelTabButtons onOpen={openTab} />
              </Toolbar>
            )}
          </div>
        </div>
      )}
      <Toolbar
        aria-label={t('shell.account')}
        orientation="vertical"
        className={cn(island, 'gap-1.5', (docked || (!showInspector && !showTabs)) && 'mt-auto')}
      >
        {!guest && (
          <ToolbarControl label={t('shell.settings')} onClick={() => navigate('/settings')}>
            <GearIcon />
          </ToolbarControl>
        )}
        <DropdownMenu>
          <Tooltip label={t('canvas.help')} side="left">
            <DropdownMenuTrigger asChild>
              <ToolbarButton
                aria-label={t('canvas.help')}
                className="data-[state=open]:bg-paper-deep data-[state=open]:text-ink"
              >
                <HelpIcon />
              </ToolbarButton>
            </DropdownMenuTrigger>
          </Tooltip>
          <DropdownMenuContent side="left" align="end" width="sm">
            {DOCS_URL && (
              <DropdownMenuItem asChild>
                <a href={DOCS_URL} target="_blank" rel="noopener noreferrer">
                  <BookOpenIcon /> {t('canvas.docs')}
                </a>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => openSupportChat()}>
              <CommentIcon /> {t('canvas.contactSupport')}
            </DropdownMenuItem>
            {/* read when the menu opens, by which time /api/me has answered */}
            {!guest && offersFeedback(currentMe()) && (
              <DropdownMenuItem onSelect={openFeedback}>
                <MegaphoneIcon /> {t('shell.sendFeedback')}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {/* the same account menu the dashboard rail opens, rather than
            jumping straight into renaming */}
        {!guest && <AccountMenu face side="left" align="end" />}
      </Toolbar>
    </div>
  )
}

/** One button per tab of the Agents panel — agents, comments, activity,
 *  memory — each opening the panel on that tab, with a live dot while an
 *  agent works or a message waits. Someone who cannot edit gets comments
 *  only: the agents, the activity feed and memory are the editors' tools. The desktop island stacks them; on phones
 *  they run along the top-right corner as their own island. */
function PanelTabButtons({
  onOpen,
  tooltipSide = 'left',
}: {
  onOpen: (tab: PanelTab) => void
  tooltipSide?: 'left' | 'bottom'
}) {
  const t = useT()
  const working = useStore((s) => agentActivity(s).agentCount)
  const proposalPending = useStore((s) => s.proposals.some((p) => p.status === 'pending'))
  const openThreads = useOpenThreadCount()
  const canEdit = useStore(canEditOpenCanvas)
  const comments = (
    <ToolbarControl
      side={tooltipSide}
      label={openThreads ? t('canvas.commentsOpen', { open: openThreads }) : t('canvas.comments')}
      onClick={() => onOpen('comments')}
    >
      <CommentIcon />
      {openThreads > 0 && <ToolbarDot className="bg-brand" />}
    </ToolbarControl>
  )
  if (!canEdit) return comments
  return (
    <>
      <ToolbarControl
        side={tooltipSide}
        label={working ? t('canvas.agentsWorking', { working }) : t('canvas.agents')}
        onClick={() => onOpen('tasks')}
      >
        <SparkIcon />
        {working > 0 && <ToolbarDot className="bg-success" />}
      </ToolbarControl>
      {comments}
      <ToolbarControl side={tooltipSide} label={t('canvas.activity')} onClick={() => onOpen('activity')}>
        <PulseIcon />
      </ToolbarControl>
      <ToolbarControl
        side={tooltipSide}
        label={proposalPending ? t('canvas.memorySuggestion') : t('canvas.memory')}
        onClick={() => onOpen('memory')}
      >
        <BookOpenIcon />
        {proposalPending && <ToolbarDot className="bg-brand" />}
      </ToolbarControl>
    </>
  )
}

/** On touch layouts these shortcuts share a row with zoom. */
export function MobilePanelTabs({ onOpen }: { onOpen: (tab: PanelTab) => void }) {
  const t = useT()
  return (
    <Toolbar
      aria-label={t('canvas.canvasPanels')}
      className="h-10 shrink-0 p-1 [&_button]:size-8 max-[360px]:[&_button]:w-7 [&_button_svg]:size-4"
    >
      <PanelTabButtons onOpen={onOpen} tooltipSide="bottom" />
    </Toolbar>
  )
}
