import { TemplatePublisher } from '../components/templates/TemplatePublisher'
import { templatesPath } from '../lib/tondoTemplates'
import { brandsPath } from '../lib/brands'
import { copyCanvasPrompt } from '../lib/canvasPrompt'
import { AppIcon } from '../components/ui/brand-mark'
import { agentDisplayName } from '../lib/roleDisplayName'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ClientCanvas, CanvasMeta, WorkspaceSummary } from '../../shared/types'
import { folderRoleAllows, type FolderSummary } from '../../shared/folders'
import { colorFor } from '../../shared/types'
import { MAX_CANVAS_NAME } from '../../shared/pages'
import { api, ApiError, errorMessage, paywalledWorkspace } from '../lib/api'
import { authClient } from '../lib/auth'
import { focusComposerOnClick, useCanvasLayout } from '../hooks/use-mobile'
import { useUserEvents } from '../hooks/use-user-events'
import { navigate } from '../lib/navigate'
import { timeAgo } from '../lib/time'
import { canvasWorkspacePath } from '../lib/canvasSearch'
import { useCanvasPreferences } from '../lib/canvasPreferences'
import { setPromptBoxHidden, useCanvasView, usePromptBoxHidden } from '../lib/homePreferences'
import { useStore } from '../lib/store'
import { isResidentLimit } from '../components/TeamAllowance'
import { canvasNameFromPrompt, draftsCardTitle, promptPipeline, type DraftCount } from '../lib/homePrompt'
import { currentRunnerPick } from '../lib/runnerPick'
import { AgentTile } from '../components/AgentIcon'
import { AppRail, railLayout, scopeParts } from '../components/AppRail'
import { isHomeScope, type HomeScope } from '../../shared/homeScope'
import { useUrlParam } from '../hooks/use-url-param'
import {
  FolderNameModal,
  FolderShareModal,
  MoveToFolderModal,
  folderPath,
  useAccessSummary,
} from '../components/FolderModals'
import { ConnectModal } from '../components/ConnectModal'
import { FramePreview, FrameThumb } from '../components/FramePreview'
import { CanvasTrash } from '../components/CanvasTrash'
import { SearchField } from '../components/ui/search-field'
import { HomeHero } from '../components/HomeHero'
import { OrbitMark } from '../components/OrbitMark'
import { useOnboardingAsk } from '../hooks/use-onboarding'
import { SourcePicker } from '../components/ImportSources'
import { importSources } from '../components/importSourceList'
import { Modal, ModalActions, ModalTitle } from '../components/ui/modal'
import { Input } from '../components/ui/input'
import { ShareModal } from '../components/ShareModal'
import { CreateWorkspaceModal, MoveCanvasModal, UpgradeModal } from '../components/WorkspaceModals'
import { posthog } from '../lib/posthog'
import { claimNewCanvas, closeTab, openCanvasTab, pruneTabs, renameTab } from '../lib/desktop'
import { AvatarStack } from '../components/ui/avatar'
import { RecentCanvases } from '../components/RecentCanvases'
import { flyToNextFrame } from '../lib/composerFlight'
import { startFirstEdit } from '../lib/firstDesign'
import { StarterGallery } from '../components/StarterGallery'
import type { StarterDesign } from '../lib/starterDesigns'
import { Button } from '../components/ui/button'
import { IconButton } from '../components/ui/icon-button'
import { MenuButton } from '../components/ui/menu-button'
import { Pressable } from '../components/ui/pressable'
import { Badge } from '../components/ui/badge'
import { MetaLine, Tile, TileBody, TileCover } from '../components/ui/tile'
import { Skeleton } from '../components/ui/skeleton'
import { Callout } from '../components/ui/callout'
import { SegmentedIconItem, SegmentedIcons } from '../components/ui/segmented'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import {
  BuildingIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LayoutTemplateIcon,
  LayersIcon,
  CopyIcon,
  EditIcon,
  FolderIcon,
  FolderPlusIcon,
  GridIcon,
  XIcon,
  ImportIcon,
  PaletteIcon,
  LockIcon,
  ListIcon,
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SearchIcon,
  ShareIcon,
  TrashIcon,
  UploadIcon,
} from '../components/ui/icons'
import { ConfirmDialog } from '../components/ui/alert-dialog'
import { Toast, ToastAction } from '../components/ui/toast'
import { DashContent, DashHeader, DashLayout, DashMain } from '../components/ui/dash'
import { useT, type PlainMessageKey } from '../lib/i18n'
import { prefetchWorkspace } from '../lib/workspaceCache'
import { useRailDrawer } from '../lib/railDrawer'
import { Kbd } from '../components/ui/kbd'
import { MOD_KEY, pressedKey } from '../lib/keys'

/** how the list is ordered; the default is what the server already sends */
type Sort = 'updated' | 'name' | 'created' | 'hidden'
type HomeToast = { message: string } | { id: string; hidden: boolean; saved: boolean }
const SORT_LABELS: Record<Sort, PlainMessageKey> = {
  hidden: 'home.sortHidden',
  updated: 'home.sortUpdated',
  name: 'home.sortName',
  created: 'home.sortCreated',
}
const isSort = (value: string): value is Sort => Object.hasOwn(SORT_LABELS, value)

function workspaceOf(scope: HomeScope): string | undefined {
  return scopeParts(scope).workspaceId
}

export function Home() {
  const [canvases, setCanvases] = useState<CanvasMeta[] | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([])
  /* an empty list is an answer too: someone removed from their last workspace */
  const [workspacesLoaded, setWorkspacesLoaded] = useState(false)
  const [scope, setScope] = useUrlParam('scope', { defaultValue: 'all', validate: isHomeScope })
  const inTrash = scope === 'trash'
  const savedSort = history.state?.home?.sort
  const [homeSort, setHomeSort] = useState<Sort>(() =>
    !inTrash && typeof savedSort === 'string' && isSort(savedSort) && savedSort !== 'hidden' ? savedSort : 'updated',
  )
  const [trashSort, setTrashSort] = useState<Sort>(() =>
    inTrash && typeof savedSort === 'string' && isSort(savedSort) ? savedSort : 'hidden',
  )
  const sort = inTrash ? trashSort : homeSort
  const setSort = inTrash ? setTrashSort : setHomeSort
  const trashField = useRef<HTMLInputElement>(null)
  const [trashQuery, setTrashQuery] = useState('')
  if (!inTrash && trashQuery) setTrashQuery('')
  const content = useRef<HTMLDivElement>(null)
  const [listFailed, setListFailed] = useState(false)
  const [spacesFailed, setSpacesFailed] = useState(false)
  const [failedFolders, setFailedFolders] = useState<string>()
  const [fromInvitation] = useState(() => new URLSearchParams(location.search).get('start') === 'design')
  const [choosingStarter, setChoosingStarter] = useState(false)
  const [unfinished, setUnfinished] = useState<{ id: string; design: StarterDesign } | null>(null)
  const [view, setView] = useCanvasView()
  const phone = useCanvasLayout() === 'phone'
  const [templateSource, setTemplateSource] = useState<CanvasMeta | null>(null)
  const [shareCanvas, setShareCanvas] = useState<ClientCanvas | null>(null)
  const [moveCanvas, setMoveCanvas] = useState<CanvasMeta | null>(null)
  const [folderMove, setFolderMove] = useState<CanvasMeta | null>(null)
  /* the scoped workspace's folders the person may open; null until they load */
  const [folders, setFolders] = useState<{ workspaceId: string; list: FolderSummary[] } | null>(null)
  /* naming a folder: a new one (in `parent`, when set) or a rename */
  const [naming, setNaming] = useState<{ parent?: FolderSummary; folder?: FolderSummary } | null>(null)
  const [sharingFolder, setSharingFolder] = useState<FolderSummary | null>(null)
  const [deletingFolder, setDeletingFolder] = useState<FolderSummary | null>(null)
  const [renameCanvas, setRenameCanvas] = useState<CanvasMeta | null>(null)
  const [creatingWorkspace, setCreatingWorkspace] = useState(
    () => new URLSearchParams(location.search).get('workspace') === 'new',
  )
  const [showConnect, setShowConnect] = useState(false)
  const [importing, setImporting] = useState(false)
  /* the upgrade wall, aimed at one workspace, with what they were doing */
  const [upgrade, setUpgrade] = useState<{ workspaceId: string; reason?: string } | null>(null)
  const [deletingId, setDeletingId] = useState<string>()
  const [restoring, setRestoring] = useState(false)
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null)
  /* All creation paths share one lock, including the desktop shortcut. */
  const [starting, setStarting] = useState(false)
  const [toast, setToast] = useState<HomeToast>()
  const toastAction = useRef<HTMLButtonElement>(null)
  const [paused, setPaused] = useState(false)
  /* Touch opens the composer without immediately bringing up the keyboard. */
  const [composerFocusAt, setComposerFocusAt] = useState(0)
  const { data: session } = authClient.useSession()
  const { pins, setPinned, trash, setTrashed } = useCanvasPreferences(session?.user.id)
  const feedback = toast && 'id' in toast ? canvases?.find((canvas) => canvas.id === toast.id) : undefined
  // Another tab can restore this canvas or a refresh can remove access.
  if (toast && 'id' in toast && (!feedback || toast.hidden !== trash.has(toast.id) || toast.hidden === inTrash))
    setToast(undefined)
  useEffect(() => {
    if (!toast || paused) return
    const timeout = window.setTimeout(() => setToast(undefined), 'id' in toast ? 8000 : 2400)
    return () => window.clearTimeout(timeout)
  }, [toast, paused])
  const scopedWorkspace = workspaceOf(scope)
  const scopedFolder = scopeParts(scope).folderId
  const currentWorkspace = scopedWorkspace ? workspaces.find((w) => w.id === scopedWorkspace) : undefined
  /* the folders of the workspace in view; another workspace's are not shown while its own load */
  const folderList = folders && folders.workspaceId === scopedWorkspace ? folders.list : null
  const currentFolder = scopedFolder ? folderList?.find((f) => f.id === scopedFolder) : undefined
  const folderReadOnly = !!currentFolder && !folderRoleAllows(currentFolder.role, 'edit')
  const canCreate =
    !inTrash && (!scopedWorkspace || !!currentWorkspace) && (!scopedFolder || !!currentFolder) && !folderReadOnly
  const draftKey = session ? JSON.stringify([session.user.id, scope]) : undefined
  const promptHidden = usePromptBoxHidden()
  const setSearching = useRailDrawer((s) => s.setSearching)
  const onboarding = useOnboardingAsk(session?.user.id)
  const t = useT()

  const reloadOnEntry = useEffectEvent(reload)
  useEffect(() => {
    /* Consume launch requests once. Back from the new design should show the project first. */
    const url = new URL(location.href)
    if (url.searchParams.get('workspace') === 'new' || fromInvitation) {
      if (fromInvitation) url.searchParams.delete('start')
      if (url.searchParams.get('workspace') === 'new') url.searchParams.delete('workspace')
      history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`)
    }
    reloadOnEntry()
  }, [fromInvitation])

  /* a canvas shared with (or taken from) this account, elsewhere: refetch so
     "Shared with me" follows without a reload */
  useUserEvents((event) => {
    if (event.type !== 'canvases') return
    reload()
    /* a folder shared with them, or taken away */
    const workspaceId = workspaceOf(scope)
    if (workspaceId) loadFolders(workspaceId)
  })

  function askOrbit(focus = true) {
    setPromptBoxHidden(false)
    setComposerFocusAt(focus ? Date.now() : 0)
    if (content.current) content.current.scrollTop = 0
  }

  // Consume the request once. Changing folders remounts the scoped composer.
  useEffect(() => {
    if (!composerFocusAt) return
    const input = content.current?.querySelector<HTMLTextAreaElement>('[data-slot="home-hero"] textarea')
    input?.focus({ preventScroll: true })
    input?.scrollIntoView({ block: 'nearest' })
  }, [composerFocusAt])

  /* ⌘/ hands the keyboard to the composer; ⌘K opens the rail's search */
  useEffect(() => {
    if (!canCreate) return
    function onKey(e: KeyboardEvent) {
      if (!e.defaultPrevented && !e.isComposing && pressedKey(e) === '/' && (e.metaKey || e.ctrlKey) && !e.altKey) {
        e.preventDefault()
        askOrbit()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canCreate])

  /* inside a workspace view the new canvas is filed there — and a workspace
     without a plan answers with the wall instead */
  async function createCanvas() {
    if (!canCreate || starting) return
    setStarting(true)
    const workspaceId = workspaceOf(scope)
    try {
      const canvas = await api.createCanvas(t('home.blankName'), workspaceId, scopedFolder)
      posthog.capture('canvas_created', { workspace: !!workspaceId })
      open(canvas.id, canvas.name)
    } catch (error) {
      const walled = paywalledWorkspace(error)
      if (walled) setUpgrade({ workspaceId: walled, reason: t('home.reasonAddCanvas') })
      else showToast(errorMessage(error, t('home.createCanvasFailed')))
    } finally {
      setStarting(false)
    }
  }

  async function startDesign(design: StarterDesign, retryId?: string) {
    if (starting || (!retryId && !canCreate)) return
    setStarting(true)
    let id = retryId
    try {
      if (!id) {
        const canvas = await api.createCanvas(design.title, scopedWorkspace, scopedFolder)
        id = canvas.id
        posthog.capture('canvas_created', { workspace: !!scopedWorkspace, via: 'starter' })
      }
      // A lost response can mean the first write succeeded. Don't add a second
      // copy or change a canvas somebody has already started working on.
      if (!retryId || !(await api.getCanvas(id)).frames.length) {
        const frame = await api.createFrame(id, { name: t(design.label), width: 1152, height: 720, html: design.html })
        startFirstEdit(id, frame.id)
      }
      setUnfinished(null)
      open(id, design.title)
    } catch (error) {
      setChoosingStarter(false)
      if (id) {
        setUnfinished({ id, design })
        reload()
      } else {
        const walled = paywalledWorkspace(error)
        if (walled) setUpgrade({ workspaceId: walled, reason: t('home.reasonAddCanvas') })
        else showToast(errorMessage(error, t('home.createCanvasFailed')))
      }
    } finally {
      setStarting(false)
    }
  }

  /* ⌘N in the desktop app is the New canvas button; claimed again on every
     render, so the key files the canvas in the scope on screen */
  useEffect(() => claimNewCanvas(createCanvas))

  /** The composer: a fresh canvas named after the brief, the brief queued as
   *  its first card, and the canvas opened so the drafts stream in on-screen.
   *  A card that will not queue (an allowance that ran out) still opens the
   *  canvas — the brief is not lost, the wall there explains. */
  async function promptCanvas(text: string, drafts: DraftCount) {
    if (!canCreate || starting) return false
    setStarting(true)
    const workspaceId = workspaceOf(scope)
    try {
      const canvas = await api.createCanvas(canvasNameFromPrompt(text), workspaceId, scopedFolder)
      try {
        // A new canvas has no room roster yet. Resolve workspace handles
        // only when the brief can contain a mention.
        const team = text.includes('@') ? (canvas.team ?? (await api.canvasTeam(canvas.id))) : undefined
        const card = await api.addCard(
          canvas.id,
          draftsCardTitle(text, drafts),
          promptPipeline(text, team).agents,
          undefined,
          undefined,
          currentRunnerPick(),
        )
        if (!card.endedAt && !card.failedAt) flyToNextFrame(canvas.id, card.id, [])
        posthog.capture('home_prompt_submitted', { drafts, workspace: !!workspaceId })
      } catch (error) {
        /* the brief — with its draft count — rides along as the canvas
           composer's draft so a retry is one click; a toast here would vanish
           with the navigation. An exhausted allowance raises the wall there,
           any other failure shows as the composer's error. */
        const store = useStore.getState()
        store.setComposerDraft(canvas.id, draftsCardTitle(text, drafts))
        if (isResidentLimit(error)) store.setLimitWall(true)
        else {
          console.error(error)
          store.setComposerSend({
            canvasId: canvas.id,
            status: 'error',
            message: errorMessage(error, t('home.briefNotQueued')),
            at: Date.now(),
          })
        }
      }
      open(canvas.id, canvas.name)
      return true
    } catch (error) {
      const walled = paywalledWorkspace(error)
      if (walled) setUpgrade({ workspaceId: walled, reason: t('home.reasonAddCanvas') })
      else showToast(errorMessage(error, t('home.startCanvasFailed')))
      return false
    } finally {
      setStarting(false)
    }
  }

  /** Import: the picker opens here; the chosen source lands on a fresh canvas,
   *  which opens straight on that source's screen. */
  async function importInto(source: string) {
    if (!canCreate || starting) return
    setStarting(true)
    const workspaceId = workspaceOf(scope)
    try {
      const canvas = await api.createCanvas(t('home.importedName'), workspaceId, scopedFolder)
      posthog.capture('canvas_created', { workspace: !!workspaceId, via: 'import', source })
      setImporting(false)
      navigate(`/c/${canvas.id}?import=${encodeURIComponent(source)}`)
    } catch (error) {
      const walled = paywalledWorkspace(error)
      if (walled) setUpgrade({ workspaceId: walled, reason: t('home.reasonAddCanvas') })
      else showToast(errorMessage(error, t('home.startImportFailed')))
    } finally {
      setStarting(false)
    }
  }

  const folderSeq = useRef(0)
  function loadFolders(workspaceId: string) {
    const seq = ++folderSeq.current
    setFailedFolders(undefined)
    api
      .listFolders(workspaceId)
      .then((res) => {
        if (seq === folderSeq.current) setFolders({ workspaceId, list: res.folders })
      })
      .catch(() => {
        if (seq === folderSeq.current) setFailedFolders(workspaceId)
      })
  }

  /** Put a folder just made or renamed in the list at once, ahead of the reload. */
  function keepFolder(folder: FolderSummary) {
    setFolders((prev) => {
      const list = prev?.workspaceId === folder.workspaceId ? prev.list : []
      const known = list.some((f) => f.id === folder.id)
      return {
        workspaceId: folder.workspaceId,
        list: known ? list.map((f) => (f.id === folder.id ? folder : f)) : [...list, folder],
      }
    })
  }

  async function removeFolder(folder: FolderSummary) {
    try {
      await api.deleteFolder(folder.workspaceId, folder.id)
      posthog.capture('folder_deleted')
      showToast(t('folders.deleted'))
      if (scopeParts(scope).folderId === folder.id)
        setScope(folder.parentId ? `ws:${folder.workspaceId}/${folder.parentId}` : `ws:${folder.workspaceId}`, {
          replace: true,
        })
      loadFolders(folder.workspaceId)
    } catch (error) {
      showToast(errorMessage(error, t('folders.deleteFailed')))
    }
  }

  function workspaceName(id: string | undefined): string | undefined {
    return id ? workspaces.find((w) => w.id === id)?.name : undefined
  }

  async function duplicate(canvas: CanvasMeta) {
    if (duplicatingId) return
    setDuplicatingId(canvas.id)
    try {
      const copy = await api.duplicateCanvas(canvas.id)
      posthog.capture('canvas_duplicated')
      reload()
      open(copy.id, copy.name)
    } catch (error) {
      console.error(error)
      showToast(t('home.duplicateFailed'))
    } finally {
      setDuplicatingId(null)
    }
  }

  async function share(canvas: CanvasMeta) {
    try {
      setShareCanvas(await api.getCanvas(canvas.id))
    } catch (error) {
      console.error(error)
      showToast(t('home.shareFailed'))
    }
  }

  function showToast(message: string) {
    setPaused(false)
    setToast({ message })
  }

  function changeTrash(canvas: CanvasMeta, hidden: boolean) {
    const saved = setTrashed(canvas.id, hidden)
    setPaused(false)
    setToast({ id: canvas.id, hidden, saved })
    // The trigger leaves the DOM. Give keyboard users an immediate way back.
    requestAnimationFrame(() => toastAction.current?.focus({ preventScroll: true }))
  }

  const pendingRestore = useRef<string | null>(null)

  function restoreCanvas(canvas: CanvasMeta) {
    if (pendingRestore.current || deletingId) return
    setRestoring(true)
    pendingRestore.current = canvas.id
    void refreshCanvases()
  }

  // A background refresh can supersede the request started by Restore. Only
  // the latest listing can settle the action, even if the first never arrives.
  function finishRestore(list?: CanvasMeta[]) {
    const id = pendingRestore.current
    if (!id) return
    pendingRestore.current = null
    setRestoring(false)
    if (!list) return
    const available = list.find((item) => item.id === id)
    if (!available) return showToast(t('home.restoreUnavailable'))
    changeTrash(available, false)
  }

  function undoTrash(canvas: CanvasMeta) {
    const saved = setTrashed(canvas.id, false)
    setToast(undefined)
    if (!saved) showToast(t('home.temporaryChange'))
    requestAnimationFrame(() =>
      content.current?.querySelector<HTMLElement>('[data-home-id="' + CSS.escape(canvas.id) + '"]')?.focus(),
    )
  }

  async function deletePermanently(id: string, expectedUpdatedAt: number) {
    if (deletingId) return
    setDeletingId(id)
    try {
      await api.deleteCanvas(id, expectedUpdatedAt)
      setCanvases((list) => list?.filter((canvas) => canvas.id !== id) ?? null)
      posthog.capture('canvas_deleted')
      closeTab(id, location.pathname)
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        showToast(t('home.deleteChanged'))
      } else {
        console.error(error)
        showToast(t('home.deleteFailed'))
      }
    } finally {
      setDeletingId(undefined)
      reload()
    }
  }

  function searchTrash(query: string) {
    if (listFailed) reload()
    setScope('trash')
    setTrashQuery(query)
    requestAnimationFrame(() => trashField.current?.focus())
  }

  /* Figma-style in the desktop shell: the canvas gets its own tab and Home
     stays put. In the browser it's a plain in-page navigation. */
  function open(id: string, title?: string) {
    if (!openCanvasTab(id, title)) navigate(`/c/${id}`)
  }

  // Back restores the actual item even when edits in another tab reordered
  // the list. Keep the offset on this history entry, never in the shared URL.
  function openListed(canvas: CanvasMeta, item?: HTMLElement) {
    const home = {
      user: session?.user.id,
      sort,
      id: item && canvas.id,
      top: item?.getBoundingClientRect().top,
      scroll: content.current?.scrollTop,
    }
    history.replaceState({ ...history.state, home }, '')
    open(canvas.id, canvas.name)
  }

  function locationOf(c: CanvasMeta) {
    const owner = c.people?.find((person) => person.id === c.ownerId)
    if (scopedWorkspace && owner) return owner.name
    if (c.workspaceId) return canvasWorkspacePath(c, workspaceName(c.workspaceId) ?? t('rail.workspace'))
    return c.shared && owner ? t('home.sharedBy', { name: owner.name }) : t('rail.personal')
  }

  /* A slow response must not reintroduce a canvas after access was revoked,
     even when the most recent refresh failed. */
  const canvasSeq = useRef(0)

  // An old account's pending Restore must not write preferences after Home unmounts.
  useEffect(
    () => () => {
      canvasSeq.current++
      pendingRestore.current = null
    },
    [],
  )

  function refreshCanvases() {
    const seq = ++canvasSeq.current
    return api
      .listCanvases()
      .then((list) => {
        if (seq !== canvasSeq.current) return
        setListFailed(false)
        setCanvases(list)
        /* every fresh list is a chance to drop tabs for canvases that are
           gone — deleted here, in another session, or by someone else */
        pruneTabs(new Set(list.map((c) => c.id)))
        finishRestore(list)
      })
      .catch(() => {
        if (seq !== canvasSeq.current) return
        setCanvases(null)
        setListFailed(true)
        finishRestore()
      })
  }

  const workspaceSeq = useRef(0)
  function reload() {
    void refreshCanvases()
    const seq = ++workspaceSeq.current
    api
      .listWorkspaces()
      .then((res) => {
        if (seq !== workspaceSeq.current) return
        setWorkspaces(res.workspaces)
        setWorkspacesLoaded(true)
        setSpacesFailed(false)
      })
      .catch(() => {
        if (seq === workspaceSeq.current) setSpacesFailed(true)
      })
  }

  const path = folderList && scopedFolder ? folderPath(folderList, scopedFolder) : []
  const accessSummary = useAccessSummary()
  /* its settings are one rail row away: have them ready to draw */
  const currentWorkspaceId = currentWorkspace?.id
  useEffect(() => {
    if (currentWorkspaceId) prefetchWorkspace(currentWorkspaceId)
  }, [currentWorkspaceId])
  /* the workspace in view brings its folders */
  useEffect(() => {
    if (!scopedWorkspace) return
    loadFolders(scopedWorkspace)
  }, [scopedWorkspace])
  /* Wait for the lists before giving up on a link. Back must not reopen a vanished folder. */
  useEffect(() => {
    if (!scopedWorkspace || !workspacesLoaded) return
    if (!currentWorkspace) setScope('all', { replace: true })
    else if (scopedFolder && folderList && !currentFolder) setScope(`ws:${scopedWorkspace}`, { replace: true })
  }, [scopedWorkspace, workspacesLoaded, currentWorkspace, scopedFolder, folderList, currentFolder, setScope])

  const openTemplates = () => navigate(templatesPath(scopedWorkspace))
  function canvasActions(c: CanvasMeta, compact = false) {
    return (
      <CanvasActions
        phone={phone}
        compact={compact}
        pinned={pins.has(c.id)}
        onPin={() => setPinned(c.id, !pins.has(c.id))}
        onTrash={() => changeTrash(c, true)}
        canvas={c}
        duplicating={duplicatingId === c.id}
        onShare={() => share(c)}
        onCopyPrompt={() => void copyCanvasPrompt(c.id, [], showToast)}
        onDuplicate={() => duplicate(c)}
        onTemplate={session && c.ownerId === session.user.id ? () => setTemplateSource(c) : undefined}
        onRename={() => setRenameCanvas(c)}
        onMove={workspaces.length && c.canManage ? () => setMoveCanvas(c) : undefined}
        onMoveToFolder={c.workspaceId && c.canManage ? () => setFolderMove(c) : undefined}
      />
    )
  }

  const visible = useMemo(() => {
    const { workspaceId: ws, folderId } = scopeParts(scope)
    /* a canvas in a folder this person cannot open (one they were invited to) shows on the top level */
    const known = new Set((folderList ?? []).map((f) => f.id))
    const inView = (c: CanvasMeta) =>
      folderId
        ? c.folderId === folderId
        : c.workspaceId === ws && (!c.folderId || (!!folderList && !known.has(c.folderId)))
    const list = (canvases ?? []).filter((c) => {
      if (trash.has(c.id)) return scope === 'trash'
      if (ws) return inView(c)
      if (scope === 'mine') return !c.shared
      if (scope === 'shared') return !!c.shared
      return scope === 'all'
    })
    if (sort === 'hidden') {
      // The preference stores IDs in insertion order, including across reloads.
      const byId = new Map(list.map((c) => [c.id, c]))
      return [...trash].reverse().flatMap((id) => byId.get(id) ?? [])
    }
    if (sort === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name))
    if (sort === 'created') return [...list].sort((a, b) => b.createdAt - a.createdAt)
    return list
  }, [canvases, scope, sort, folderList, trash])

  /* the folders shown above the canvases: the workspace's top-level ones, or the one in view's own */
  const shownFolders = scopedWorkspace ? (folderList ?? []).filter((f) => f.parentId === scopedFolder) : []
  const folderMoveWorkspace = folderMove ? workspaces.find((w) => w.id === folderMove.workspaceId) : undefined
  /* a new folder goes where the person is, if they may add there */
  const mayAddFolder = !!currentWorkspace && canCreate

  const ready = !!canvases && (!scopedWorkspace || (!!currentWorkspace && !!folderList))
  useLayoutEffect(() => {
    const container = content.current
    if (!container) return
    container.scrollTop = 0
    if (!ready) return
    const saved = history.state?.home
    if (!saved || saved.user !== session?.user.id) return
    const item = saved.id && container.querySelector<HTMLElement>('[data-home-id="' + CSS.escape(saved.id) + '"]')
    if (item) {
      container.scrollTop = item.getBoundingClientRect().top - saved.top
      item.focus({ preventScroll: true })
    } else container.scrollTop = saved.scroll ?? 0
    history.replaceState({ ...history.state, home: undefined }, '')
  }, [ready, scope, session?.user.id])

  const fromWelcome = scope === 'all' && fromInvitation
  const starterInline =
    ready &&
    canCreate &&
    (scope === 'all'
      ? fromWelcome || visible.length <= 1
      : scope !== 'shared' && !visible.length && !shownFolders.length)
  const starters = starterInline && !choosingStarter && <StarterGallery busy={starting} onChoose={startDesign} />
  const folderFailure = scopedWorkspace && failedFolders === scopedWorkspace
  const failed = listFailed || spacesFailed || folderFailure
  const listTitle = inTrash
    ? t('rail.trash')
    : currentWorkspace
      ? currentWorkspace.name
      : scope === 'mine'
        ? t('home.ownedByMe')
        : scope === 'shared'
          ? t('home.sharedWithMe')
          : t('home.allCanvases')

  return (
    <DashLayout className={railLayout}>
      <AppRail
        active={scope}
        canvases={canvases}
        workspaces={workspacesLoaded ? workspaces : null}
        folders={scopedWorkspace ? folderList : undefined}
        onScope={setScope}
        onSearchTrash={searchTrash}
        onCreateWorkspace={() => setCreatingWorkspace(true)}
      />
      <DashMain className="[background:var(--paper)]">
        <DashHeader
          variant="bare"
          className="home-header max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto_auto] max-md:pb-2 md:h-auto md:pt-8 md:pl-6 md:pr-8"
        >
          <div className="col-span-full row-start-2 flex min-w-0 items-center gap-3">
            <h1 className="min-w-0 truncate text-heading font-semibold tracking-tight xs:text-title md:text-workspace">
              {listTitle}
            </h1>
            {canCreate && promptHidden && (
              <Button
                variant="bare"
                size="bar"
                onClick={(e) => askOrbit(focusComposerOnClick(e))}
                className="shrink-0 gap-1 rounded-full pl-1 pr-2 text-ink-soft hover:bg-paper-deep md:ml-1 md:bg-paper-deep/65 md:pr-3.5 md:text-ink"
              >
                <OrbitMark active={false} />
                {t('panels.promptAria')}
              </Button>
            )}
          </div>
          {canCreate && (
            <>
              <Button
                className="col-start-2 row-start-1 ml-auto text-ink-soft hover:bg-paper-deep max-xs:w-10 max-xs:px-0 md:max-lg:w-10 md:max-lg:px-0"
                title={t('home.import')}
                variant="bare"
                size="bar"
                disabled={starting}
                onClick={() => setImporting(true)}
              >
                <UploadIcon width={15} height={15} className="text-ink-soft" />{' '}
                <span className="max-xs:sr-only md:max-lg:sr-only">{t('home.import')}</span>
              </Button>
              <div className="col-start-3 row-start-1 flex items-center">
                <Button
                  className="rounded-r-none"
                  variant="primary"
                  size="bar"
                  disabled={starting}
                  onClick={createCanvas}
                >
                  <PlusIcon width={15} height={15} strokeWidth={1.75} />
                  <span className="max-md:hidden">{t('home.newCanvas')}</span>
                  <span className="hidden max-md:inline max-[360px]:sr-only">{t('home.newShort')}</span>
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      className="rounded-l-none border-l-paper/25 px-2.5"
                      variant="primary"
                      size="bar"
                      disabled={starting}
                      aria-label={t('templates.newOptions')}
                    >
                      <ChevronDownIcon size={14} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" width="md">
                    <DropdownMenuItem onSelect={createCanvas}>
                      <PlusIcon /> {t('templates.blankCanvas')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setChoosingStarter(true)}>
                      <LayersIcon /> {t('home.starters')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={openTemplates}>
                      <LayoutTemplateIcon /> {t('templates.fromTemplate')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </>
          )}
        </DashHeader>

        <DashContent ref={content} className="px-0 pt-0 md:px-0 md:pt-0">
          {inTrash ? (
            <p className="px-4 pt-4 text-body text-ink-soft md:pl-6 md:pr-8">{t('home.trashDescription')}</p>
          ) : folderReadOnly ? (
            <p className="px-4 pt-4 text-body text-ink-soft md:pl-6 md:pr-8">{t('home.folderReadOnly')}</p>
          ) : (
            canCreate && (
              <HomeHero
                draftKey={draftKey}
                busy={starting}
                skillScope={scopedWorkspace ? { workspaceId: scopedWorkspace } : { personal: true }}
                actions={{
                  onPrompt: promptCanvas,
                  onImport: () => setImporting(true),
                  onConnectAgents: () => setShowConnect(true),
                  onTemplates: openTemplates,
                }}
              />
            )
          )}

          <div className="px-4 pt-2 md:pl-6 md:pr-8 md:pt-6">
            {failed && (
              <Callout role="alert" className="my-3 flex items-center justify-between gap-2">
                {t(listFailed ? 'rail.loadFailed' : spacesFailed ? 'rail.spacesFailed' : 'home.folderLoadFailure')}
                <Button
                  size="sm"
                  onClick={() => {
                    reload()
                    if (scopedWorkspace) loadFolders(scopedWorkspace)
                  }}
                >
                  {t('common.retry')}
                </Button>
              </Callout>
            )}
            {currentWorkspace && !currentWorkspace.active && (
              <Callout className="mb-5 flex max-w-[760px] flex-col gap-2 sm:flex-row sm:items-center">
                <span className="flex-1">
                  <b>{t('home.noPlanTitle', { name: currentWorkspace.name })}</b>{' '}
                  {currentWorkspace.role !== 'owner' ? t('home.noPlanAskOwner') : t('home.noPlanChoose')}
                </span>
                {currentWorkspace.role === 'owner' && (
                  <Button variant="primary" size="sm" onClick={() => setUpgrade({ workspaceId: currentWorkspace.id })}>
                    {t('home.choosePlan')}
                  </Button>
                )}
              </Callout>
            )}

            {currentWorkspace && (
              <div className="mb-3 flex items-center gap-1 border-b border-line-soft pb-3">
                {currentFolder ? (
                  <nav aria-label={t('folders.pathAria')} className="flex min-w-0 flex-1 items-center gap-1 text-body">
                    <Pressable
                      layout="inline"
                      focus="ring"
                      className="min-w-0 shrink truncate text-ink-faint hover:text-ink"
                      onClick={() => setScope(`ws:${currentWorkspace.id}`)}
                    >
                      <span className="truncate">{currentWorkspace.name}</span>
                    </Pressable>
                    {path.map((folder) => (
                      <span key={folder.id} className="flex min-w-0 items-center gap-1">
                        <ChevronRightIcon width={12} height={12} className="flex-none text-ink-faint" aria-hidden />
                        {folder.id === currentFolder.id ? (
                          <h2 title={folder.name} className="truncate font-medium text-ink">
                            {folder.name}
                          </h2>
                        ) : (
                          <Pressable
                            layout="inline"
                            focus="ring"
                            className="min-w-0 truncate text-ink-faint hover:text-ink"
                            onClick={() => setScope(`ws:${currentWorkspace.id}/${folder.id}`)}
                          >
                            <span className="truncate">{folder.name}</span>
                          </Pressable>
                        )}
                      </span>
                    ))}
                    <span className="ml-2 hidden max-w-[40%] items-center gap-1 truncate text-ink-faint xl:flex">
                      {currentFolder.access === 'none' && <LockIcon width={12} height={12} aria-hidden />}
                      {accessSummary(currentFolder.access, currentWorkspace.name)}
                    </span>
                  </nav>
                ) : (
                  <div className="min-w-0 flex-1 truncate text-body text-ink-faint">
                    {t('home.people', { count: currentWorkspace.memberCount })} ·{' '}
                    {currentWorkspace.plan === 'team' && currentWorkspace.active
                      ? t('home.teamPlan')
                      : currentWorkspace.active
                        ? t('home.sharedWorkspace')
                        : t('home.noPlanYet')}
                  </div>
                )}
                {mayAddFolder && (
                  <Button
                    size="sm"
                    variant="bare"
                    title={t('folders.newFolder')}
                    className="text-ink-soft max-sm:size-10 max-sm:p-0"
                    onClick={() => setNaming(currentFolder ? { parent: currentFolder } : {})}
                  >
                    <FolderPlusIcon width={14} height={14} className="text-ink-soft" />{' '}
                    <span className="max-sm:sr-only">{t('folders.newFolder')}</span>
                  </Button>
                )}
                {currentFolder && (
                  <Button
                    size="sm"
                    variant="bare"
                    title={t('folders.share')}
                    className="text-ink-soft max-sm:size-10 max-sm:p-0"
                    onClick={() => setSharingFolder(currentFolder)}
                  >
                    <ShareIcon width={14} height={14} className="text-ink-soft" />{' '}
                    <span className="max-sm:sr-only">{t('folders.share')}</span>
                  </Button>
                )}
                {currentFolder?.manage && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <IconButton
                        size="md"
                        variant="quiet"
                        aria-label={t('folders.actionsAria', { name: currentFolder.name })}
                      >
                        <MoreHorizontalIcon className="size-4" />
                      </IconButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" width="sm">
                      <DropdownMenuItem onSelect={() => setNaming({ folder: currentFolder })}>
                        <EditIcon className="size-4" /> {t('folders.rename')}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem tone="danger" onSelect={() => setDeletingFolder(currentFolder)}>
                        <TrashIcon className="size-4" /> {t('folders.delete')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            )}
            {fromWelcome && starters && <div className="mb-8 border-b border-line-soft pb-7">{starters}</div>}
            {(!starterInline || visible.length > 0) && (
              <div className={`flex items-center gap-2 max-[375px]:gap-0.5 sm:gap-3 ${inTrash ? 'flex-wrap' : ''}`}>
                {inTrash ? (
                  <SearchField
                    ref={trashField}
                    aria-label={t('home.searchTrash')}
                    className="h-10 min-w-0 basis-full max-sm:mb-2 sm:h-9 sm:max-w-sm sm:flex-1"
                    placeholder={t('home.searchTrashHint')}
                    value={trashQuery}
                    autoComplete="off"
                    onChange={(e) => setTrashQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && !e.nativeEvent.isComposing) setTrashQuery('')
                    }}
                    trailing={
                      trashQuery && (
                        <IconButton aria-label={t('rail.clearSearch')} size="sm" onClick={() => searchTrash('')}>
                          <XIcon size={15} />
                        </IconButton>
                      )
                    }
                  />
                ) : (
                  <Button
                    variant="bare"
                    size="bar"
                    aria-label={t('rail.searchCanvases')}
                    aria-haspopup="dialog"
                    onClick={() => setSearching(true)}
                    className="h-9 gap-2 rounded-control px-2.5 text-ink-soft hover:bg-paper-deep max-sm:size-10 sm:bg-sub"
                  >
                    <SearchIcon size={17} strokeWidth={1.6} />
                    <span className="hidden sm:inline">{t('rail.searchCanvases')}</span>
                    <Kbd aria-hidden className="ml-3 hidden pointer-fine:md:inline-flex">
                      {MOD_KEY}K
                    </Kbd>
                  </Button>
                )}
                {!inTrash && session && visible.length > 0 && (
                  <RecentCanvases
                    userId={session.user.id}
                    canvases={visible}
                    locationOf={locationOf}
                    onOpen={openListed}
                  />
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <MenuButton
                      variant="quiet"
                      className="ml-auto h-9 min-w-0 shrink text-body max-[375px]:px-0"
                      aria-label={t('home.sortAria', { label: t(SORT_LABELS[sort]) })}
                    >
                      <span className="truncate">{t(SORT_LABELS[sort])}</span>
                    </MenuButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" width="sm">
                    <DropdownMenuRadioGroup value={sort} onValueChange={(next) => isSort(next) && setSort(next)}>
                      {(Object.keys(SORT_LABELS) as Sort[])
                        .filter((key) => key !== 'hidden' || inTrash)
                        .map((key) => (
                          <DropdownMenuRadioItem key={key} value={key}>
                            {t(SORT_LABELS[key])}
                          </DropdownMenuRadioItem>
                        ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                <div className="flex items-center border-l border-line-soft pl-3 max-[375px]:pl-1">
                  <SegmentedIcons
                    className="flex-none gap-1 bg-transparent p-0 [&_button]:rounded-row [&_button[data-state=on]]:bg-paper-deep [&_button[data-state=on]]:shadow-none"
                    aria-label={t('home.viewAria')}
                    value={view}
                    onValueChange={setView}
                  >
                    <SegmentedIconItem value="grid" aria-label={t('home.gridView')}>
                      <GridIcon size={16} strokeWidth={1.6} />
                    </SegmentedIconItem>
                    <SegmentedIconItem value="list" aria-label={t('home.listView')}>
                      <ListIcon size={16} strokeWidth={1.6} />
                    </SegmentedIconItem>
                  </SegmentedIcons>
                </div>
              </div>
            )}

            {shownFolders.length > 0 && (
              <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-2.5 xs:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]">
                {shownFolders.map((folder) => (
                  <Pressable
                    key={folder.id}
                    className="flex min-w-0 items-center gap-2.5 rounded-card bg-surface px-3.5 py-3 shadow-ring transition-shadow hover:shadow-ring-hover"
                    onClick={() => setScope(`ws:${folder.workspaceId}/${folder.id}`)}
                  >
                    <FolderIcon size="rail" className="flex-none text-ink-soft" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium text-ink">{folder.name}</span>
                      <span className="block truncate text-caption text-ink-faint">
                        {t('folders.canvasCount', { count: folder.canvasCount })}
                      </span>
                    </span>
                    {folder.access === 'none' && (
                      <LockIcon
                        width={12}
                        height={12}
                        className="flex-none text-ink-faint"
                        aria-label={t('folders.private')}
                      />
                    )}
                  </Pressable>
                ))}
              </div>
            )}

            {failed && !ready ? null : inTrash && ready ? (
              <CanvasTrash
                canvases={visible}
                workspaces={workspaces}
                query={trashQuery}
                grid={view === 'grid'}
                onOpen={openListed}
                onRestore={restoreCanvas}
                restoring={restoring}
                deletingId={deletingId}
                onDelete={deletePermanently}
                onClear={() => searchTrash('')}
              />
            ) : ready && visible.length === 0 ? (
              shownFolders.length || starterInline ? null : (
                <p className="mt-7 text-copy text-ink-soft">
                  {currentFolder ? t('folders.emptyFolder') : t('home.nothingHere')}
                </p>
              )
            ) : view === 'grid' ? (
              <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-x-5 gap-y-6 xl:gap-x-6 xl:gap-y-8">
                {canvases === null &&
                  [0, 1, 2, 3].map((i) => <Skeleton key={i} index={i} shape="tile" aspect="16/10" />)}
                {visible.map((c) => (
                  <Tile key={c.id} className="rounded-none bg-transparent shadow-none hover:shadow-none">
                    <TileCover
                      aspect="16/10"
                      className="rounded-panel border border-line-soft transition-colors group-hover:border-ink-faint group-has-[:focus-visible]:border-brand"
                    >
                      <FramePreview
                        frameId={c.previewFrameId}
                        fit={c.fitPreview}
                        empty={
                          <span className="flex flex-col items-center gap-3 text-body text-ink-soft">
                            <BlankArtboard />
                            {c.frameCount ? t('rail.frameCount', { count: c.frameCount }) : t('home.emptyCanvas')}
                          </span>
                        }
                      />
                    </TileCover>
                    <TileBody className="flex items-center gap-1 px-0.5 pt-3 pb-0">
                      <div className="min-w-0 flex-1">
                        <Pressable
                          data-home-id={c.id}
                          title={c.name}
                          onClick={(event) => openListed(c, event.currentTarget)}
                          className="truncate text-lead/5 font-semibold tracking-tight after:absolute after:inset-0"
                        >
                          {c.name}
                        </Pressable>
                        <Meta
                          canvas={c}
                          onClaim={reload}
                          workspace={scopedWorkspace || !c.workspaceId ? undefined : locationOf(c)}
                        />
                      </div>
                      <AgentStack canvas={c} />
                      <PeopleStack canvas={c} />
                      <IconButton
                        aria-label={t(pins.has(c.id) ? 'rail.unpin' : 'rail.pin') + ' · ' + c.name}
                        onClick={() => setPinned(c.id, !pins.has(c.id))}
                        variant="quiet"
                        className={`relative size-8 shrink-0 text-ink-soft pointer-coarse:size-10 ${pins.has(c.id) ? 'text-ink' : 'pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 focus-visible:opacity-100'}`}
                      >
                        <PinIcon size={16} fill={pins.has(c.id) ? 'currentColor' : 'none'} strokeWidth={1.6} />
                      </IconButton>
                      {canvasActions(c)}
                    </TileBody>
                  </Tile>
                ))}
              </div>
            ) : (
              <div className="mt-4 overflow-hidden rounded-panel border border-line bg-surface shadow-card">
                {visible.map((c) => (
                  <div
                    key={c.id}
                    className="group flex w-full items-center border-b border-line-soft transition-colors last:border-b-0 hover:bg-paper"
                  >
                    <Pressable
                      className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2.5 md:gap-[13px] md:px-3.5 md:py-[9px]"
                      data-home-id={c.id}
                      title={c.name}
                      onClick={(event) => openListed(c, event.currentTarget)}
                    >
                      <FrameThumb
                        frameId={c.previewFrameId}
                        fit={c.fitPreview}
                        empty={<LayoutTemplateIcon aria-hidden />}
                      />
                      {pins.has(c.id) && <PinIcon size={14} fill="currentColor" className="shrink-0 text-ink-faint" />}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body font-medium max-sm:line-clamp-2 max-sm:whitespace-normal max-sm:wrap-anywhere">
                          {c.name}
                        </span>
                        <span className="flex items-center gap-1.5 text-caption text-ink-soft">
                          <span className="truncate" title={locationOf(c)}>
                            {locationOf(c)}
                          </span>
                          <span className="shrink-0 xs:hidden">· {timeAgo(c.updatedAt)}</span>
                        </span>
                      </span>
                      <span className="hidden w-[72px] flex-none xs:flex">
                        <PeopleStack canvas={c} />
                      </span>
                      <span className="hidden w-[62px] flex-none gap-[3px] xs:flex">
                        {(c.agents ?? []).slice(0, 3).map((a) => (
                          <AgentTile key={a.name} name={a.name} size={14} />
                        ))}
                      </span>
                      <span className="hidden w-auto flex-none text-right text-caption text-ink-faint xs:block md:w-[66px]">
                        {timeAgo(c.updatedAt)}
                      </span>
                    </Pressable>
                    <div className="mr-3 flex-none md:mr-3.5">{canvasActions(c, true)}</div>
                  </div>
                ))}
              </div>
            )}
            {!fromWelcome && starters}
          </div>
        </DashContent>
      </DashMain>
      {choosingStarter && (
        <StarterGallery busy={starting} onChoose={startDesign} onClose={() => setChoosingStarter(false)} />
      )}
      {unfinished && (
        <Modal size="sm" onClose={() => setUnfinished(null)}>
          <ModalTitle>{unfinished.design.title}</ModalTitle>
          <p role="alert" className="mt-2 text-copy text-ink-soft">
            {t('home.frameFailed')}
          </p>
          <ModalActions>
            <Button disabled={starting} onClick={() => open(unfinished.id, unfinished.design.title)}>
              {t('home.openAnyway')}
            </Button>
            <Button disabled={starting} variant="primary" onClick={() => startDesign(unfinished.design, unfinished.id)}>
              {t('common.retry')}
            </Button>
          </ModalActions>
        </Modal>
      )}
      {showConnect && <ConnectModal onClose={() => setShowConnect(false)} />}
      {onboarding.survey}
      {importing && (
        <Modal size="lg" showClose onClose={() => setImporting(false)}>
          <SourcePicker sources={importSources()} onPick={(id) => void importInto(id)} />
        </Modal>
      )}
      {shareCanvas && (
        <ShareModal
          key={shareCanvas.id}
          canvas={shareCanvas}
          onChange={(patch) => setShareCanvas((current) => (current ? { ...current, ...patch } : null))}
          onClose={() => setShareCanvas(null)}
          onCopied={() => {
            setShareCanvas(null)
            showToast(t('home.linkCopied'))
          }}
        />
      )}
      {templateSource && (
        <TemplatePublisher
          workspaceId={templateSource.workspaceId ?? null}
          canvas={templateSource}
          onClose={() => setTemplateSource(null)}
        />
      )}
      {creatingWorkspace && (
        <CreateWorkspaceModal
          onClose={() => setCreatingWorkspace(false)}
          onCreated={(ws) => {
            setCreatingWorkspace(false)
            /* listed before it is picked, or the vanished-scope check would
               send the view back to all until the reload lands */
            setWorkspaces((list) => (list.some((w) => w.id === ws.id) ? list : [...list, ws]))
            reload()
            setScope(`ws:${ws.id}`)
            /* a workspace that cannot grow yet goes straight to the plan picker */
            if (!ws.active)
              setUpgrade({ workspaceId: ws.id, reason: t('home.reasonWorkspaceReady', { name: ws.name }) })
          }}
        />
      )}
      {upgrade && (
        <UpgradeModal
          workspaceId={upgrade.workspaceId}
          reason={upgrade.reason}
          onClose={() => {
            setUpgrade(null)
            reload()
          }}
        />
      )}
      {renameCanvas && (
        <RenameCanvasModal
          key={renameCanvas.id}
          canvas={renameCanvas}
          onClose={() => setRenameCanvas(null)}
          onRenamed={(id, name) => {
            setRenameCanvas(null)
            setCanvases((list) => list?.map((c) => (c.id === id ? { ...c, name } : c)) ?? list)
            renameTab(id, name)
            reload()
          }}
        />
      )}
      {moveCanvas && (
        <MoveCanvasModal
          canvas={moveCanvas}
          workspaces={workspaces}
          onClose={() => setMoveCanvas(null)}
          onMoved={(workspaceId) => {
            setMoveCanvas(null)
            showToast(
              workspaceId
                ? t('home.movedTo', { name: workspaceName(workspaceId) ?? t('home.movedToFallback') })
                : t('home.movedToPersonal'),
            )
            reload()
          }}
          onPaywall={(workspaceId) => {
            setMoveCanvas(null)
            setUpgrade({ workspaceId, reason: t('home.reasonMoveCanvas') })
          }}
        />
      )}
      {naming && currentWorkspace && (
        <FolderNameModal
          workspaceId={currentWorkspace.id}
          parent={naming.parent}
          folder={naming.folder}
          onClose={() => setNaming(null)}
          onSaved={(folder) => {
            setNaming(null)
            /* in the list before the view opens it: a folder the list does not know drops the view */
            keepFolder(folder)
            loadFolders(folder.workspaceId)
            if (naming.folder) reload()
            else setScope(`ws:${folder.workspaceId}/${folder.id}`)
          }}
        />
      )}
      {sharingFolder && currentWorkspace && (
        <FolderShareModal
          key={sharingFolder.id}
          workspace={currentWorkspace}
          folder={sharingFolder}
          parent={sharingFolder.parentId ? path[0] : undefined}
          onClose={() => setSharingFolder(null)}
          onChanged={() => loadFolders(currentWorkspace.id)}
        />
      )}
      {folderMove && folderMoveWorkspace && (
        <MoveToFolderModal
          canvas={folderMove}
          workspace={folderMoveWorkspace}
          onClose={() => setFolderMove(null)}
          onMoved={(folder) => {
            setFolderMove(null)
            showToast(folder ? t('folders.movedTo', { name: folder.name }) : t('folders.movedToTop'))
            reload()
            loadFolders(folderMoveWorkspace.id)
          }}
        />
      )}
      <ConfirmDialog
        open={!!deletingFolder}
        onOpenChange={(open) => !open && setDeletingFolder(null)}
        title={t('folders.deleteTitle', { name: deletingFolder?.name ?? '' })}
        description={t('folders.deleteDescription')}
        confirmLabel={t('folders.deleteConfirm')}
        destructive
        onConfirm={() => {
          if (deletingFolder) void removeFolder(deletingFolder)
          setDeletingFolder(null)
        }}
      />
      {toast &&
        ('message' in toast ? (
          <Toast>{toast.message}</Toast>
        ) : (
          feedback && (
            <Toast
              className="bottom-[calc(16px+env(safe-area-inset-bottom))]"
              onFocus={(e) => setPaused(e.target.matches(':focus-visible'))}
              onBlur={() => setPaused(false)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setToast(undefined)
              }}
            >
              {feedback.previewFrameId && (
                <FrameThumb frameId={feedback.previewFrameId} fit={feedback.fitPreview} size="xs" unavailable={null} />
              )}
              <span className="min-w-0">
                <span className="block truncate">{feedback.name}</span>
                <span className="block text-label font-normal">
                  {t(toast.hidden ? 'home.trashed' : 'home.restored')}
                  {!toast.saved && <> · {t('home.temporaryChange')}</>}
                </span>
              </span>
              <ToastAction
                ref={toastAction}
                className="pointer-coarse:min-h-10"
                onClick={() => (toast.hidden ? undoTrash(feedback) : openListed(feedback))}
              >
                {t(toast.hidden ? 'actions.undo' : 'rail.openCanvas')}
              </ToastAction>
            </Toast>
          )
        ))}
    </DashLayout>
  )
}

function BlankArtboard() {
  return (
    <svg
      aria-hidden
      width="72"
      height="54"
      viewBox="0 0 72 54"
      className="text-ink-faint"
      stroke="currentColor"
      fill="var(--surface)"
    >
      <rect x="4" y="4" width="64" height="46" />
      {[
        [1, 1],
        [65, 1],
        [1, 47],
        [65, 47],
      ].map(([x, y]) => (
        <rect key={x + '-' + y} x={x} y={y} width="6" height="6" rx="1" />
      ))}
    </svg>
  )
}

/** who has worked here, beside the people — the canvas's multiplayer at a glance */
function AgentStack({ canvas }: { canvas: CanvasMeta }) {
  const agents = (canvas.agents ?? []).slice(0, 2)
  if (!agents.length) return null
  return (
    <span className="flex shrink-0 -space-x-1">
      {agents.map((a) => (
        <i key={a.name} className="flex" title={agentDisplayName(a.name)}>
          <AgentTile name={a.name} size={16} />
        </i>
      ))}
    </span>
  )
}

/** the people on a canvas — owner first — as overlapping initial discs */
function PeopleStack({ canvas }: { canvas: CanvasMeta }) {
  const people = canvas.people ?? []
  return (
    <AvatarStack
      size={18}
      people={people.map((p) => ({ id: p.id, name: p.name, image: p.image, color: colorFor(p.id) }))}
    />
  )
}

function Meta({ canvas: c, onClaim, workspace }: { canvas: CanvasMeta; onClaim: () => void; workspace?: string }) {
  const owner = c.people?.[0]
  const t = useT()
  return (
    <MetaLine
      className="mt-1 truncate text-label [&>span]:truncate"
      trailing={
        !c.ownerId && (
          <Badge
            tone="accent"
            interactive
            asChild
            title={t('home.claimTitle')}
            onClick={async (e) => {
              e.stopPropagation()
              await api.claimCanvas(c.id).catch(console.error)
              onClaim()
            }}
          >
            <Pressable layout="inline" focus="ring" className="relative">
              {t('home.claimBadge')}
            </Pressable>
          </Badge>
        )
      }
    >
      {c.shared && !workspace && !c.workspaceId && owner ? (
        <span title={t('home.sharedByTitle')}>{t('home.sharedBy', { name: owner.name })}</span>
      ) : (
        <span>{t('home.edited', { time: timeAgo(c.updatedAt) })}</span>
      )}
      {workspace && (
        <span className="inline-flex min-w-0 items-center gap-1 truncate" title={t('home.inWorkspace', { workspace })}>
          <BuildingIcon width={11} height={11} aria-hidden /> {workspace}
        </span>
      )}
    </MetaLine>
  )
}

function CanvasActions({
  phone,
  canvas,
  pinned,
  onPin,
  onTrash,
  compact = false,
  duplicating,
  onShare,
  onCopyPrompt,
  onDuplicate,
  onTemplate,
  onRename,
  onMove,
  onMoveToFolder,
}: {
  phone: boolean
  canvas: CanvasMeta
  compact?: boolean
  pinned: boolean
  onPin: () => void
  onTrash: () => void
  duplicating: boolean
  onShare: () => void
  onCopyPrompt: () => void
  onDuplicate: () => void
  onTemplate?: () => void
  onRename: () => void
  onMove?: () => void
  /** file it in a folder of its workspace */
  onMoveToFolder?: () => void
}) {
  const t = useT()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          aria-label={t('home.actionsFor', { name: canvas.name })}
          variant="quiet"
          shape={compact ? 'round' : 'square'}
          className={
            compact
              ? 'text-ink-soft focus-visible:ring-brand'
              : 'relative size-8 shrink-0 text-ink-soft pointer-coarse:size-10'
          }
        >
          <MoreHorizontalIcon size={19} strokeWidth={1.8} />
        </IconButton>
      </DropdownMenuTrigger>
      {/* Beside the trigger on phones so the last actions can use the full screen height. */}
      <DropdownMenuContent width="md" side={phone ? 'left' : 'bottom'} align={phone ? 'center' : 'end'}>
        <DropdownMenuItem onSelect={onPin}>
          {pinned ? <PinOffIcon /> : <PinIcon />} {t(pinned ? 'rail.unpin' : 'rail.pin')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onShare}>
          <ShareIcon className="size-4" /> {t('home.share')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onCopyPrompt}>
          <AppIcon brand="codex" size={16} /> {t('connect.copyPrompt')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={duplicating} onSelect={onDuplicate}>
          <CopyIcon className="size-4" /> {duplicating ? t('home.duplicating') : t('home.duplicate')}
        </DropdownMenuItem>
        {onTemplate && (
          <DropdownMenuItem onSelect={onTemplate}>
            <LayoutTemplateIcon /> {t('templates.saveTemplate')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => navigate(brandsPath(canvas.workspaceId, 'extract', canvas.id))}>
          <ImportIcon /> {t('home.extractBrand')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate(brandsPath(canvas.workspaceId, 'apply', canvas.id))}>
          <PaletteIcon /> {t('home.applyBrand')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onRename}>
          <EditIcon className="size-4" /> {t('home.rename')}
        </DropdownMenuItem>
        {onMove && (
          <DropdownMenuItem onSelect={onMove}>
            <BuildingIcon className="size-4" /> {canvas.workspaceId ? t('home.move') : t('home.moveToWorkspace')}
          </DropdownMenuItem>
        )}
        {onMoveToFolder && (
          <DropdownMenuItem onSelect={onMoveToFolder}>
            <FolderIcon className="size-4" /> {t('folders.moveToFolder')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={onTrash}
          aria-label={t('home.moveToTrash')}
          aria-description={t('home.trashHint')}
          className="items-start"
        >
          <TrashIcon className="mt-0.5 size-4 shrink-0" />
          <span>
            {t('home.moveToTrash')}
            <span className="mt-0.5 block text-caption text-ink-soft">{t('home.trashHint')}</span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** the canvas's name, changed from its tile: the same PATCH the editor's title uses */
function RenameCanvasModal({
  canvas,
  onClose,
  onRenamed,
}: {
  canvas: CanvasMeta
  onClose: () => void
  onRenamed: (id: string, name: string) => void
}) {
  const [name, setName] = useState(canvas.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const t = useT()
  const clean = name.trim()

  async function save() {
    if (!clean || busy) return
    if (clean === canvas.name) return onClose()
    setBusy(true)
    setError(null)
    try {
      await api.renameCanvas(canvas.id, clean)
      posthog.capture('canvas_renamed', { source: 'home' })
      onRenamed(canvas.id, clean)
    } catch (caught) {
      setError(errorMessage(caught, t('home.renameFailed')))
      setBusy(false)
    }
  }

  return (
    /* held open while saving, so a late answer never lands on another canvas's modal */
    <Modal size="sm" onClose={() => !busy && onClose()}>
      <ModalTitle>{t('home.renameTitle')}</ModalTitle>
      <Input
        variant="well"
        className="mt-5"
        autoFocus
        onFocus={(event) => event.target.select()}
        value={name}
        maxLength={MAX_CANVAS_NAME}
        disabled={busy}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => event.key === 'Enter' && !event.nativeEvent.isComposing && void save()}
        aria-label={t('home.canvasNameAria')}
      />
      {error && <p className="mt-2 text-label text-accent-ink">{error}</p>}
      <ModalActions>
        <Button onClick={onClose} disabled={busy}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" onClick={() => void save()} disabled={busy || !clean}>
          {busy ? t('home.renaming') : t('common.save')}
        </Button>
      </ModalActions>
    </Modal>
  )
}
