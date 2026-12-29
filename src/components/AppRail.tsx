import { useLearnVisible } from './learn/useLearnVisible'
import { templatesPath } from '../lib/tondoTemplates'
import { brandsPath } from '../lib/brands'
import { useTondo } from '../lib/tondo'
import { agentDisplayName } from '../lib/roleDisplayName'
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import type { CanvasMeta, WorkspaceSummary } from '../../shared/types'
import type { FolderSummary } from '../../shared/folders'
import { api } from '../lib/api'
import { authClient } from '../lib/auth'
import { navigate } from '../lib/navigate'
import type { HomeScope } from '../../shared/homeScope'
import { useRailDrawer } from '../lib/railDrawer'
import { timeAgo } from '../lib/time'
import { openCanvasTab } from '../lib/desktop'
import { useT } from '../lib/i18n'
import { MOBILE_QUERY } from '../hooks/use-mobile'
import { cn } from '@/lib/utils'
import { useCanvasPreferences } from '../lib/canvasPreferences'
import { FrameThumb } from './FramePreview'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from './ui/dropdown-menu'
import { AgentTile } from './AgentIcon'
import { AccountMenu } from './DashShell'
import { offersUpgrade, useMe } from '../lib/me'
import { openUpgrade } from '../lib/upgrade'
import { offersFeedback, openFeedback } from '../lib/feedback'
import { ResourceIcon } from './ResourceIcon'
import { CanvasSearchModal } from './CanvasSearchModal'
import { ConnectModal } from './ConnectModal'
import { Pressable } from './ui/pressable'
import { DashNavItem, DashSection, DashSidebar, DashSidebarBrand } from './ui/dash'
import { IconButton } from './ui/icon-button'
import { Button } from './ui/button'
import { Sheet, SheetContent, SheetTitle } from './ui/sheet'
import { MOD_KEY, pressedKey } from '../lib/keys'
import {
  ChevronDownIcon,
  BlocksIcon,
  BuildingIcon,
  CirclePlusIcon,
  CreditCardIcon,
  FolderIcon,
  FolderPlusIcon,
  GearIcon,
  GridIcon,
  GroupIcon,
  LinkIcon,
  LockIcon,
  PanelCollapseIcon,
  PanelExpandIcon,
  SearchIcon,
  TextIcon,
  TrashIcon,
  BotIcon,
  BookOpenIcon,
  UserIcon,
  UsersIcon,
  WorkflowIcon,
  MegaphoneIcon,
  RocketIcon,
} from './ui/icons'

/**
 * The signed-in shell's rail, as the home design draws it: canvases,
 * workspaces, resources, tools and agents in 12.5px rows, a search palette
 * and a collapse control up top, and the account face at the bottom. Every
 * dashboard page mounts the same one, so the chrome cannot drift between
 * Home, Automations, Integrations, Community and Workspace. Its rows are the
 * rail density of the dash primitives (ui/dash.tsx), which Settings and Admin
 * draw their own rails from, ending on the same RailFooter.
 *
 * It owns the search palette, the connect-an-agent modal and its collapsed
 * state (remembered per browser). A page that needs its own group passes it
 * as children, and it lands after Tools.
 *
 * The workspace in view opens under its row: its canvases, people and fonts,
 * plus plan & billing and settings for its owner and admins. On the
 * Workspace page those rows switch its pane in place (onWorkspacePane);
 * anywhere else they go to /w/<id>?pane=….
 *
 * Below md the same rail slides in as a drawer over the page; the header's
 * brand row (DashBrand) opens it, and any row that leads somewhere closes it.
 */

/** which row is lit: a home scope, a workspace or folder, or one of the other pages */
export type RailActive =
  | HomeScope
  | 'automations'
  | 'integrations'
  | 'connections'
  | 'community'
  | 'learn'
  | 'templates'
  | 'brands'
  | null

/** The workspace a scope is in, and the folder, when it names one. */
export function scopeParts(scope: RailActive): { workspaceId?: string; folderId?: string } {
  if (!scope?.startsWith('ws:')) return {}
  const [workspaceId, folderId] = scope.slice(3).split('/')
  return { workspaceId, ...(folderId ? { folderId } : {}) }
}

/** the Workspace page's panes, in the order the rail lists them */
export type WorkspacePane = 'members' | 'groups' | 'fonts' | 'agents' | 'libraries' | 'billing' | 'general'

const WORKSPACE_PANES: readonly WorkspacePane[] = [
  'members',
  'groups',
  'fonts',
  'agents',
  'libraries',
  'billing',
  'general',
]

/** the panes a workspace role may open: groups, billing and settings are for its owner and admins */
export function workspacePanesFor(role: WorkspaceSummary['role'] | undefined, hosted = false): WorkspacePane[] {
  if (hosted) return ['members', 'fonts', 'agents', 'libraries']
  return WORKSPACE_PANES.filter((p) => role !== 'member' || (p !== 'billing' && p !== 'general' && p !== 'groups'))
}

/* the open workspace's folders the last rail drew: a remount starts from them */
const lastFolders = new Map<string, FolderSummary[]>()

/** an agent that worked this recently is treated as still at the desk */
const LIVE_WINDOW = 5 * 60 * 1000
const RAIL_STORAGE_KEY = 'tondo-rail'

type RailLists = { userId: string; canvases: CanvasMeta[]; workspaces: WorkspaceSummary[] }

/* the lists the last rail showed: moving between pages remounts the rail, and
   starting from these instead of empty keeps its rows from blinking out until
   the next fetch answers */
let lastLists: RailLists | null = null

const loadSpaces = async () => (await api.listWorkspaces()).workspaces

/* Pages that supply null own the initial request, but don't report a rejected
   request to the rail. Search can recover independently if opened in that state.
   Keep the two requests separate so a failed workspace lookup never hides art. */
function useRailList<T>(
  userId: string | undefined,
  provided: T[] | null | undefined,
  load: () => Promise<T[]>,
  searching: boolean,
) {
  const [attempt, setAttempt] = useState(0)
  const [response, setResponse] = useState<{ userId: string; list: T[] | null }>()
  const fetchList = provided === undefined || (provided === null && searching)
  useEffect(() => {
    if (!fetchList || !userId) return
    let live = true
    load().then(
      (list) => {
        if (live) setResponse({ userId, list })
      },
      () => {
        if (live) setResponse({ userId, list: null })
      },
    )
    return () => {
      live = false
    }
  }, [userId, fetchList, load, attempt])

  if (response && (!fetchList || response.userId !== userId)) setResponse(undefined)
  const list = provided ?? (fetchList && response?.userId === userId ? response?.list : undefined)
  function retry() {
    setResponse(undefined)
    setAttempt((n) => n + 1)
  }
  return { list, retry }
}

function readRailOpen(): boolean {
  try {
    return localStorage.getItem(RAIL_STORAGE_KEY) !== 'narrow'
  } catch {
    return true
  }
}

export function AppRail({
  active,
  canvases,
  workspaces,
  folders,
  onScope,
  onSearchTrash,
  onCreateWorkspace,
  workspacePane,
  onWorkspacePane,
  searchShortcut = true,
  children,
}: {
  active: RailActive
  /** the lists the rail reads agents and the search palette from: fetched here when a page passes none
   *  (undefined); null while the page is still loading its own, which shows the last lists drawn */
  canvases?: CanvasMeta[] | null
  workspaces?: WorkspaceSummary[] | null
  /** the open workspace's folders, when the page has them (Home); fetched here otherwise */
  folders?: FolderSummary[] | null
  /** Home filters in place; any other page goes home with the scope in the URL */
  onScope?: (scope: HomeScope) => void
  onSearchTrash?: (query: string) => void
  onCreateWorkspace?: () => void
  /** the pane the Workspace page shows; unset elsewhere, where the workspace's canvases are in view */
  workspacePane?: WorkspacePane
  /** the Workspace page switches panes in place; any other page goes to it */
  onWorkspacePane?: (pane: WorkspacePane) => void
  /** off on a page whose own search owns ⌘K (the community gallery) */
  searchShortcut?: boolean
  children?: ReactNode
}) {
  const t = useT()
  const { feedback, upgrade } = useRailOffers()
  const hosted = useTondo()
  const { data: session } = authClient.useSession()
  const learnVisible = useLearnVisible(session?.user.id)
  const { pins, trash } = useCanvasPreferences(session?.user.id)
  const searching = useRailDrawer((s) => s.searching)
  const userId = session?.user.id
  /* Integrations and Automations pass [] while loading. */
  const supplied = canvases?.length === 0 && workspaces === undefined ? null : canvases
  const designs = useRailList(userId, supplied, api.listCanvases, searching)
  const teams = useRailList(userId, workspaces, loadSpaces, searching)
  const [previous] = useState(() => lastLists)
  const cached = previous?.userId === userId ? previous : null
  const all = useMemo(() => designs.list ?? cached?.canvases ?? [], [designs.list, cached])
  const list = useMemo(() => all.filter((c) => !trash.has(c.id)), [all, trash])
  const hidden = useMemo(
    () => (searching && designs.list && trash.size ? designs.list.filter((c) => trash.has(c.id)) : undefined),
    [designs.list, searching, trash],
  )
  const spaces = useMemo(() => teams.list ?? cached?.workspaces ?? [], [teams.list, cached])
  /* Only the rail rows can borrow a previous page's lists. The palette
     must never offer stale results while access is being checked. */
  useEffect(() => {
    if (userId && designs.list && teams.list) lastLists = { userId, canvases: designs.list, workspaces: teams.list }
  }, [userId, designs.list, teams.list])

  const [open, setOpen] = useState(readRailOpen)
  const drawer = useRailDrawer((s) => s.open)
  const setDrawer = useRailDrawer((s) => s.setOpen)
  const setMounted = useRailDrawer((s) => s.setMounted)
  /* tells DashHeader a rail is here to open; before paint, so the phone's
     brand row does not pop in a frame after the rest of the header */
  useLayoutEffect(() => {
    setMounted(true)
    return () => setMounted(false)
  }, [setMounted])
  /* widening past md hides the drawer panel but not its backdrop, so the
     drawer closes the moment the desktop rail takes over */
  useEffect(() => {
    const phone = window.matchMedia(MOBILE_QUERY)
    function onChange(e: MediaQueryListEvent) {
      if (!e.matches) setDrawer(false)
    }
    phone.addEventListener('change', onChange)
    return () => phone.removeEventListener('change', onChange)
  }, [setDrawer])
  const setSearching = useRailDrawer((s) => s.setSearching)
  const [connecting, setConnecting] = useState(false)
  /* a clock the render can read: an agent that just worked shows as live */
  const [now, setNow] = useState(0)
  useEffect(() => {
    const start = window.setTimeout(() => setNow(Date.now()), 0)
    const tick = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => {
      window.clearTimeout(start)
      window.clearInterval(tick)
    }
  }, [])

  /* ⌘K opens the search palette from anywhere in the shell */
  useEffect(() => {
    if (!searchShortcut) return
    function onKey(e: KeyboardEvent) {
      if (
        !e.defaultPrevented &&
        !e.isComposing &&
        pressedKey(e) === 'k' &&
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey
      ) {
        e.preventDefault()
        setSearching(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [searchShortcut, setSearching])

  function setRail(next: boolean) {
    setOpen(next)
    try {
      localStorage.setItem(RAIL_STORAGE_KEY, next ? 'wide' : 'narrow')
    } catch {
      /* private mode: the choice lives for this page only */
    }
  }

  /* every row that leads somewhere also puts the phone drawer away */
  function go(path: string) {
    setDrawer(false)
    navigate(path)
  }

  function scope(next: HomeScope) {
    setDrawer(false)
    if (onScope) onScope(next)
    else navigate(next === 'all' ? '/' : `/?scope=${encodeURIComponent(next)}`)
  }

  function createWorkspace() {
    if (hosted) return location.assign('/organization')
    setDrawer(false)
    if (onCreateWorkspace) onCreateWorkspace()
    else navigate('/?workspace=new')
  }

  function openPane(workspaceId: string, pane: WorkspacePane) {
    if (hosted && pane === 'members') return location.assign('/organization')
    setDrawer(false)
    if (onWorkspacePane) onWorkspacePane(pane)
    else navigate(`/w/${workspaceId}?pane=${pane}`)
  }

  /* the workspace in view, which opens its rows under its own */
  const { workspaceId: openWorkspace = null, folderId: activeFolder } = scopeParts(active)
  function openTemplates() {
    if (active === 'templates') setDrawer(false)
    else go(templatesPath(openWorkspace))
  }
  const openBrands = () => go(brandsPath(hosted?.org.id ?? openWorkspace ?? undefined))
  const currentSpace = spaces.find((space) => space.id === openWorkspace)
  const pinned = list.filter(
    (canvas) => pins.has(canvas.id) && (!openWorkspace || canvas.workspaceId === openWorkspace),
  )
  const folderKey = `${userId}:${openWorkspace}`
  const [fetchedFolders, setFetchedFolders] = useState<FolderSummary[] | null>(() =>
    openWorkspace ? (lastFolders.get(folderKey) ?? null) : null,
  )
  useEffect(() => {
    if (folders !== undefined || !openWorkspace) return
    let live = true
    api
      .listFolders(openWorkspace)
      .then((res) => {
        lastFolders.set(folderKey, res.folders)
        if (live) setFetchedFolders(res.folders)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [folders, openWorkspace, folderKey])
  const openFolders = useMemo(() => folders ?? fetchedFolders ?? [], [folders, fetchedFolders])
  useEffect(() => {
    if (openWorkspace && folders) lastFolders.set(folderKey, folders)
  }, [openWorkspace, folders, folderKey])
  /* the top-level folder the folder in view sits under, lit in the rail */
  const activeTop = useMemo(() => {
    let folder = openFolders.find((f) => f.id === activeFolder)
    for (let hops = 0; folder?.parentId && hops < 12; hops++) {
      const parent = folder.parentId
      folder = openFolders.find((f) => f.id === parent)
    }
    return folder?.id
  }, [openFolders, activeFolder])

  const paneRows = {
    members: { label: t('rail.workspacePeople'), icon: <UsersIcon size={17} /> },
    groups: { label: t('rail.workspaceGroups'), icon: <GroupIcon size={17} /> },
    fonts: { label: t('rail.workspaceFonts'), icon: <TextIcon size={17} /> },
    agents: { label: t('rail.workspaceAgents'), icon: <BotIcon size={17} /> },
    libraries: { label: t('rail.workspaceLibraries'), icon: <BookOpenIcon size={17} /> },
    billing: { label: t('rail.workspaceBilling'), icon: <CreditCardIcon size={17} /> },
    general: { label: t('rail.workspaceSettings'), icon: <GearIcon size={17} /> },
  } satisfies Record<WorkspacePane, { label: string; icon: ReactNode }>

  const searchLabel = searchShortcut
    ? t('rail.searchCanvasesShortcut', { shortcut: MOD_KEY + 'K' })
    : t('rail.searchCanvases')

  function openSearch() {
    setSearching(true)
  }

  function connect() {
    setDrawer(false)
    setConnecting(true)
  }

  function openCanvas(c: CanvasMeta) {
    if (!openCanvasTab(c.id, c.name)) navigate(`/c/${c.id}`)
  }

  /* every agent that has worked on these canvases, aggregated across them */
  const agents = useMemo(() => {
    const map = new Map<string, { name: string; lastAt: number; canvases: number }>()
    for (const c of list) {
      for (const a of c.agents ?? []) {
        const e = map.get(a.name)
        if (e) {
          e.canvases += 1
          e.lastAt = Math.max(e.lastAt, a.lastAt ?? 0)
        } else map.set(a.name, { name: a.name, lastAt: a.lastAt ?? 0, canvases: 1 })
      }
    }
    return [...map.values()].sort((x, y) => y.lastAt - x.lastAt).slice(0, 5)
  }, [list])

  const modals = (
    <>
      {connecting && <ConnectModal onClose={() => setConnecting(false)} />}
      {searching && (
        <CanvasSearchModal
          canvases={designs.list ? list : []}
          hidden={onSearchTrash ? hidden : undefined}
          onSearchTrash={onSearchTrash}
          workspaces={teams.list ?? undefined}
          loading={
            designs.list === undefined ||
            (designs.list !== null && teams.list === undefined && list.some((c) => c.workspaceId))
          }
          error={designs.list === null ? 'canvases' : teams.list === null ? 'workspaces' : undefined}
          onRetry={designs.list === null ? designs.retry : teams.retry}
          onClose={() => setSearching(false)}
          onOpen={(c) => {
            setSearching(false)
            openCanvas(c)
          }}
        />
      )}
    </>
  )

  const connectAction = (
    <DashNavItem density="rail" className="studio-connect" icon={<CirclePlusIcon size={16} />} onClick={connect}>
      {t('rail.connectAgent')}
    </DashNavItem>
  )

  const narrow = (
    <div key="narrow" data-icon-motion className="studio-compact flex min-h-full w-full flex-col items-center">
      <DashSidebarBrand onHome={() => go('/')} />
      <IconButton aria-label={t('rail.showSidebar')} onClick={() => setRail(true)}>
        <PanelExpandIcon width={17} height={17} strokeWidth={1.6} />
      </IconButton>
      <IconButton aria-label={searchLabel} aria-haspopup="dialog" onClick={openSearch}>
        <SearchIcon width={17} height={17} strokeWidth={1.6} />
      </IconButton>
      <Rule />
      <IconButton aria-label={t('rail.allCanvases')} on={active === 'all'} onClick={() => scope('all')}>
        <GridIcon size={17} />
      </IconButton>
      <IconButton aria-label={t('rail.ownedByMe')} on={active === 'mine'} onClick={() => scope('mine')}>
        <UserIcon size={17} />
      </IconButton>
      <IconButton aria-label={t('rail.sharedWithMe')} on={active === 'shared'} onClick={() => scope('shared')}>
        <UsersIcon size={17} />
      </IconButton>
      <Rule />
      {spaces.map((w) => (
        <div key={w.id} className="contents">
          <IconButton
            aria-label={w.name}
            on={openWorkspace === w.id && !workspacePane}
            onClick={() => scope(`ws:${w.id}`)}
          >
            <BuildingIcon size={17} />
          </IconButton>
          {openWorkspace === w.id &&
            workspacePanesFor(w.role, !!hosted).map((p) => (
              <IconButton
                key={p}
                aria-label={`${w.name}: ${paneRows[p].label}`}
                on={workspacePane === p}
                onClick={() => openPane(w.id, p)}
              >
                {paneRows[p].icon}
              </IconButton>
            ))}
        </div>
      ))}
      <IconButton aria-label={hosted ? t('teams.organization') : t('rail.newWorkspace')} onClick={createWorkspace}>
        {hosted ? <UsersIcon size={17} /> : <FolderPlusIcon size={17} />}
      </IconButton>
      <Rule />
      <div className="studio-resources flex flex-col items-center">
        <IconButton aria-label={t('templates.heading')} on={active === 'templates'} onClick={openTemplates}>
          <ResourceIcon kind="templates" />
        </IconButton>
        <IconButton aria-label={t('rail.brands')} on={active === 'brands'} onClick={openBrands}>
          <ResourceIcon kind="brands" />
        </IconButton>
        {learnVisible && (
          <IconButton aria-label={t('lesson.learn')} on={active === 'learn'} onClick={() => go('/learn')}>
            <ResourceIcon kind="learn" />
          </IconButton>
        )}
        {!hosted && (
          <IconButton aria-label={t('rail.community')} on={active === 'community'} onClick={() => go('/community')}>
            <ResourceIcon kind="community" />
          </IconButton>
        )}
      </div>
      <Rule />
      <IconButton aria-label={t('connections.title')} on={active === 'connections'} onClick={() => go('/connections')}>
        <LinkIcon size={15} />
      </IconButton>
      <IconButton aria-label={t('rail.automations')} on={active === 'automations'} onClick={() => go('/automations')}>
        <WorkflowIcon size={15} />
      </IconButton>
      <IconButton
        aria-label={t('rail.integrations')}
        on={active === 'integrations'}
        onClick={() => go('/integrations')}
      >
        <BlocksIcon size={15} />
      </IconButton>
      <Rule />
      {agents.map((a) => (
        <span key={a.name} className="grid size-8 place-items-center" title={agentDisplayName(a.name)}>
          <AgentTile name={a.name} />
        </span>
      ))}
      <IconButton aria-label={t('rail.connectAgent')} onClick={connect}>
        <CirclePlusIcon size={15} />
      </IconButton>
      {children ? (
        <>
          <Rule />
          {/* the page's own group, as glyphs: labels stay for screen readers */}
          <div data-rail="narrow" className="flex w-full flex-col items-center gap-0.5">
            {children}
          </div>
        </>
      ) : null}
      <div className="mt-auto flex flex-col items-center gap-2 pt-4">
        {feedback && (
          <IconButton aria-label={t('shell.sendFeedback')} title={t('shell.sendFeedback')} onClick={feedback}>
            <MegaphoneIcon size={17} />
          </IconButton>
        )}
        {upgrade && (
          <IconButton aria-label={t('plans.upgradeToPro')} title={t('plans.upgradeToPro')} onClick={upgrade}>
            <RocketIcon size={17} className="text-brand" />
          </IconButton>
        )}
        <IconButton aria-label={t('rail.trash')} on={active === 'trash'} onClick={() => scope('trash')}>
          <TrashIcon size={15} />
        </IconButton>
        <IconButton aria-label={t('shell.settings')} onClick={() => go('/settings')}>
          <GearIcon size={15} />
        </IconButton>
        <AccountMenu face side="top" align="start" />
      </div>
    </div>
  )

  /* the full rail; in the phone drawer the hide control closes the drawer
     instead of narrowing the rail */
  const wide = (inDrawer: boolean) => (
    <div key="wide" data-icon-motion className="flex h-full min-h-0 w-full flex-col">
      <DashSidebarBrand expanded onHome={() => go('/')}>
        <span className="ml-auto flex items-center gap-1 text-ink-soft">
          <IconButton size="sm" aria-label={searchLabel} aria-haspopup="dialog" onClick={openSearch}>
            <SearchIcon width={17} height={17} strokeWidth={1.6} />
          </IconButton>
          <IconButton
            size="sm"
            aria-label={t('rail.hideSidebar')}
            onClick={() => (inDrawer ? setDrawer(false) : setRail(false))}
          >
            <PanelCollapseIcon width={17} height={17} strokeWidth={1.6} />
          </IconButton>
        </span>
      </DashSidebarBrand>

      <div className="studio-links">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Pressable layout="inline" focus="ring" className="studio-switcher" aria-label={t('rail.workspaces')}>
              <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true" className="shrink-0">
                <rect width="32" height="32" rx="9" fill="var(--silver)" />
                {[0, 30, 60, 90, 120, 150].map((angle) => (
                  <rect
                    key={angle}
                    x="14.3"
                    y="5"
                    width="3.4"
                    height="22"
                    rx="1.7"
                    fill="var(--graphite)"
                    transform={`rotate(${angle} 16 16)`}
                  />
                ))}
              </svg>
              <span className="flex-1 truncate text-left">
                {hosted?.org.name ?? currentSpace?.name ?? t('rail.workspaces')}
              </span>
              <ChevronDownIcon size={17} />
            </Pressable>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" width="md">
            <DropdownMenuItem onSelect={() => scope('all')}>
              <GridIcon />
              {t('rail.allCanvases')}
            </DropdownMenuItem>
            {spaces.map((w) => (
              <DropdownMenuItem key={w.id} onSelect={() => scope(`ws:${w.id}`)}>
                <BuildingIcon />
                <span className="truncate">{w.name}</span>
                {!w.active && <LockIcon aria-label={t('rail.noPlanYet')} />}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={createWorkspace}>
              {hosted ? <UsersIcon /> : <FolderPlusIcon />}
              {hosted ? t('teams.organization') : t('rail.newWorkspace')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <nav aria-label={t('rail.allCanvases')}>
          <DashNavItem
            density="rail"
            className="studio-library"
            icon={<GridIcon size={19} />}
            active={active === 'all'}
            count={list.length}
            onClick={() => scope('all')}
          >
            {t('rail.allCanvases')}
          </DashNavItem>
          <div className="studio-filters">
            <DashNavItem density="rail" active={active === 'mine'} onClick={() => scope('mine')}>
              {t('rail.ownedByMe')}
            </DashNavItem>
            <DashNavItem density="rail" active={active === 'shared'} onClick={() => scope('shared')}>
              {t('rail.sharedWithMe')}
            </DashNavItem>
          </div>
        </nav>

        {pinned.length > 0 && (
          <DashSection id="pinned" label={t('rail.pinned')}>
            {pinned.map((canvas) => (
              <DashNavItem
                key={canvas.id}
                density="rail"
                className="h-11"
                icon={<FrameThumb frameId={canvas.previewFrameId} fit={canvas.fitPreview} className="h-7 w-10" />}
                onClick={() => {
                  setDrawer(false)
                  openCanvas(canvas)
                }}
              >
                {canvas.name}
              </DashNavItem>
            ))}
          </DashSection>
        )}
        {currentSpace && (
          <DashSection id="workspaces" label={t('rail.workspaces')}>
            <div role="group" aria-label={currentSpace.name} className="flex flex-col gap-0.5">
              <DashNavItem
                density="rail"
                icon={<GridIcon size={17} />}
                active={!workspacePane && !activeFolder}
                onClick={() => scope(`ws:${currentSpace.id}`)}
              >
                {t('rail.workspaceCanvases')}
              </DashNavItem>
              {openFolders
                .filter((f) => !f.parentId)
                .map((f) => (
                  <DashNavItem
                    key={f.id}
                    density="rail"
                    icon={<FolderIcon size={17} />}
                    active={!workspacePane && activeTop === f.id}
                    trailing={
                      f.access === 'none' ? (
                        <LockIcon width={12} height={12} className="text-ink-faint" aria-hidden />
                      ) : undefined
                    }
                    onClick={() => scope(`ws:${currentSpace.id}/${f.id}`)}
                  >
                    {f.name}
                  </DashNavItem>
                ))}
              {workspacePanesFor(currentSpace.role, !!hosted).map((p) => (
                <DashNavItem
                  key={p}
                  density="rail"
                  icon={paneRows[p].icon}
                  active={workspacePane === p}
                  onClick={() => openPane(currentSpace.id, p)}
                >
                  {paneRows[p].label}
                </DashNavItem>
              ))}
            </div>
          </DashSection>
        )}

        <DashSection id="resources" label={t('rail.resources')}>
          <nav className="studio-resources" aria-label={t('rail.resources')}>
            <DashNavItem
              density="rail"
              icon={<ResourceIcon kind="templates" />}
              active={active === 'templates'}
              onClick={openTemplates}
            >
              {t('templates.heading')}
            </DashNavItem>
            <DashNavItem
              density="rail"
              icon={<ResourceIcon kind="brands" />}
              active={active === 'brands'}
              onClick={openBrands}
            >
              {t('rail.brands')}
            </DashNavItem>
            {learnVisible && (
              <DashNavItem
                density="rail"
                icon={<ResourceIcon kind="learn" />}
                active={active === 'learn'}
                onClick={() => go('/learn')}
              >
                {t('lesson.learn')}
              </DashNavItem>
            )}
            {!hosted && (
              <DashNavItem
                density="rail"
                icon={<ResourceIcon kind="community" />}
                active={active === 'community'}
                onClick={() => go('/community')}
              >
                {t('rail.community')}
              </DashNavItem>
            )}
          </nav>
        </DashSection>

        <DashSection id="tools" label={t('rail.tools')}>
          <nav className="studio-tools" aria-label={t('rail.tools')}>
            <DashNavItem
              density="rail"
              icon={<LinkIcon size={15} />}
              active={active === 'connections'}
              onClick={() => go('/connections')}
            >
              {t('connections.title')}
            </DashNavItem>
            <DashNavItem
              density="rail"
              icon={<WorkflowIcon size={15} />}
              active={active === 'automations'}
              onClick={() => go('/automations')}
            >
              {t('rail.automations')}
            </DashNavItem>
            <DashNavItem
              density="rail"
              icon={<BlocksIcon size={15} />}
              active={active === 'integrations'}
              onClick={() => go('/integrations')}
            >
              {t('rail.integrations')}
            </DashNavItem>
          </nav>
        </DashSection>

        {/* a page's own group keeps the drawer's contract: a pick puts it away */}
        <div
          className="contents"
          onClick={(e) => {
            if (e.target instanceof Element && e.target.closest('button, a')) setDrawer(false)
          }}
        >
          {children}
        </div>

        {agents.length ? (
          <DashSection id="agents" label={t('rail.agents')}>
            <div className="flex flex-col gap-0.5">
              {agents.map((a) => (
                <DashNavItem
                  key={a.name}
                  as="div"
                  density="rail"
                  title={t('rail.agentCanvases', { count: a.canvases })}
                  icon={<AgentTile name={a.name} />}
                  trailing={
                    a.lastAt > 0 && (
                      <span
                        className="text-caption text-ink-faint"
                        title={now - a.lastAt < LIVE_WINDOW ? t('rail.workingNow') : undefined}
                      >
                        {timeAgo(a.lastAt)}
                      </span>
                    )
                  }
                >
                  {agentDisplayName(a.name)}
                </DashNavItem>
              ))}
              {connectAction}
            </div>
          </DashSection>
        ) : (
          connectAction
        )}
      </div>
      <RailFooter>
        <div className="studio-utilities">
          <DashNavItem
            density="rail"
            icon={<TrashIcon size={15} />}
            active={active === 'trash'}
            onClick={() => scope('trash')}
          >
            {t('rail.trash')}
          </DashNavItem>
          <DashNavItem density="rail" icon={<GearIcon size={15} />} onClick={() => go('/settings')}>
            {t('shell.settings')}
          </DashNavItem>
        </div>
      </RailFooter>
    </div>
  )

  return (
    <>
      {/* one aside whose width glides between the two sizes; the layout's
          column follows it (railLayout) */}
      <DashSidebar
        variant="rail"
        className={cn(
          'transition-[width] duration-normal ease-out-quad motion-reduce:transition-none',
          !open && 'px-2 md:w-14',
        )}
      >
        {open ? wide(false) : narrow}
      </DashSidebar>
      {/* on a phone the rail is a drawer over the page, opened from the header */}
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent
          side="left"
          showCloseButton={false}
          className="studio-rail m-2.5 rounded-rail data-[side=left]:h-auto data-[side=left]:w-[292px] data-[side=left]:border-r-0 max-w-[85vw] gap-0 overflow-hidden px-3 pb-3 pt-5 md:hidden"
        >
          <SheetTitle className="sr-only">{t('rail.navigation')}</SheetTitle>
          {wide(true)}
        </SheetContent>
      </Sheet>
      {modals}
    </>
  )
}

/* feedback and the way to Pro, each null when this account is not offered
   it; both put the phone drawer away before their modal opens */
function useRailOffers() {
  const { data: session } = authClient.useSession()
  const me = useMe(session?.user.id)
  const setDrawer = useRailDrawer((s) => s.setOpen)
  return {
    feedback: offersFeedback(me)
      ? () => {
          setDrawer(false)
          openFeedback()
        }
      : null,
    upgrade: offersUpgrade(me)
      ? () => {
          setDrawer(false)
          openUpgrade({ source: 'rail' })
        }
      : null,
  }
}

/**
 * The foot of a full-width rail: feedback, the way to
 * Pro and the account row (face, name, chevron). The app rail ends on it, and
 * so do Settings and Admin, which draw their own rails, so every rail closes
 * the same way.
 */
export function RailFooter({ children }: { children?: ReactNode }) {
  const t = useT()
  const { feedback, upgrade } = useRailOffers()
  const hosted = useTondo()
  return (
    <div className="mt-auto flex shrink-0 flex-col pt-1">
      {feedback && (
        <DashNavItem density="rail" className="mb-3" icon={<MegaphoneIcon size={17} />} onClick={feedback}>
          {t('shell.feedback')}
        </DashNavItem>
      )}
      {/* the one way to Pro that is always in view: people looked for it
          and found only "Create workspace" */}
      {upgrade && (
        <Button size="bar" className="mb-3 w-full justify-center" onClick={upgrade}>
          <RocketIcon size={17} className="text-brand" /> {t('plans.upgradeToPro')}
        </Button>
      )}
      {children}
      <div className="border-t border-line-soft pt-2">
        {hosted && (
          <div className="mb-2 flex items-center justify-between px-2 text-caption text-ink-soft">
            <a href="/organization">{t('teams.organization')}</a>
            <a href={hosted.config.source}>{t('teams.source')}</a>
          </div>
        )}
        <AccountMenu named side="top" align="start" />
      </div>
    </div>
  )
}

/** the DashLayout column spec that lets the rail set its own width */
export const railLayout = 'md:grid-cols-[auto_1fr]'

function Rule() {
  return <div className="my-2 h-px w-6 bg-line" />
}
