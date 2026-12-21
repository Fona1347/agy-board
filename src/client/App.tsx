import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Clock,
  Columns3,
  FlaskConical,
  FolderGit2,
  FolderPlus,
  HelpCircle,
  Languages,
  Layers,
  Link2,
  List,
  LogOut,
  Maximize2,
  Monitor,
  Moon,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Tag,
  Target,
  Trash2,
  X,
  Zap,
  ChevronDown,
  ExternalLink,
} from 'lucide-react'
import {
  hasOpenExecution,
  type BoardFocusRequest,
  type BoardSnapshot,
  type DiscoveredConversation,
  type HostThemeSnapshot,
  type TaskPhase,
  type TaskRecord,
  type TaskRefKind,
  type WorkspaceRecord,
} from '../core/types.ts'
import { matchTasksForConversation, shouldAutoOpenConversationMatch } from '../core/conversation-match.ts'
import { requiresPermissionConfirmation } from '../core/handover.ts'
import { resolveReviewReceipt } from '../core/review-receipt.ts'
import { fileUriToPath, isPathEqualOrInside, matchWorkspaceForPath, normalizeFsPath, pathComparisonKey } from '../core/workspace.ts'
import { NotificationSettings } from './components/NotificationSettings.tsx'
import { boardApi, getSidecar, setBoardApiSandbox, type ConversationGovernanceConfig } from './api.ts'
import { createDemoSandboxController, type DemoSandboxController } from './demoSandbox.ts'
import { linkPreviousUndo, undoPhase } from './plan-undo.ts'
import { boardKeyTarget, boardOverlayOpen, isUndoChord, keepBoardFocus, resolveReviewShortcut, shouldIgnoreBoardShortcut, type UndoActionEntry } from './shortcuts.ts'
import { computeSnoozeTarget, isTaskSnoozed } from './viewFilters.ts'
import { canRequestDispatch, hasPendingPersonalWork, isPersonalRound } from './cta.ts'
import { acceptedRoundMessage } from './schedule-time.ts'
import {
  PRESET_BY_ID,
  computeThemeTokens,
  flipThemeSelection,
  resolveHostPalette,
  type ContrastMode,
  type CustomThemeSeeds,
  type ThemePolarity,
  type ThemePresetId,
  type ThemeSelection,
} from './themes.ts'
import { CardOrganizer, OrganizeButton } from './components/CardOrganizer.tsx'
import { FocusView } from './components/FocusView.tsx'
import { KanbanView, type BoardLayoutTier } from './components/KanbanView.tsx'
import { ListView, type ListGroupBy } from './components/ListView.tsx'
import { NewTaskModal } from './components/NewTaskModal.tsx'
import {
  hasAnyScheduleOrReminder,
  isMissedSchedule,
  ScheduleAlertBanner,
} from './components/ScheduleComposer.tsx'
import { StatusGlyph } from './components/StatusGlyph.tsx'
import { PopoverMenu, type PopoverMenuOption } from './components/PopoverMenu.tsx'
import { TaskDetailDrawer, TaskDetailView } from './components/TaskDetailDrawer.tsx'
import { ThemeStudioPopover, getPresetBadgeLabel } from './components/ThemeStudioPopover.tsx'
import { readInitialLocale, tr, type Locale } from './i18n.ts'
import {
  collectWorkspaceFolders,
  isInsideSidecarIframe,
  matchesWorkspaceFilter,
  parseWorkspaceFilter,
  pathBasename,
} from './utils.ts'

export type BoardViewMode = 'focus' | 'kanban' | 'list'

const HOST_CSS_VAR_KEYS = [
  '--background',
  '--foreground',
  '--card',
  '--muted-foreground',
  '--placeholder',
  '--primary',
  '--primary-foreground',
  '--success',
  '--link',
  '--warning',
  '--accent',
  '--error',
] as const

const HOST_CSS_VAR_SET = new Set<string>(HOST_CSS_VAR_KEYS)

function readInitialThemeSelection(): ThemeSelection {
  try {
    const savedSel = globalThis.localStorage?.getItem('agy-board:themeSelection')
    if (savedSel === 'agy') return 'agy'
    if (savedSel && PRESET_BY_ID.has(savedSel as ThemePresetId)) {
      return savedSel as ThemePresetId
    }
    const legacy = globalThis.localStorage?.getItem('agy-board:theme')
    if (legacy === 'light') return 'default-light'
    if (legacy === 'dark') return 'default-dark'
  } catch {
    // ignore
  }
  return 'agy'
}

function readInitialContrastMode(): ContrastMode {
  try {
    const saved = globalThis.localStorage?.getItem('agy-board:contrast')
    if (saved === 'strong' || saved === 'default') return saved
  } catch {
    // ignore
  }
  return 'default'
}

function readInitialCustomSeeds(): Partial<Record<ThemePolarity, CustomThemeSeeds | null>> {
  try {
    const raw = globalThis.localStorage?.getItem('agy-board:customSeeds')
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<ThemePolarity, CustomThemeSeeds | null>>
      if (parsed && typeof parsed === 'object') return parsed
    }
  } catch {
    // ignore
  }
  return {}
}

function readHostCssVarsFromDom(): Record<string, string> {
  if (typeof document === 'undefined') return {}
  const root = document.documentElement
  const computed = typeof getComputedStyle === 'function' ? getComputedStyle(root) : null
  const out: Record<string, string> = {}
  for (const key of HOST_CSS_VAR_KEYS) {
    const inlineVal = root.style?.getPropertyValue(key)?.trim()
    if (inlineVal) {
      out[key] = inlineVal
      continue
    }
    const compVal = computed?.getPropertyValue(key)?.trim()
    if (compVal) out[key] = compVal
  }
  return out
}

function readInitialAutoOpen(): boolean {
  try {
    const saved = globalThis.localStorage?.getItem('agy-board:autoOpenSession')
    if (saved === 'true') return true
    if (saved === 'false') return false
  } catch {
    // ignore
  }
  return isInsideSidecarIframe()
}

function readInitialFollowConversation(): boolean {
  try {
    const saved = globalThis.localStorage?.getItem('agy-board:followConversation')
    if (saved === 'true') return true
    if (saved === 'false') return false
  } catch {
    // ignore
  }
  return true
}

function readHostConversationId(): string {
  const fromSidecar = getSidecar()?.conversationId?.trim()
  if (fromSidecar) return fromSidecar
  try {
    if (typeof window !== 'undefined' && window.location?.search) {
      return new URLSearchParams(window.location.search).get('conversationId')?.trim() || ''
    }
  } catch {
    // ignore
  }
  return ''
}

function readInitialView(): BoardViewMode {
  try {
    const saved = globalThis.localStorage?.getItem('agy-board:viewMode')
    if (saved === 'focus' || saved === 'kanban' || saved === 'list') return saved
  } catch {
    // ignore
  }
  return 'focus'
}

function readInitialListGroupBy(): ListGroupBy {
  try {
    const saved = globalThis.localStorage?.getItem('agy-board:listGroupBy')
    if (saved === 'workspace' || saved === 'track' || saved === 'status' || saved === 'schedule' || saved === 'tag') {
      return saved
    }
  } catch {
    // ignore
  }
  return 'workspace'
}

function readMediaTheme(): 'dark' | 'light' {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
    }
  } catch {
    // ignore
  }
  return 'dark'
}

export function matchesBoardSearch(task: TaskRecord, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return true
  const needle = q.startsWith('#') ? q.slice(1) : q
  const parts = [
    task.title,
    task.description,
    task.prompt,
    task.workspaceLabel ?? '',
    task.workspacePath ?? '',
    task.nextAction ?? '',
    task.blockedReason ?? '',
    task.freeze?.goal ?? '',
    task.freeze?.progress ?? '',
    task.freeze?.next ?? '',
    ...task.tags.map((t) => t.name),
    ...task.refs.map((r) => r.target),
    ...task.subgoals.map((s) => s.title),
  ]
  return parts.some((p) => p.toLowerCase().includes(needle))
}

const DEFAULT_GOVERNANCE_CONFIG: ConversationGovernanceConfig = {
  autoRename: true,
  titlePrefix: '[Board]',
  autoTag: true,
  autoGroup: true,
  conversationGroupId: 'agy-board',
  autoArchiveOnFinish: true,
}

const FOCUS_REQUEST_TTL_MS = 30_000
const CONVERSATION_FOCUS_TTL_MS = 5 * 60_000
const FOCUS_NONCE_STORAGE_KEY = 'agy-board:lastHandledFocusNonce'

function readInitialUrlTaskId(): string | null {
  try {
    if (typeof window === 'undefined' || !window.location?.search) return null
    const id = new URLSearchParams(window.location.search).get('taskId')?.trim()
    return id || null
  } catch {
    return null
  }
}

function readLastHandledFocusNonce(): string | null {
  try {
    return globalThis.sessionStorage?.getItem(FOCUS_NONCE_STORAGE_KEY) ?? null
  } catch {
    return null
  }
}

function saveLastHandledFocusNonce(nonce: string): void {
  try {
    globalThis.sessionStorage?.setItem(FOCUS_NONCE_STORAGE_KEY, nonce)
  } catch {
    // ignore
  }
}

export function App({ initialSnapshot }: { initialSnapshot?: BoardSnapshot }) {
  const shellRef = useRef<HTMLDivElement>(null)
  const revisionRef = useRef<number>(initialSnapshot?.revision ?? 0)
  const snapshotRef = useRef<BoardSnapshot | null>(initialSnapshot ?? null)
  const snapshotReads = useRef({ requested: 0, applied: 0 })
  const discardPendingReads = useCallback(() => {
    snapshotReads.current = { requested: 0, applied: 0 }
  }, [])
  const lastHandledFocusNonceRef = useRef<string | null>(readLastHandledFocusNonce())

  const [snapshot, setSnapshot] = useState<BoardSnapshot | null>(initialSnapshot ?? null)
  const [pendingFocusTaskId, setPendingFocusTaskId] = useState<string | null>(readInitialUrlTaskId)
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1024,
  )
  const [activeWorkspaceUris, setActiveWorkspaceUris] = useState<string[]>([])
  const [workspaceFilter, setWorkspaceFilter] = useState<string>('')
  const [onlyThisWorkspace, setOnlyThisWorkspace] = useState(false)
  const [search, setSearch] = useState('')
  const [showNarrowSearch, setShowNarrowSearch] = useState(false)
  const [selectedTag, setSelectedTag] = useState('')
  const [showAllTags, setShowAllTags] = useState(false)
  const [onlyScheduled, setOnlyScheduled] = useState(false)
  const [normalViewMode, setViewModeState] = useState<BoardViewMode>(readInitialView)
  const [listGroupBy, setListGroupByState] = useState<ListGroupBy>(readInitialListGroupBy)
  const [showArchived, setShowArchived] = useState(false)
  const viewMode = showArchived ? 'list' : normalViewMode
  const [locale, setLocale] = useState<Locale>(readInitialLocale)
  const [themeSelection, setThemeSelection] = useState<ThemeSelection>(readInitialThemeSelection)
  const [contrastMode, setContrastMode] = useState<ContrastMode>(readInitialContrastMode)
  const [customSeeds, setCustomSeeds] = useState<Partial<Record<ThemePolarity, CustomThemeSeeds | null>>>(
    readInitialCustomSeeds,
  )
  const [polledHostTheme, setPolledHostTheme] = useState<'dark' | 'light' | 'system' | null>(
    () => initialSnapshot?.hostTheme ?? null,
  )
  const [polledHostThemeSnapshot, setPolledHostThemeSnapshot] = useState<HostThemeSnapshot | null>(
    () => initialSnapshot?.hostThemeSnapshot ?? null,
  )
  const [standaloneUrl, setStandaloneUrl] = useState<string | null>(
    () => initialSnapshot?.standaloneUrl ?? null,
  )
  const [hostCssVars, setHostCssVars] = useState<Record<string, string>>(readHostCssVarsFromDom)
  const hostCssVarsRef = useRef<Record<string, string>>(hostCssVars)
  const lastLightPresetRef = useRef<ThemePresetId>('default-light')
  const lastDarkPresetRef = useRef<ThemePresetId>('default-dark')
  const [showThemeStudio, setShowThemeStudio] = useState(false)
  const themeTriggerRef = useRef<HTMLButtonElement>(null)
  const [mediaTheme, setMediaTheme] = useState<'dark' | 'light'>(readMediaTheme)
  const [autoOpenSession, setAutoOpenSession] = useState<boolean>(readInitialAutoOpen)
  const [followConversation, setFollowConversation] = useState<boolean>(readInitialFollowConversation)
  const [currentConversationId, setCurrentConversationId] = useState<string>(readHostConversationId)
  const currentConversationIdRef = useRef<string>(currentConversationId)
  const autoSyncedConvRef = useRef<string | null>(null)
  const [governance, setGovernance] = useState<ConversationGovernanceConfig>(DEFAULT_GOVERNANCE_CONFIG)
  const [cleaningConversations, setCleaningConversations] = useState(false)

  const [showFilterPopover, setShowFilterPopover] = useState(false)
  const [showHelpPopover, setShowHelpPopover] = useState(false)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [userDrilledIn, setUserDrilledIn] = useState(false)
  const [detailDirty, setDetailDirty] = useState(false)

  const focusDetail = useRef<string | null>(null)
  const returnToCard = useRef<string | null>(null)
  const openTaskDetail = useCallback((taskId: string) => {
    const active = shellRef.current?.ownerDocument.activeElement
    const keepListFocus = active?.matches('.list-master-detail:not(.is-narrow) .list-master-pane')
    focusDetail.current = active && shellRef.current?.contains(active) && !keepListFocus ? taskId : null
    const target = snapshotRef.current?.tasks.find(t => t.id === taskId)
    setShowArchived(target?.archivedAt !== undefined)
    setUserDrilledIn(true)
    setSelectedTaskId(taskId)
  }, [])

  const closeTaskDetail = useCallback(() => {
    const shell = shellRef.current
    const active = shell?.ownerDocument.activeElement
    returnToCard.current = active && shell?.contains(active)
      ? active.closest<HTMLElement>('[data-detail-id]')?.dataset.detailId ?? null : null
    if (returnToCard.current) keepBoardFocus(shell)
    focusDetail.current = null
    setUserDrilledIn(false)
    setDetailDirty(false)
    setSelectedTaskId(null)
  }, [])
  const [kanbanDetailPinned, setKanbanDetailPinned] = useState(false)
  const [showNewModal, setShowNewModal] = useState(false)
  const [newTaskDefaults, setNewTaskDefaults] = useState<{
    workspaceId?: string
    workspacePath?: string
    title?: string
    description?: string
    trackName?: string
    discoveredFromTaskId?: string
    discoveredFromTitle?: string
    originSummary?: string
    refs?: Array<{ kind: TaskRefKind; target: string; label?: string }>
    conversationId?: string
  }>({})
  const [showAddWorkspace, setShowAddWorkspace] = useState(false)
  const [newWsPath, setNewWsPath] = useState('')
  const [newWsName, setNewWsName] = useState('')
  const [renamingWsId, setRenamingWsId] = useState<string | null>(null)
  const [renameWsDraft, setRenameWsDraft] = useState('')
  const [toast, setToast] = useState<{ message: string; canUndo?: boolean } | null>(null)
  const [undoStack, setUndoStack] = useState<UndoActionEntry[]>([])
  const undoStackRef = useRef<UndoActionEntry[]>([])
  undoStackRef.current = undoStack
  const undoInFlightRef = useRef(false)
  const [dispatchRequest, setDispatchRequest] = useState<TaskRecord | null>(null)
  const [dispatchConfirmBusy, setDispatchConfirmBusy] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [demoMode, setDemoMode] = useState(false)
  const demoControllerRef = useRef<DemoSandboxController | null>(null)
  const preSandboxStateRef = useRef<{
    snapshot: BoardSnapshot | null
    workspaceFilter: string
    onlyThisWorkspace: boolean
    selectedTag: string
    onlyScheduled: boolean
    showArchived: boolean
    search: string
  } | null>(null)

  const showToast = useCallback((msg: string, opts?: { canUndo?: boolean }) => {
    setToast({ message: msg, canUndo: opts?.canUndo })
  }, [])

  const pushUndo = useCallback((entry: UndoActionEntry) => {
    setUndoStack((prev) => [...prev.slice(-19), entry])
  }, [])

  useEffect(() => {
    return () => {
      setBoardApiSandbox(null)
    }
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), toast.canUndo ? 5000 : 3500)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    snapshotRef.current = snapshot
    if (snapshot?.revision !== undefined) {
      revisionRef.current = snapshot.revision
    }
  }, [snapshot])

  useEffect(() => {
    if (!pendingFocusTaskId || !snapshot) return
    const target = snapshot.tasks.find((t) => t.id === pendingFocusTaskId)
    if (!target) return
    setShowArchived(target.archivedAt !== undefined)
    setUserDrilledIn(true)
    setSelectedTaskId(target.id)
    setPendingFocusTaskId(null)
  }, [pendingFocusTaskId, snapshot])

  useEffect(() => {
    if (!showFilterPopover) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowFilterPopover(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showFilterPopover])

  // Track container width dynamically for narrow Aux Pane ergonomics (never overrides user's view choice)
  useEffect(() => {
    const el = shellRef.current
    const measure = () => {
      const elW = el?.getBoundingClientRect?.().width ?? 0
      const winW = typeof window !== 'undefined' ? window.innerWidth : 0
      const candidates = [elW, winW].filter((w) => w > 0)
      if (candidates.length > 0) {
        setContainerWidth(Math.min(...candidates))
      }
    }
    measure()
    let ro: ResizeObserver | undefined
    if (el && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measure())
      ro.observe(el)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', measure)
    }
    return () => {
      ro?.disconnect()
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', measure)
      }
    }
  }, [])

  // Observe :root mutations and host theme-change postMessage events
  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      window.parent === window &&
      window.location?.pathname?.startsWith('/c/') &&
      typeof window.history?.replaceState === 'function'
    ) {
      try {
        window.history.replaceState(null, '', '/')
      } catch {
        // ignore
      }
    }
    if (typeof document === 'undefined') return
    const syncHostVarsFromDom = () => {
      const next = readHostCssVarsFromDom()
      const prev = hostCssVarsRef.current
      const same =
        HOST_CSS_VAR_KEYS.every((k) => (prev[k] ?? '') === (next[k] ?? ''))
      if (!same) {
        hostCssVarsRef.current = next
        setHostCssVars(next)
      }
    }
    syncHostVarsFromDom()
    let observer: MutationObserver | undefined
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => {
        syncHostVarsFromDom()
      })
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['style', 'class', 'data-theme'],
      })
    }
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === 'theme-change') {
        const msgVars = event.data?.payload?.cssVariables
        if (msgVars && typeof msgVars === 'object') {
          const merged: Record<string, string> = { ...hostCssVarsRef.current }
          let changed = false
          for (const key of HOST_CSS_VAR_KEYS) {
            const raw = (msgVars as Record<string, unknown>)[key]
            if (typeof raw === 'string' && raw.trim() && merged[key] !== raw.trim()) {
              merged[key] = raw.trim()
              changed = true
            }
          }
          if (changed) {
            hostCssVarsRef.current = merged
            setHostCssVars(merged)
            return
          }
        }
        queueMicrotask(syncHostVarsFromDom)
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('message', handleMessage)
    }
    let mql: MediaQueryList | undefined
    const handleMedia = () => setMediaTheme(readMediaTheme())
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      mql = window.matchMedia('(prefers-color-scheme: light)')
      mql.addEventListener?.('change', handleMedia)
    }
    return () => {
      observer?.disconnect()
      if (typeof window !== 'undefined') {
        window.removeEventListener('message', handleMessage)
      }
      mql?.removeEventListener?.('change', handleMedia)
    }
  }, [])

  const layoutTier: BoardLayoutTier =
    containerWidth <= 640 ? 'narrow' : containerWidth > 860 ? 'wide' : 'medium'

  const toggleArchiveBox = () => {
    if (detailDirty) return showToast(tr(locale, 'savePlanFirst'))
    closeTaskDetail()
    setShowArchived(value => !value)
  }

  const setViewMode = (next: BoardViewMode) => {
    if (showArchived) {
      if (detailDirty) return showToast(tr(locale, 'savePlanFirst'))
      setShowArchived(false)
      closeTaskDetail()
    }
    if (viewMode === 'list' && next !== 'list') {
      setSelectedTaskId(null)
    }
    setViewModeState(next)
    try {
      globalThis.localStorage?.setItem('agy-board:viewMode', next)
    } catch {
      // ignore
    }
  }

  const setListGroupBy = (next: ListGroupBy) => {
    setListGroupByState(next)
    try {
      globalThis.localStorage?.setItem('agy-board:listGroupBy', next)
    } catch {
      // ignore
    }
  }

  const activeWorkspacePaths = useMemo(
    () => activeWorkspaceUris.map((u) => fileUriToPath(u)).filter(Boolean),
    [activeWorkspaceUris],
  )

  useEffect(() => {
    currentConversationIdRef.current = currentConversationId
    autoSyncedConvRef.current = null
  }, [currentConversationId])

  const fetchSnapshot = useCallback(async () => {
    const reads = snapshotReads.current
    const order = ++reads.requested
    const previous = reads.applied
    try {
      const next = await boardApi.getSnapshot(activeWorkspacePaths, currentConversationId || undefined)
      // A poll, a live event and an action can all be fetching at once. Keep
      // useful responses while a slow request is pending, but never move back.
      if (reads !== snapshotReads.current || order < reads.applied ||
          (previous !== reads.applied && next.revision < revisionRef.current)) return
      reads.applied = order
      revisionRef.current = next.revision
      setSnapshot(next)
      if (next.hostTheme) setPolledHostTheme(next.hostTheme)
      if (next.hostThemeSnapshot) setPolledHostThemeSnapshot(next.hostThemeSnapshot)
      if (next.standaloneUrl) setStandaloneUrl(next.standaloneUrl)
      setLoadError(null)
    } catch (err) {
      if (reads === snapshotReads.current && order === reads.requested) {
        setLoadError(err instanceof Error ? err.message : String(err))
      }
    }
  }, [activeWorkspacePaths, currentConversationId])

  useEffect(() => {
    const sidecar = getSidecar()
    if (!sidecar) return
    void sidecar.getWorkspaceUris().then((uris) => {
      if (Array.isArray(uris) && uris.length > 0) setActiveWorkspaceUris(uris)
    })
    return sidecar.onWorkspaceChange((uris) => {
      setActiveWorkspaceUris(uris)
    })
  }, [])

  useEffect(() => {
    if (!initialSnapshot && !demoMode) void fetchSnapshot()
    return discardPendingReads
  }, [fetchSnapshot, initialSnapshot, demoMode, discardPendingReads])

  useEffect(() => {
    if (initialSnapshot && !demoMode) return
    if (!showFilterPopover) return
    let cancelled = false
    void boardApi
      .getConversationGovernance()
      .then((res) => {
        if (!cancelled && res?.config) setGovernance(res.config)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [showFilterPopover, initialSnapshot, demoMode])

  useEffect(() => {
    if (initialSnapshot || demoMode) return
    const sidecar = getSidecar()
    let disposed = false
    let refreshingRevision: number | undefined
    const applyFocusSignal = (focus: BoardFocusRequest | null | undefined, serverTime?: number) => {
      if (disposed || demoControllerRef.current || !focus?.taskId || !focus.nonce) return
      if (focus.nonce === lastHandledFocusNonceRef.current) return
      const nowRef = typeof serverTime === 'number' && Number.isFinite(serverTime) ? serverTime : Date.now()
      if (focus.conversationId) {
        const activeConv = currentConversationIdRef.current
        const lineage = conversationLineageSetRef.current
        const matchesThisPane = Boolean(
          activeConv && (focus.conversationId === activeConv || lineage.has(focus.conversationId)),
        )
        if (!matchesThisPane) return
        lastHandledFocusNonceRef.current = focus.nonce
        saveLastHandledFocusNonce(focus.nonce)
        if (nowRef - focus.ts > CONVERSATION_FOCUS_TTL_MS) return
        autoSyncedConvRef.current = activeConv
      } else {
        lastHandledFocusNonceRef.current = focus.nonce
        saveLastHandledFocusNonce(focus.nonce)
        if (nowRef - focus.ts > FOCUS_REQUEST_TTL_MS) return
      }
      setPendingFocusTaskId(focus.taskId)
      const currentTasks = snapshotRef.current?.tasks ?? []
      const existing = currentTasks.find((t) => t.id === focus.taskId)
      if (existing) {
        setShowArchived(existing.archivedAt !== undefined)
        setUserDrilledIn(true)
        setSelectedTaskId(existing.id)
        setPendingFocusTaskId(null)
        showToast(locale === 'zh' ? `已定位到任务：${existing.title}` : `Focused task: ${existing.title}`)
      } else {
        void fetchSnapshot()
      }
    }
    const checkRevisionAndHostTheme = () => {
      const detectedConv = readHostConversationId()
      if (detectedConv !== currentConversationIdRef.current) {
        setCurrentConversationId(detectedConv)
      }
      void boardApi
        .getRevision()
        .then(({ revision, serverTime, hostTheme, hostThemeSnapshot, standaloneUrl: nextStandaloneUrl, focus }) => {
          if (disposed || demoControllerRef.current) return
          if (hostTheme) setPolledHostTheme(hostTheme)
          if (hostThemeSnapshot) setPolledHostThemeSnapshot(hostThemeSnapshot)
          if (nextStandaloneUrl) setStandaloneUrl(nextStandaloneUrl)
          if (revision !== revisionRef.current && refreshingRevision !== revision) {
            // Only a successful snapshot acknowledges the revision. Retry on
            // the next poll if the server went away between the two requests.
            refreshingRevision = revision
            void fetchSnapshot().finally(() => {
              if (refreshingRevision === revision) refreshingRevision = undefined
            })
          }
          if (focus) {
            applyFocusSignal(focus, serverTime)
          }
        })
        .catch(() => {})
    }
    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        checkRevisionAndHostTheme()
      }
    }
    checkRevisionAndHostTheme()
    if (!sidecar && typeof EventSource !== 'undefined') {
      const es = new EventSource('/api/events')
      es.addEventListener('revision', () => {
        if (!disposed && !demoControllerRef.current) void fetchSnapshot()
      })
      es.addEventListener('focus', (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data) as BoardFocusRequest
          applyFocusSignal(parsed)
        } catch {
          // ignore malformed focus event
        }
      })
      const themePoll = setInterval(checkRevisionAndHostTheme, 2000)
      if (typeof window !== 'undefined') {
        window.addEventListener('focus', onVisible)
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisible)
      }
      return () => {
        disposed = true
        es.close()
        clearInterval(themePoll)
        if (typeof window !== 'undefined') {
          window.removeEventListener('focus', onVisible)
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisible)
        }
      }
    }
    const poll = setInterval(checkRevisionAndHostTheme, 1500)
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onVisible)
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible)
    }
    return () => {
      disposed = true
      clearInterval(poll)
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onVisible)
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible)
      }
    }
  }, [fetchSnapshot, initialSnapshot, demoMode, locale, showToast])

  const activeHostMode = polledHostTheme ?? snapshot?.hostTheme ?? null
  const pinnedHostTheme =
    activeHostMode === 'dark' || activeHostMode === 'light' ? activeHostMode : null
  const activeHostThemeSnapshot = polledHostThemeSnapshot ?? snapshot?.hostThemeSnapshot ?? null

  const hostPalette = useMemo(
    () =>
      resolveHostPalette({
        hostThemeSnapshot: activeHostThemeSnapshot,
        hostCssVars,
        mediaPolarity: mediaTheme,
        explicitHostPolarity: pinnedHostTheme,
      }),
    [activeHostThemeSnapshot, hostCssVars, mediaTheme, pinnedHostTheme],
  )

  const computedTheme = useMemo(
    () =>
      computeThemeTokens({
        selection: themeSelection,
        contrast: contrastMode,
        customSeeds,
        hostPalette,
      }),
    [themeSelection, contrastMode, customSeeds, hostPalette],
  )

  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    root.dataset.theme = computedTheme.polarity
    root.dataset.polarity = computedTheme.polarity
    root.dataset.contrast = contrastMode
    root.dataset.themeSource = themeSelection === 'agy' ? 'host' : 'user'
    root.style.colorScheme = computedTheme.polarity
    for (const [prop, val] of Object.entries(computedTheme.cssVars)) {
      if (!HOST_CSS_VAR_SET.has(prop)) {
        root.style.setProperty(prop, val)
      }
    }
    const shell = shellRef.current
    if (shell) {
      for (const [prop, val] of Object.entries(computedTheme.cssVars)) {
        shell.style.setProperty(prop, val)
      }
      shell.style.setProperty('--primary', computedTheme.paletteSummary.primary)
      shell.style.setProperty('--primary-fg', computedTheme.paletteSummary.primaryFg)
    }
    if (themeSelection !== 'agy') {
      if (computedTheme.polarity === 'light') lastLightPresetRef.current = themeSelection
      else lastDarkPresetRef.current = themeSelection
    }
  }, [computedTheme, contrastMode, themeSelection])

  const persistThemeSelection = useCallback(
    (next: ThemeSelection, nextPolarity: ThemePolarity) => {
      setThemeSelection(next)
      try {
        globalThis.localStorage?.setItem('agy-board:themeSelection', next)
        if (next === 'agy') {
          globalThis.localStorage?.removeItem('agy-board:theme')
        } else {
          globalThis.localStorage?.setItem('agy-board:theme', nextPolarity)
        }
      } catch {
        // ignore
      }
    },
    [],
  )

  const selectThemeSelection = useCallback(
    (next: ThemeSelection) => {
      if (next === 'agy') {
        persistThemeSelection('agy', hostPalette.polarity)
        return
      }
      const preset = PRESET_BY_ID.get(next)
      const pol = preset?.polarity ?? computedTheme.polarity
      if (pol === 'light') lastLightPresetRef.current = next
      else lastDarkPresetRef.current = next
      persistThemeSelection(next, pol)
    },
    [computedTheme.polarity, hostPalette.polarity, persistThemeSelection],
  )

  const selectTheme = (next: 'system' | 'light' | 'dark') => {
    if (next === 'system') {
      selectThemeSelection('agy')
    } else if (themeSelection !== 'agy') {
      if (computedTheme.polarity !== next) selectThemeSelection(flipThemeSelection(themeSelection, computedTheme.polarity))
    } else {
      selectThemeSelection(next === 'light' ? lastLightPresetRef.current : lastDarkPresetRef.current)
    }
  }

  const handleFlipThemePolarity = () => {
    const flipped = flipThemeSelection(
      themeSelection,
      computedTheme.polarity,
      lastLightPresetRef.current,
      lastDarkPresetRef.current,
    )
    selectThemeSelection(flipped)
  }

  const handleChangeContrast = (next: ContrastMode) => {
    setContrastMode(next)
    try {
      globalThis.localStorage?.setItem('agy-board:contrast', next)
    } catch {
      // ignore
    }
  }

  const handleUpdateCustomSeed = (field: 'bg' | 'fg' | 'accent', hex: string) => {
    const pol = computedTheme.polarity
    setCustomSeeds((prev) => {
      const nextMap = {
        ...prev,
        [pol]: {
          ...(prev[pol] ?? {}),
          [field]: hex.toUpperCase(),
        },
      }
      try {
        globalThis.localStorage?.setItem('agy-board:customSeeds', JSON.stringify(nextMap))
      } catch {
        // ignore
      }
      return nextMap
    })
  }

  const handleResetCustomSeeds = () => {
    const pol = computedTheme.polarity
    setCustomSeeds((prev) => {
      const nextMap = { ...prev, [pol]: null }
      try {
        globalThis.localStorage?.setItem('agy-board:customSeeds', JSON.stringify(nextMap))
      } catch {
        // ignore
      }
      return nextMap
    })
  }

  const toggleLocale = () => {
    const next: Locale = locale === 'en' ? 'zh' : 'en'
    setLocale(next)
    try {
      globalThis.localStorage?.setItem('agy-board:locale', next)
    } catch {
      // ignore
    }
  }

  const toggleAutoOpenSession = () => {
    const next = !autoOpenSession
    setAutoOpenSession(next)
    try {
      globalThis.localStorage?.setItem('agy-board:autoOpenSession', String(next))
    } catch {
      // ignore
    }
  }

  const toggleFollowConversation = () => {
    const next = !followConversation
    setFollowConversation(next)
    try {
      globalThis.localStorage?.setItem('agy-board:followConversation', String(next))
    } catch {
      // ignore
    }
  }

  const handleToggleGovernance = async (
    key: 'autoRename' | 'autoTag' | 'autoGroup' | 'autoArchiveOnFinish',
  ) => {
    const nextVal = !governance[key]
    setGovernance((prev) => ({ ...prev, [key]: nextVal }))
    try {
      const res = await boardApi.updateConversationGovernance({ [key]: nextVal })
      if (res?.config) setGovernance(res.config)
    } catch (err) {
      setGovernance((prev) => ({ ...prev, [key]: !nextVal }))
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleCleanupFinishedConversations = async () => {
    if (cleaningConversations) return
    setCleaningConversations(true)
    try {
      const res = await boardApi.cleanupFinishedConversations()
      if (!res.available) {
        showToast(
          locale === 'zh'
            ? '当前环境不支持 Antigravity 2.35+ 会话归档接口'
            : 'Antigravity 2.35+ archive API is unavailable',
        )
      } else if (res.candidateCount === 0) {
        showToast(
          locale === 'zh'
            ? '没有需要清理的已完结会话'
            : 'No finished conversations to archive',
        )
      } else if (res.failedIds.length > 0) {
        showToast(
          locale === 'zh'
            ? `已归档 ${res.archivedIds.length} 个已完结会话（${res.failedIds.length} 个失败）`
            : `Archived ${res.archivedIds.length} finished chat(s) (${res.failedIds.length} failed)`,
        )
      } else {
        showToast(
          demoMode
            ? locale === 'zh'
              ? `演示沙箱：已模拟归档 ${res.archivedIds.length} 个已完结会话`
              : `Demo Sandbox: simulated archiving ${res.archivedIds.length} finished chat(s)`
            : locale === 'zh'
              ? `已归档 ${res.archivedIds.length} 个已完结会话`
              : `Archived ${res.archivedIds.length} finished chat(s)`,
        )
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setCleaningConversations(false)
    }
  }

  const allTasks = snapshot?.tasks ?? []
  const workspaces = snapshot?.workspaces ?? []

  const conversationMatches = useMemo(() => {
    if (!currentConversationId || demoMode) return []
    if (
      snapshot?.conversationContext &&
      snapshot.conversationContext.conversationId === currentConversationId
    ) {
      return snapshot.conversationContext.matches
    }
    return matchTasksForConversation(allTasks, currentConversationId)
  }, [allTasks, currentConversationId, demoMode, snapshot?.conversationContext])

  const conversationLineageSet = useMemo(() => {
    const set = new Set<string>()
    if (currentConversationId) set.add(currentConversationId)
    if (
      snapshot?.conversationContext &&
      snapshot.conversationContext.conversationId === currentConversationId
    ) {
      for (const id of snapshot.conversationContext.lineageIds) {
        if (id) set.add(id)
      }
    }
    return set
  }, [currentConversationId, snapshot?.conversationContext])

  const conversationLineageSetRef = useRef<Set<string>>(conversationLineageSet)
  useEffect(() => {
    conversationLineageSetRef.current = conversationLineageSet
  }, [conversationLineageSet])

  const currentConversationTaskIds = useMemo(
    () => new Set(conversationMatches.map((m) => m.taskId)),
    [conversationMatches],
  )
  const primaryConversationMatch = conversationMatches[0]
  const primaryConversationTask = primaryConversationMatch
    ? allTasks.find((t) => t.id === primaryConversationMatch.taskId) ?? null
    : null

  useEffect(() => {
    if (!currentConversationId || !followConversation || demoMode || !snapshot || showArchived) return
    if (pendingFocusTaskId || detailDirty) return
    if (autoSyncedConvRef.current === currentConversationId) return
    const top = conversationMatches[0]
    if (!top) return
    if (!shouldAutoOpenConversationMatch(top)) {
      autoSyncedConvRef.current = currentConversationId
      return
    }
    const target = allTasks.find((t) => t.id === top.taskId)
    if (!target) return
    autoSyncedConvRef.current = currentConversationId
    if (containerWidth < 820 && viewMode === 'focus' && !userDrilledIn) {
      // Narrow Aux Pane: keep FocusView list visible & rely on Current Session Bar until user clicks
      return
    }
    if (!selectedTaskId) {
      setSelectedTaskId(target.id)
    }
  }, [
    allTasks,
    containerWidth,
    conversationMatches,
    currentConversationId,
    demoMode,
    detailDirty,
    followConversation,
    showArchived,
    pendingFocusTaskId,
    selectedTaskId,
    snapshot,
    userDrilledIn,
    viewMode,
  ])

  const sortedWorkspaces = useMemo(() => {
    return [...workspaces].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1
      return a.name.localeCompare(b.name)
    })
  }, [workspaces])

  const workspaceSelectOptionValues = useMemo(() => {
    const values = new Set<string>([''])
    for (const ws of sortedWorkspaces) {
      values.add(ws.id)
      const folders = collectWorkspaceFolders(ws)
      const hasMulti =
        folders.length > 1 ||
        (folders.length === 1 && pathComparisonKey(folders[0]) !== pathComparisonKey(ws.rootPath))
      if (hasMulti) {
        for (const fp of folders) {
          values.add(`path:${fp}`)
        }
      }
    }
    return values
  }, [sortedWorkspaces])

  const normalizeCardWorkspaceFilter = useCallback(
    (rawKey: string): string => {
      if (!rawKey.startsWith('path:')) return rawKey
      const targetKey = pathComparisonKey(rawKey.slice(5))
      if (!targetKey) return rawKey
      for (const ws of sortedWorkspaces) {
        const folders = collectWorkspaceFolders(ws)
        const hasMulti =
          folders.length > 1 ||
          (folders.length === 1 && pathComparisonKey(folders[0]) !== pathComparisonKey(ws.rootPath))
        if (!hasMulti && folders.length === 1 && pathComparisonKey(folders[0]) === targetKey) {
          return ws.id
        }
        if (hasMulti) {
          const exactFolder = folders.find((fp) => pathComparisonKey(fp) === targetKey)
          if (exactFolder) return `path:${exactFolder}`
        }
      }
      return rawKey
    },
    [sortedWorkspaces],
  )

  const resolvedSelectFilterValue = useMemo(() => {
    if (!workspaceFilter) return ''
    if (workspaceFilter === '__unbound__') return '__unbound__'
    if (workspaceSelectOptionValues.has(workspaceFilter)) return workspaceFilter
    if (workspaceFilter.startsWith('ws:') && workspaceSelectOptionValues.has(workspaceFilter.slice(3))) {
      return workspaceFilter.slice(3)
    }
    const normalized = normalizeCardWorkspaceFilter(workspaceFilter)
    if (workspaceSelectOptionValues.has(normalized)) return normalized
    return ''
  }, [workspaceFilter, workspaceSelectOptionValues, normalizeCardWorkspaceFilter])

  const knownTagEntries = useMemo(() => {
    const counts = new Map<string, number>()
    for (const task of allTasks) {
      if (showArchived) {
        if (task.archivedAt === undefined) continue
      } else {
        if (
          task.archivedAt !== undefined ||
          task.phase === 'closed' ||
          task.userMarks?.ignoredAt !== undefined
        ) {
          continue
        }
      }
      if (onlyThisWorkspace && activeWorkspacePaths.length > 0) {
        if (!task.workspacePath) continue
        const matchesActive = activeWorkspacePaths.some(
          (ap) => isPathEqualOrInside(task.workspacePath!, ap) || isPathEqualOrInside(ap, task.workspacePath!),
        )
        if (!matchesActive) continue
      } else if (workspaceFilter) {
        if (!matchesWorkspaceFilter(task, workspaceFilter, workspaces)) continue
      }
      const seenOnTask = new Set<string>()
      for (const tag of task.tags) {
        const clean = tag.name.trim()
        if (clean && !seenOnTask.has(clean)) {
          seenOnTask.add(clean)
          counts.set(clean, (counts.get(clean) ?? 0) + 1)
        }
      }
    }
    return [...counts.entries()]
      .sort(([a, countA], [b, countB]) => (countB !== countA ? countB - countA : a.localeCompare(b)))
      .map(([name, count]) => ({ name, count }))
  }, [allTasks, showArchived, onlyThisWorkspace, activeWorkspacePaths, workspaceFilter, workspaces])

  const knownTags = useMemo(() => knownTagEntries.map((entry) => entry.name), [knownTagEntries])

  const TAG_COLLAPSE_LIMIT = 10
  const visibleTagEntries = useMemo(() => {
    if (showAllTags || knownTagEntries.length <= TAG_COLLAPSE_LIMIT) return knownTagEntries
    const top = knownTagEntries.slice(0, TAG_COLLAPSE_LIMIT)
    if (selectedTag && !top.some((e) => e.name === selectedTag)) {
      const match = knownTagEntries.find((e) => e.name === selectedTag)
      if (match) return [...top, match]
    }
    return top
  }, [knownTagEntries, showAllTags, selectedTag])
  const hiddenTagCount = knownTagEntries.length - visibleTagEntries.length

  const filteredTasks = useMemo(() => {
    return allTasks.filter((task) => {
      if (showArchived ? task.archivedAt === undefined : task.archivedAt !== undefined) return false

      if (onlyThisWorkspace && activeWorkspacePaths.length > 0) {
        if (!task.workspacePath) return false
        const matchesActive = activeWorkspacePaths.some(
          (ap) => isPathEqualOrInside(task.workspacePath!, ap) || isPathEqualOrInside(ap, task.workspacePath!),
        )
        if (!matchesActive) return false
      } else if (workspaceFilter) {
        if (!matchesWorkspaceFilter(task, workspaceFilter, workspaces)) return false
      }

      if (selectedTag && !task.tags.some((t) => t.name === selectedTag)) return false
      if (onlyScheduled && !hasAnyScheduleOrReminder(task)) return false
      if (!matchesBoardSearch(task, search)) return false
      return true
    })
  }, [allTasks, showArchived, onlyThisWorkspace, activeWorkspacePaths, workspaceFilter, workspaces, selectedTag, onlyScheduled, search])

  useEffect(() => {
    if (!selectedTag) return
    if (knownTags.includes(selectedTag)) return
    if (filteredTasks.length === 0) {
      setSelectedTag('')
    }
  }, [selectedTag, knownTags, filteredTasks.length])

  const hasNonSearchFilter = Boolean(workspaceFilter || onlyThisWorkspace || selectedTag || showArchived || onlyScheduled)

  const scheduledTaskCount = useMemo(
    () => allTasks.filter((t) => (showArchived ? t.archivedAt !== undefined : t.archivedAt === undefined) && hasAnyScheduleOrReminder(t)).length,
    [allTasks, showArchived],
  )

  const finishedConversationCount = useMemo(() => {
    const openConvIds = new Set<string>()
    for (const t of allTasks) {
      if (t.archivedAt === undefined && t.phase !== 'closed') {
        for (const c of t.conversations) openConvIds.add(c.conversationId)
      }
    }
    const candidates = new Set<string>()
    for (const t of allTasks) {
      if (t.phase !== 'closed' && t.archivedAt === undefined) continue
      for (const c of t.conversations) {
        if (c.role === 'origin' || c.role === 'reference') continue
        if (!openConvIds.has(c.conversationId)) candidates.add(c.conversationId)
      }
      for (const ex of t.executions) {
        if (ex.conversationId && ex.endedAt !== undefined && !openConvIds.has(ex.conversationId)) {
          candidates.add(ex.conversationId)
        }
      }
    }
    return candidates.size
  }, [allTasks])

  const activeWorkspaceLabel = useMemo(() => {
    if (!workspaceFilter) return ''
    if (workspaceFilter === '__unbound__') return tr(locale, 'unboundBadge')
    if (workspaceFilter.startsWith('path:')) return pathBasename(workspaceFilter.slice(5)) || normalizeFsPath(workspaceFilter.slice(5))
    const ws = workspaces.find((w) => w.id === workspaceFilter || `ws:${w.id}` === workspaceFilter)
    return ws?.name ?? workspaceFilter
  }, [workspaceFilter, workspaces, locale])

  const workspaceScopeLabel = onlyThisWorkspace
    ? tr(locale, 'thisWorkspace')
    : workspaceFilter
      ? activeWorkspaceLabel || normalizeFsPath(workspaceFilter.replace(/^path:/, ''))
      : tr(locale, 'allWorkspaces')

  const now = snapshot?.serverTime ?? Date.now()
  const dueReminderTasks = useMemo(
    () =>
      allTasks.filter(
        (t) =>
          t.archivedAt === undefined &&
          t.phase !== 'closed' &&
          t.userMarks?.ignoredAt === undefined &&
          !isTaskSnoozed(t, now) &&
          t.subPhase !== 'paused' &&
          ((!t.reminderFromSchedule && t.reminderAt !== undefined &&
            t.reminderAt <= now &&
            (t.remindedAt === undefined || t.remindedAt < t.reminderAt)) ||
            (t.phase === 'needs_you' && t.subPhase === 'reminder_due')),
      ),
    [allTasks, now],
  )

  const missedScheduleTasks = useMemo(
    () =>
      allTasks.filter(
        (t) =>
          t.archivedAt === undefined &&
          t.phase !== 'closed' &&
          t.userMarks?.ignoredAt === undefined &&
          !isTaskSnoozed(t, now) &&
          isMissedSchedule(t.schedule),
      ),
    [allTasks, now],
  )

  const selectedTask = selectedTaskId ? allTasks.find((t) => t.id === selectedTaskId) ?? null : null
  useEffect(() => {
    if (!detailDirty && selectedTask && (selectedTask.archivedAt !== undefined) !== showArchived) closeTaskDetail()
  }, [closeTaskDetail, detailDirty, selectedTask, showArchived])
  const sessionDefaultPermission = snapshot?.sessionDefaultPermission ?? 'read-only'
  // A newer snapshot must not turn the user's confirmation into a different action.
  const dispatchConfirmTask = dispatchRequest && selectedTask?.id === dispatchRequest.id &&
    selectedTask.updatedAt === dispatchRequest.updatedAt && selectedTask.phase === dispatchRequest.phase &&
    selectedTask.subPhase === dispatchRequest.subPhase && selectedTask.approvalDigest === dispatchRequest.approvalDigest &&
    selectedTask.planReceipt === dispatchRequest.planReceipt &&
    canRequestDispatch(selectedTask, sessionDefaultPermission) ? selectedTask : null
  const dispatchConfirmTaskId = dispatchConfirmTask?.id
  useEffect(() => {
    if (dispatchRequest && !dispatchConfirmTask) setDispatchRequest(null)
  }, [dispatchRequest, dispatchConfirmTask])

  const enterDemoSandbox = useCallback(() => {
    preSandboxStateRef.current = {
      snapshot,
      workspaceFilter,
      onlyThisWorkspace,
      selectedTag,
      onlyScheduled,
      showArchived,
      search,
    }
    discardPendingReads()
    const ctrl = createDemoSandboxController({ locale })
    demoControllerRef.current = ctrl
    setBoardApiSandbox(ctrl.api)
    setUndoStack([])
    undoStackRef.current = []
    setDemoMode(true)
    setSelectedTaskId(null)
    setWorkspaceFilter('')
    setOnlyThisWorkspace(false)
    setSelectedTag('')
    setOnlyScheduled(false)
    setShowArchived(false)
    setSearch('')
    setLoadError(null)
    setSnapshot(ctrl.getSnapshot())
    setShowFilterPopover(false)
    showToast(tr(locale, 'demoSandboxEntered'))
  }, [discardPendingReads, locale, onlyScheduled, onlyThisWorkspace, search, selectedTag, showArchived, showToast, snapshot, workspaceFilter])

  const resetDemoSandbox = useCallback(() => {
    if (!demoControllerRef.current) return
    discardPendingReads()
    const next = demoControllerRef.current.reset(Date.now(), locale)
    setUndoStack([])
    undoStackRef.current = []
    setSnapshot(next)
    setSelectedTaskId(null)
    setWorkspaceFilter('')
    setOnlyThisWorkspace(false)
    setSelectedTag('')
    setOnlyScheduled(false)
    setShowArchived(false)
    setSearch('')
    showToast(tr(locale, 'demoSandboxResetToast'))
  }, [discardPendingReads, locale, showToast])

  const exitDemoSandbox = useCallback(() => {
    discardPendingReads()
    setBoardApiSandbox(null)
    demoControllerRef.current = null
    setUndoStack([])
    undoStackRef.current = []
    setDemoMode(false)
    setSelectedTaskId(null)
    setShowFilterPopover(false)
    const saved = preSandboxStateRef.current
    preSandboxStateRef.current = null
    if (saved) {
      setWorkspaceFilter(saved.workspaceFilter)
      setOnlyThisWorkspace(saved.onlyThisWorkspace)
      setSelectedTag(saved.selectedTag)
      setOnlyScheduled(saved.onlyScheduled)
      setShowArchived(saved.showArchived)
      setSearch(saved.search)
      if (saved.snapshot) {
        setSnapshot(saved.snapshot)
      }
    }
    showToast(tr(locale, 'demoSandboxExited'))
  }, [discardPendingReads, showToast])

  const handleJump = async (
    conversationId: string,
    options?: { split?: 'right'; taskId?: string },
  ) => {
    try {
      const res = await boardApi.jumpToConversation(conversationId, options)
      showToast(res.message)
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleConfirmPermission = async (taskId: string) => {
    if (hasPendingEdit(taskId)) return
    try {
      const task = allTasks.find((t) => t.id === taskId)
      if (!task) return
      await boardApi.confirmPermission(task)
      showToast(locale === 'zh' ? '权限已确认' : 'Permission confirmed')
      await fetchSnapshot()
    } catch (err) {
      await handlePlanError(err)
    }
  }

  const handleApproveAndClose = async (taskId: string) => {
    const prev = allTasks.find((t) => t.id === taskId)
    if (!prev || hasPendingEdit(taskId)) return
    try {
      const result = await boardApi.transitionTask(taskId, 'closed', { subPhase: 'done' }, prev)
      pushUndo({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        labelZh: '验收通过',
        labelEn: 'Approve & complete',
        ...undoPhase(prev, result.task),
      })
      showToast(locale === 'zh' ? '已验收通过' : 'Approved & completed', { canUndo: true })
      await fetchSnapshot()
    } catch (err) {
      await handlePlanError(err)
    }
  }

  const handleScheduleError = async (err: unknown) => {
    if (err instanceof Error && err.message.includes('schedule-changed')) {
      showToast(tr(locale, 'scheduleChanged'))
      await fetchSnapshot()
    } else showToast(err instanceof Error ? err.message : String(err))
  }

  const handleAcceptScheduleCycle = async (taskId: string) => {
    try {
      const { task: updated } = await boardApi.completeScheduleCycle(taskId, { scheduleReceipt: allTasks.find(t => t.id === taskId)?.scheduleReceipt })
      showToast(acceptedRoundMessage(locale, updated.schedule))
      await fetchSnapshot()
    } catch (err) {
      await handleScheduleError(err)
    }
  }

  const handleCatchUpRun = async (taskId: string) => {
    try {
      await boardApi.catchUpSchedule(taskId, 'run', allTasks.find(t => t.id === taskId)?.scheduleReceipt)
      showToast(locale === 'zh' ? '已立即补跑' : 'Caught up schedule')
      await fetchSnapshot()
    } catch (err) {
      await handleScheduleError(err)
    }
  }

  const handleCatchUpSkip = async (taskId: string) => {
    try {
      await boardApi.catchUpSchedule(taskId, 'skip', allTasks.find(t => t.id === taskId)?.scheduleReceipt)
      showToast(locale === 'zh' ? '已跳过本次补跑' : 'Skipped missed slot')
      await fetchSnapshot()
    } catch (err) {
      await handleScheduleError(err)
    }
  }

  const hasPendingEdit = useCallback((id: string) => {
    if (!detailDirty || id !== selectedTaskId) return false
    showToast(tr(locale, 'savePlanFirst'))
    return true
  }, [detailDirty, selectedTaskId, showToast, locale])

  const handlePlanError = useCallback(async (err: unknown) => {
    if (err instanceof Error && /approval-changed|dispatch-changed|step-in-use/.test(err.message)) {
      showToast(tr(locale, err.message.includes('step-in-use') ? 'stepInUse' : 'approvalChanged'))
      await fetchSnapshot()
    } else showToast(err instanceof Error ? err.message : String(err))
  }, [fetchSnapshot, locale, showToast])

  const handleAlertStartSession = async (task: TaskRecord) => {
    if (hasPendingEdit(task.id)) return
    if (!task.workspacePath && !task.workspaceId) {
      setSelectedTaskId(task.id)
      return
    }
    try {
      const res = await boardApi.dispatch(task.id, { mode: 'auto', planReceipt: task.planReceipt })
      if (autoOpenSession && res.conversationId) {
        void boardApi.jumpToConversation(res.conversationId, { taskId: task.id })
      }
      showToast(
        demoMode
          ? locale === 'zh'
            ? `演示沙箱：已模拟拉起会话 ${res.conversationId.slice(0, 8)}`
            : `Demo Sandbox: simulated session ${res.conversationId.slice(0, 8)}`
          : locale === 'zh'
            ? `已拉起会话 ${res.conversationId.slice(0, 8)}`
            : `Started session ${res.conversationId.slice(0, 8)}`,
      )
      await fetchSnapshot()
    } catch (err) {
      await handlePlanError(err)
    }
  }

  const handleReminder = async (task: TaskRecord, action: 'ack' | 'snooze') => {
    try {
      await boardApi.respondToReminder(task, action)
      showToast(tr(locale, action === 'ack' ? 'reminderAcknowledged' : 'reminderSnoozed'))
    } catch (err) {
      showToast(err instanceof Error && err.message.includes('reminder-changed')
        ? tr(locale, 'reminderChanged') : err instanceof Error ? err.message : String(err))
    }
    await fetchSnapshot()
  }

  const handleToggleManualComplete = async (task: TaskRecord) => {
    if (hasPendingEdit(task.id)) return
    if (hasPendingPersonalWork(task)) return
    if (isPersonalRound(task)) return handleAcceptScheduleCycle(task.id)
    try {
      const result = task.phase === 'closed'
        ? await boardApi.transitionTask(task.id, 'todo', { subPhase: 'ready' }, task)
        : await boardApi.transitionTask(task.id, 'closed', { subPhase: 'done' }, task)
      pushUndo({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        labelZh: task.phase === 'closed' ? '恢复未完成' : '标记完成',
        labelEn: task.phase === 'closed' ? 'Reopen' : 'Complete',
        ...undoPhase(task, result.task),
      })
      showToast(
        task.phase === 'closed'
          ? locale === 'zh'
            ? '已恢复为待办'
            : 'Reopened'
          : locale === 'zh'
            ? '已完成'
            : 'Completed',
        { canUndo: true },
      )
      await fetchSnapshot()
    } catch (err) {
      await handlePlanError(err)
    }
  }

  const handleToggleIgnore = async (taskId: string, ignore: boolean) => {
    try {
      await boardApi.setMarks(taskId, { ignore })
      pushUndo({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        labelZh: ignore ? '忽略任务' : '寻回任务',
        labelEn: ignore ? 'Ignore' : 'Restore',
        undo: async () => {
          await boardApi.setMarks(taskId, { ignore: !ignore })
        },
      })
      showToast(ignore ? tr(locale, 'ignoreTask') : tr(locale, 'unignoreTask'), { canUndo: true })
      await fetchSnapshot()
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleTogglePin = useCallback(
    async (taskId: string, pin: boolean) => {
      try {
        await boardApi.setMarks(taskId, { pin })
        pushUndo({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          labelZh: pin ? '星标置顶' : '取消星标',
          labelEn: pin ? 'Star' : 'Unstar',
          undo: async () => {
            await boardApi.setMarks(taskId, { pin: !pin })
          },
        })
        showToast(pin ? tr(locale, 'pinToFocus') : tr(locale, 'unpinFromFocus'), { canUndo: true })
        await fetchSnapshot()
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      }
    },
    [fetchSnapshot, locale, pushUndo, showToast],
  )

  const handleSnoozeTask = useCallback(
    async (taskId: string, snoozeUntil: number | null) => {
      const prevSnoozed = snapshotRef.current?.tasks.find((t) => t.id === taskId)?.userMarks?.snoozedUntil ?? null
      try {
        await boardApi.setMarks(taskId, { snoozeUntil })
        pushUndo({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          labelZh: snoozeUntil === null ? '解除延后' : '延后提醒',
          labelEn: snoozeUntil === null ? 'Unsnooze' : 'Snooze',
          undo: async () => {
            await boardApi.setMarks(taskId, { snoozeUntil: prevSnoozed })
          },
        })
        showToast(
          snoozeUntil === null
            ? locale === 'zh'
              ? '已解除延后'
              : 'Unsnoozed'
            : locale === 'zh'
              ? '已延后提醒'
              : 'Snoozed',
          { canUndo: true },
        )
        await fetchSnapshot()
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      }
    },
    [fetchSnapshot, locale, pushUndo, showToast],
  )

  const handleApproveDraftToReady = useCallback(
    async (task: TaskRecord) => {
      if (hasPendingEdit(task.id)) return
      try {
        const result = await boardApi.transitionTask(task.id, 'todo', { subPhase: 'ready' }, task)
        pushUndo({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          labelZh: '草稿转 Ready',
          labelEn: 'Approve draft',
          ...undoPhase(task, result.task),
        })
        showToast(locale === 'zh' ? '已审校，移入 Ready' : 'Approved to Ready', { canUndo: true })
        await fetchSnapshot()
      } catch (err) {
        await handlePlanError(err)
      }
    },
    [fetchSnapshot, handlePlanError, hasPendingEdit, locale, pushUndo, showToast],
  )

  const handleReturnToDraft = useCallback(
    async (task: TaskRecord) => {
      if (hasPendingEdit(task.id)) return
      try {
        const result = await boardApi.transitionTask(task.id, 'todo', { subPhase: 'draft' }, task)
        pushUndo({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          labelZh: '退回 AI 草稿',
          labelEn: 'Return to AI Draft',
          ...undoPhase(task, result.task),
        })
        showToast(tr(locale, 'returnToDraft'), { canUndo: true })
        await fetchSnapshot()
      } catch (err) {
        await handlePlanError(err)
      }
    },
    [fetchSnapshot, handlePlanError, hasPendingEdit, locale, pushUndo, showToast],
  )

  const handleUndo = useCallback(async () => {
    if (undoInFlightRef.current) return false
    const stack = undoStackRef.current
    if (stack.length === 0) return false
    const latest = stack[stack.length - 1]
    if ((latest.plan && hasPendingEdit(latest.plan.after.id)) || latest.taskIds?.some(hasPendingEdit)) return false
    const nextStack = stack.slice(0, -1)
    undoStackRef.current = nextStack
    setUndoStack(nextStack)
    undoInFlightRef.current = true
    try {
      const restored = await latest.undo(latest.plan?.after)
      if (restored) setUndoStack(prev => linkPreviousUndo(prev, latest, restored))
      await fetchSnapshot()
      showToast(locale === 'zh' ? `已撤销：${latest.labelZh}` : `Undone: ${latest.labelEn}`)
      return true
    } catch (err) {
      await handlePlanError(err)
      return false
    } finally {
      undoInFlightRef.current = false
    }
  }, [fetchSnapshot, handlePlanError, hasPendingEdit, locale, showToast])

  const handleConfirmShortcutDispatch = useCallback(
    async (task: TaskRecord) => {
      if (dispatchConfirmBusy || hasPendingEdit(task.id)) return
      setDispatchConfirmBusy(true)
      try {
        const needsPerm = requiresPermissionConfirmation(
          task,
          snapshot?.sessionDefaultPermission ?? 'read-only',
        )
        const approved = needsPerm ? (await boardApi.confirmPermission(task)).task : task
        const res = await boardApi.dispatch(task.id, { mode: 'auto', planReceipt: approved.planReceipt })
        if (autoOpenSession && res.conversationId) {
          void boardApi.jumpToConversation(res.conversationId, { taskId: task.id }).catch(() => {})
        }
        showToast(
          demoMode
            ? locale === 'zh'
              ? `演示沙箱：已模拟启动会话 ${res.conversationId.slice(0, 8)}`
              : `Demo Sandbox: simulated session ${res.conversationId.slice(0, 8)}`
            : locale === 'zh'
              ? `已启动会话 ${res.conversationId.slice(0, 8)}`
              : `Started session ${res.conversationId.slice(0, 8)}`,
        )
        setDispatchRequest(null)
        await fetchSnapshot()
      } catch (err) {
        await handlePlanError(err)
      } finally {
        setDispatchConfirmBusy(false)
      }
    },
    [autoOpenSession, demoMode, dispatchConfirmBusy, fetchSnapshot, handlePlanError, hasPendingEdit, locale, showToast, snapshot?.sessionDefaultPermission],
  )

  const isDetailVisible = Boolean(
    selectedTask && (viewMode !== 'focus' || containerWidth >= 820 || userDrilledIn || detailDirty),
  )

  // Only follow a user opening a card. A background conversation match must not take focus from chat.
  useLayoutEffect(() => {
    const shell = shellRef.current
    if (!shell) return
    const opening = focusDetail.current
    const closing = returnToCard.current
    focusDetail.current = null
    returnToCard.current = null
    if (!opening && !closing) return
    const doc = shell.ownerDocument
    if (!doc.hasFocus() || (doc.activeElement !== doc.body && !shell.contains(doc.activeElement))) return
    if (opening && opening === selectedTaskId) {
      shell.querySelector<HTMLElement>('[data-detail-id]')?.focus({ preventScroll: true })
    } else if (closing && !selectedTaskId) {
      const row = [...shell.querySelectorAll<HTMLElement>('[data-organize-id]')].find(el => el.dataset.organizeId === closing)
      ;(row ?? shell).focus({ preventScroll: true })
    }
  }, [selectedTaskId, isDetailVisible])

  useLayoutEffect(() => {
    const shell = shellRef.current
    if (!dispatchConfirmTaskId || !shell || !shell.ownerDocument.hasFocus()) return
    const previous = shell.ownerDocument.activeElement
    if (!(previous instanceof HTMLElement) || !shell.contains(previous)) return
    const dialog = shell.querySelector<HTMLElement>('[data-testid="dispatch-confirm-dialog"]')
    dialog?.focus({ preventScroll: true })
    return () => {
      if (shell.ownerDocument.hasFocus() && dialog?.contains(shell.ownerDocument.activeElement)) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [dispatchConfirmTaskId])

  useEffect(() => {
    const shell = shellRef.current
    if (!shell) return
    const onReviewKeyDown = (e: KeyboardEvent) => {
      const target = boardKeyTarget(shell, e)
      if (!target) return
      const undoChord = isUndoChord(e, shell.ownerDocument)
      if (!undoChord && shouldIgnoreBoardShortcut(e, shell.ownerDocument)) return
      if (showHelpPopover && e.key === 'Escape') {
        e.preventDefault()
        setShowHelpPopover(false)
        return
      }
      if (dispatchConfirmTaskId) {
        if (e.key === 'Escape') {
          e.preventDefault()
          setDispatchRequest(null)
          return
        }
        if (
          e.key === 'Enter' && target.matches('[data-testid="dispatch-confirm-dialog"]') &&
          !dispatchConfirmBusy &&
          dispatchConfirmTask &&
          !(dispatchConfirmTask.phase === 'todo' && dispatchConfirmTask.subPhase === 'draft')
        ) {
          e.preventDefault()
          void handleConfirmShortcutDispatch(dispatchConfirmTask)
        }
        return
      }

      if (showNewModal || showFilterPopover || showThemeStudio) return
      if (e.key === '?' && (showHelpPopover || !boardOverlayOpen(shell))) {
        e.preventDefault()
        setShowHelpPopover((v) => !v)
        return
      }

      const action = resolveReviewShortcut(e.key)
      if (!action || boardOverlayOpen(shell) || shell.querySelector('.organize-bar, .list-batch-bar')) return
      if (action === 'undo' && undoStackRef.current.length > 0) {
        e.preventDefault()
        void handleUndo()
        return
      }

      if (!isDetailVisible || !selectedTask) return
      const detailId = target.closest<HTMLElement>('[data-detail-id]')?.dataset.detailId
      const rowId = target.closest<HTMLElement>('[data-organize-id]')?.dataset.organizeId
      if (detailId !== selectedTask.id && rowId !== selectedTask.id && !target.matches('.list-master-pane')) return
      e.preventDefault()
      if (action === 'undo') {
        if (
          selectedTask.phase === 'todo' &&
          selectedTask.subPhase === 'ready' &&
          selectedTask.createdBy === 'ai' &&
          !hasOpenExecution(selectedTask)
        ) {
          void handleReturnToDraft(selectedTask)
        } else {
          showToast(locale === 'zh' ? '暂无可撤销操作' : 'Nothing to undo')
        }
        return
      }

      if (selectedTask.archivedAt !== undefined) return
      if (selectedTask.userMarks?.laterAt !== undefined) {
        showToast(locale === 'zh' ? '请先移回待排期' : 'Move this task out of Later first.')
        return
      }
      if (action === 'approve_draft') {
        if (selectedTask.archivedAt === undefined && selectedTask.phase === 'todo' && selectedTask.subPhase === 'draft') {
          void handleApproveDraftToReady(selectedTask)
        } else {
          showToast(
            locale === 'zh' ? '仅 AI 草稿可通过 A 审校转 Ready' : 'Only AI Drafts can be approved with A',
          )
        }
        return
      }

      if (action === 'toggle_focus') {
        const nextPin = !Boolean(selectedTask.userMarks?.pinnedAt)
        void handleTogglePin(selectedTask.id, nextPin)
        return
      }

      if (action === 'snooze') {
        if (selectedTask.archivedAt !== undefined || selectedTask.phase === 'closed') {
          showToast(
            locale === 'zh' ? '已收尾或归档任务不可延后' : 'Closed or archived tasks cannot be snoozed',
          )
          return
        }
        const nowMs = Date.now()
        if (isTaskSnoozed(selectedTask, nowMs)) {
          void handleSnoozeTask(selectedTask.id, null)
        } else {
          void handleSnoozeTask(selectedTask.id, computeSnoozeTarget('2h', nowMs))
        }
        return
      }

      if (action === 'dispatch') {
        if (e.repeat || selectedTask.archivedAt !== undefined || selectedTask.phase === 'closed') return
        // Only the visible chat action may consume D directly. This shares its exact
        // target and success handling across the drawer, pinned details and list.
        const chat = shellRef.current?.querySelector<HTMLButtonElement>('button[data-session-shortcut]')
        if (chat?.dataset.sessionShortcut === selectedTask.id) {
          chat.click()
          return
        }
        if (hasPendingEdit(selectedTask.id)) return
        if (!canRequestDispatch(selectedTask, sessionDefaultPermission)) {
          showToast(locale === 'zh' ? '请先处理详情中提示的当前步骤' : 'Follow the current step in task details first.')
          return
        }
        setDispatchRequest(selectedTask)
      }
    }

    shell.addEventListener('keydown', onReviewKeyDown)
    return () => shell.removeEventListener('keydown', onReviewKeyDown)
  }, [
    dispatchConfirmBusy,
    dispatchConfirmTask,
    dispatchConfirmTaskId,
    handleApproveDraftToReady,
    handleConfirmShortcutDispatch,
    hasPendingEdit,
    sessionDefaultPermission,
    handleReturnToDraft,
    handleSnoozeTask,
    handleTogglePin,
    handleUndo,
    isDetailVisible,
    locale,
    selectedTask,
    showFilterPopover,
    showHelpPopover,
    showNewModal,
    showThemeStudio,
    showToast,
  ])

  const handleToggleTodoSubPhase = async (task: TaskRecord) => {
    try {
      // Draft → Ready is the human approval gate; Ready/Backlog keep toggling.
      const nextSub =
        task.subPhase === 'backlog' ? 'ready' : task.subPhase === 'draft' ? 'ready' : 'backlog'
      if (hasPendingEdit(task.id)) return
      const result = await boardApi.transitionTask(task.id, 'todo', { subPhase: nextSub }, task)
      pushUndo({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        labelZh: '切换状态',
        labelEn: 'Switch sub-phase',
        ...undoPhase(task, result.task),
      })
      showToast(nextSub === 'ready' ? 'Ready' : 'Backlog', { canUndo: true })
      await fetchSnapshot()
    } catch (err) {
      await handlePlanError(err)
    }
  }

  const handleMovePhase = async (taskId: string, targetPhase: TaskPhase, visibleOrder?: string[]) => {
    if (targetPhase === 'on_hold' || hasPendingEdit(taskId)) return
    try {
      await boardApi.transitionTask(
        taskId,
        targetPhase,
        targetPhase === 'active' ? { subPhase: 'working' } : {},
        allTasks.find(t => t.id === taskId),
      )
      if (visibleOrder) await boardApi.reorderTasks(targetPhase, visibleOrder, { view: 'kanban' })
      if (demoMode) {
        showToast(locale === 'zh' ? '演示沙箱：已模拟更新状态（仅内存）' : 'Demo Sandbox: simulated move (in-memory only)')
      }
      await fetchSnapshot()
    } catch (err) {
      await handlePlanError(err)
    }
  }

  const handleKanbanDispatch = async (taskId: string) => {
    if (hasPendingEdit(taskId)) return
    try {
      const task = allTasks.find(t => t.id === taskId)
      if (!task) return
      const res = await boardApi.dispatch(taskId, { mode: 'auto', planReceipt: task.planReceipt })
      showToast(
        demoMode
          ? locale === 'zh'
            ? '演示沙箱：已模拟转入运行中'
            : 'Demo Sandbox: simulated active run'
          : locale === 'zh'
            ? '已启动 AI 会话'
            : 'AI session started',
      )
      if (autoOpenSession && res.conversationId) {
        void boardApi.jumpToConversation(res.conversationId, { taskId }).catch(() => {})
      }
      await fetchSnapshot()
    } catch (err) {
      await handlePlanError(err)
    }
  }

  const handleKanbanConfirmAndDispatch = async (taskId: string) => {
    if (hasPendingEdit(taskId)) return
    try {
      const task = allTasks.find((t) => t.id === taskId)
      if (!task) return
      const approved = (await boardApi.confirmPermission(task)).task
      const res = await boardApi.dispatch(taskId, { mode: 'auto', planReceipt: approved.planReceipt })
      showToast(
        demoMode
          ? locale === 'zh'
            ? '演示沙箱：已模拟确认权限并运行'
            : 'Demo Sandbox: permission confirmed & simulated run'
          : locale === 'zh'
            ? '已确认权限并启动 AI 会话'
            : 'Permission confirmed & AI started',
      )
      if (autoOpenSession && res.conversationId) {
        void boardApi.jumpToConversation(res.conversationId, { taskId }).catch(() => {})
      }
      await fetchSnapshot()
    } catch (err) {
      await handlePlanError(err)
    }
  }

  const handleReorderPhase = async (view: 'focus' | 'kanban', phase: TaskPhase, ids: string[], reset = false) => {
    try {
      await boardApi.reorderTasks(phase, ids, { view, reset })
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
    await fetchSnapshot()
  }

  const handleRegisterWorkspace = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newWsPath.trim()) return
    try {
      const { workspace } = await boardApi.registerWorkspace({
        name: newWsName.trim() || undefined,
        rootPath: newWsPath.trim(),
        pinned: true,
      })
      setShowAddWorkspace(false)
      setNewWsPath('')
      setNewWsName('')
      setWorkspaceFilter(workspace.id)
      showToast(`Added workspace ${workspace.name}`)
      await fetchSnapshot()
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleToggleWorkspacePin = async (ws: WorkspaceRecord) => {
    try {
      await boardApi.updateWorkspace({ workspaceId: ws.id, pinned: !ws.pinned })
      await fetchSnapshot()
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleRenameWorkspace = async (wsId: string) => {
    const nextName = renameWsDraft.trim()
    if (!nextName) return
    try {
      await boardApi.updateWorkspace({ workspaceId: wsId, name: nextName })
      setRenamingWsId(null)
      setRenameWsDraft('')
      await fetchSnapshot()
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleDeleteWorkspace = async (ws: WorkspaceRecord) => {
    try {
      await boardApi.deleteWorkspace(ws.id)
      const parsed = parseWorkspaceFilter(workspaceFilter, workspaces)
      if (
        (parsed.kind === 'workspace' && parsed.id === ws.id) ||
        (parsed.kind === 'path' &&
          collectWorkspaceFolders(ws).some((fp) => pathComparisonKey(fp) === pathComparisonKey(parsed.path)))
      ) {
        setWorkspaceFilter('')
      }
      await fetchSnapshot()
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const resolveNewTaskDefaultsFromFilter = (): { workspaceId?: string; workspacePath?: string } => {
    if (onlyThisWorkspace && activeWorkspacePaths.length > 0) {
      const matched = matchWorkspaceForPath(activeWorkspacePaths[0], workspaces)
      return {
        workspaceId: matched?.id ?? snapshot?.activeProjectId,
        workspacePath: activeWorkspacePaths[0],
      }
    }
    if (workspaceFilter) {
      const parsed = parseWorkspaceFilter(workspaceFilter, workspaces)
      if (parsed.kind === 'unbound') {
        return {}
      }
      if (parsed.kind === 'path') {
        const matched = matchWorkspaceForPath(parsed.path, workspaces)
        return {
          workspaceId: matched?.id,
          workspacePath: parsed.path,
        }
      }
      if (parsed.kind === 'workspace') {
        const ws = workspaces.find((w) => w.id === parsed.id || w.antigravityProjectId === parsed.id)
        const folders = ws ? collectWorkspaceFolders(ws) : []
        return {
          workspaceId: ws?.id ?? parsed.id,
          workspacePath: folders[0] ?? ws?.rootPath,
        }
      }
    }
    if (activeWorkspacePaths.length > 0) {
      const matched = matchWorkspaceForPath(activeWorkspacePaths[0], workspaces)
      return {
        workspaceId: matched?.id ?? snapshot?.activeProjectId,
        workspacePath: activeWorkspacePaths[0],
      }
    }
    const fallbackWs = workspaces.find((w) => w.id === snapshot?.activeProjectId)
    return {
      workspaceId: fallbackWs?.id ?? snapshot?.activeProjectId,
      workspacePath: fallbackWs?.folderPaths[0] ?? fallbackWs?.rootPath,
    }
  }

  const handleOpenFullScreen = () => {
    if (typeof window === 'undefined') return
    const base = standaloneUrl || window.location.origin
    const url = standaloneUrl
      ? `${base.replace(/\/$/, '')}/?surface=standalone`
      : (() => {
          try {
            const parsed = new URL(window.location.href)
            parsed.searchParams.set('surface', 'standalone')
            return parsed.toString()
          } catch {
            return window.location.href
          }
        })()
    let win: Window | null = null
    try {
      win = window.open(url, '_blank', 'noopener,noreferrer')
    } catch {
      win = null
    }
    if (!win) {
      void navigator.clipboard?.writeText(url).catch(() => {})
      showToast(`Open in browser: ${url}`)
    }
  }

  const handleDeriveFollowUp = useCallback(
    (sourceTask: TaskRecord) => {
      const receipt = resolveReviewReceipt(sourceTask)
      const conclusion =
        receipt?.fullSummary?.trim() ||
        sourceTask.freeze?.progress?.trim() ||
        sourceTask.nextAction?.trim() ||
        sourceTask.description?.trim() ||
        ''
      const clippedConclusion = conclusion.length > 120 ? `${conclusion.slice(0, 117)}…` : conclusion
      const originSummary = clippedConclusion
        ? locale === 'zh'
          ? `承接「${sourceTask.title}」：${clippedConclusion}`
          : `Follow-up to "${sourceTask.title}": ${clippedConclusion}`
        : locale === 'zh'
          ? `派生自前序任务「${sourceTask.title}」`
          : `Derived from "${sourceTask.title}"`
      const carriedRefs = sourceTask.refs
        .slice(0, 6)
        .map((r) => ({ kind: r.kind, target: r.target, ...(r.label ? { label: r.label } : {}) }))
      setNewTaskDefaults({
        workspaceId: sourceTask.workspaceId,
        workspacePath: sourceTask.workspacePath,
        trackName: sourceTask.trackName,
        discoveredFromTaskId: sourceTask.id,
        discoveredFromTitle: sourceTask.title,
        originSummary,
        description: clippedConclusion
          ? locale === 'zh'
            ? `承接前序结论：${clippedConclusion}`
            : `Based on predecessor conclusion: ${clippedConclusion}`
          : undefined,
        refs: carriedRefs,
      })
      setShowNewModal(true)
    },
    [locale],
  )

  const showThemeLabel = containerWidth >= 1170
  const activeThemeLabel = getPresetBadgeLabel(themeSelection, hostPalette, locale)

  return (
    <div
      ref={shellRef}
      tabIndex={-1}
      className={`board-shell is-${layoutTier}`}
      data-layout={layoutTier}
      data-ag-no-i18n="true"
    >
      <CardOrganizer
        boardRef={shellRef} detail={isDetailVisible ? selectedTask : null}
        tasks={filteredTasks} locale={locale} list={viewMode === 'list'} now={now}
        scope={JSON.stringify([viewMode, demoMode, showArchived, search, onlyThisWorkspace, workspaceFilter, onlyScheduled, selectedTag])}
        onUndo={pushUndo} onToast={showToast} hasPendingEdit={hasPendingEdit}
        onChanged={async (ids) => {
          if (selectedTaskId && ids.includes(selectedTaskId)) closeTaskDetail()
          await fetchSnapshot()
        }}
      >
      {/* Single-Row Quiet Workbench Toolbar */}
      <header id="board-topbar" className="board-header">
        <div className="header-left">
          <span className="brand-title">{tr(locale, 'todosTitle')}</span>
          <div className="view-tabs" role="tablist" aria-label="View mode">
            <button
              type="button"
              className={`view-tab-btn${viewMode === 'focus' ? ' is-active' : ''}`}
              onClick={() => setViewMode('focus')}
            >
              <Target size={13} />
              <span>{tr(locale, 'focus')}</span>
            </button>
            <button
              type="button"
              className={`view-tab-btn${viewMode === 'kanban' ? ' is-active' : ''}`}
              onClick={() => setViewMode('kanban')}
            >
              <Columns3 size={13} />
              <span>{tr(locale, 'kanban')}</span>
            </button>
            <button
              type="button"
              className={`view-tab-btn${viewMode === 'list' && !showArchived ? ' is-active' : ''}`}
              onClick={() => setViewMode('list')}
            >
              <List size={13} />
              <span>{tr(locale, 'list')}</span>
            </button>
          </div>
        </div>

        <div className="header-right">
          {viewMode !== 'list' && !isDetailVisible && <OrganizeButton />}
          <button type="button" className={`icon-btn archive-box-trigger${showArchived ? ' is-active' : ''}`}
            aria-label={tr(locale, 'archiveBox')} title={tr(locale, 'archiveBox') + ' (B)'} aria-keyshortcuts="B"
            aria-pressed={showArchived} onClick={toggleArchiveBox}>
            <Archive size={14} /><span>{locale === 'zh' ? '归档箱' : 'Archive'}</span>
          </button>
          {layoutTier !== 'narrow' && (
            <button
              type="button"
              className={`ws-scope-pill${onlyThisWorkspace || workspaceFilter ? ' is-filtered' : ''}`}
              onClick={() => setShowFilterPopover((v) => !v)}
              title={workspaceScopeLabel}
              data-testid="workspace-scope-pill"
            >
              <FolderGit2 size={12} />
              <span>{workspaceScopeLabel}</span>
            </button>
          )}
          {layoutTier !== 'narrow' ? (
            <div className="header-search-wrap">
              <Search size={13} className="header-search-icon" />
              <input
                className="header-search-input"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tr(locale, 'searchPlaceholder')}
                aria-label={tr(locale, 'searchPlaceholder')}
              />
              {search && (
                <button
                  type="button"
                  className="header-search-clear"
                  onClick={() => setSearch('')}
                  aria-label={tr(locale, 'clear')}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          ) : (
            <button
              type="button"
              className={`icon-btn${showNarrowSearch || search ? ' is-active' : ''}`}
              onClick={() => setShowNarrowSearch((v) => !v)}
              aria-label={tr(locale, 'searchPlaceholder')}
              title={tr(locale, 'searchPlaceholder')}
            >
              <Search size={14} />
            </button>
          )}

          {/* Native Plugin UI-Layer Theme Studio Control */}
          <div className="theme-studio-control" data-role="plugin-ui-theme-control">
            <button
              ref={themeTriggerRef}
              type="button"
              id="board-theme-btn"
              data-role="board-theme-btn"
              data-testid="board-theme-btn"
              className={`theme-studio-trigger${showThemeStudio ? ' is-open' : ''}`}
              title={
                locale === 'zh'
                  ? '切换主题、跟随 Antigravity 或自定义颜色'
                  : 'Choose a theme pair, follow Antigravity or customize colors'
              }
              aria-label={locale === 'zh' ? '主题配色工作台' : 'Theme Studio'}
              onClick={() => setShowThemeStudio((v) => !v)}
            >
              <span className="swatch-pair" aria-hidden="true">
                <span className="swatch-dot" style={{ background: computedTheme.seedBg }} />
                <span className="swatch-dot" style={{ background: computedTheme.seedFg }} />
                <span className="swatch-dot" style={{ background: computedTheme.seedAccent }} />
              </span>
              {showThemeLabel && <span className="theme-studio-label">{activeThemeLabel}</span>}
              <ChevronDown size={11} style={{ color: 'var(--fg-muted, var(--agy-muted-fg))' }} />
            </button>
            <button
              type="button"
              id="board-polarity-flip"
              data-role="board-polarity-flip"
              data-testid="board-polarity-flip"
              className="theme-polarity-btn"
              title={locale === 'zh' ? '一键成对翻转浅色 / 深色主题' : 'Flip Light / Dark theme pair'}
              aria-label={locale === 'zh' ? '切换浅色与深色' : 'Flip Light / Dark polarity'}
              onClick={handleFlipThemePolarity}
            >
              {computedTheme.polarity === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
            </button>
          </div>

          {layoutTier === 'wide' && (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              data-testid="open-standalone-btn"
              onClick={handleOpenFullScreen}
              title={locale === 'zh' ? '常驻独立小窗打开' : 'Open standalone window'}
            >
              <ExternalLink size={12} />
              <span>{locale === 'zh' ? '常驻小窗' : 'Standalone'}</span>
            </button>
          )}

          <button
            type="button"
            className={`icon-btn${showFilterPopover || hasNonSearchFilter ? ' is-active' : ''}`}
            onClick={() => setShowFilterPopover((v) => !v)}
            aria-label={tr(locale, 'filterAndSettings')}
            title={tr(locale, 'filterAndSettings')}
          >
            <SlidersHorizontal size={14} />
            {hasNonSearchFilter && <span className="filter-active-dot" />}
          </button>

          <button
            type="button"
            className={`icon-btn${showHelpPopover ? ' is-active' : ''}`}
            data-testid="shortcut-help-btn"
            onClick={() => setShowHelpPopover((v) => !v)}
            aria-label={tr(locale, 'shortcutHelpTitle')}
            title={`${tr(locale, 'shortcutHelpTitle')} (?)`}
          >
            <HelpCircle size={14} />
          </button>

          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setNewTaskDefaults(resolveNewTaskDefaultsFromFilter())
              setShowNewModal(true)
            }}
          >
            <Plus size={13} />
            <span className="new-task-btn-label">
              {layoutTier === 'narrow' ? tr(locale, 'quickTask').replace(/^\+\s*/, '') : tr(locale, 'newTask')}
            </span>
          </button>
        </div>
      </header>

      {/* Expandable Search Bar on Narrow Aux Pane */}
      {layoutTier === 'narrow' && showNarrowSearch && (
        <div className="header-narrow-search">
          <Search size={13} style={{ color: 'var(--agy-muted-fg)', flexShrink: 0 }} />
          <input
            className="search-input"
            style={{ flex: 1 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tr(locale, 'searchPlaceholder')}
            aria-label={tr(locale, 'searchPlaceholder')}
            autoFocus
          />
          {search && (
            <button type="button" className="btn btn-xs btn-ghost" onClick={() => setSearch('')}>
              <X size={12} />
            </button>
          )}
        </div>
      )}

      {/* Filter & Settings Popover */}
      {showFilterPopover && (
        <>
          <div className="popover-backdrop" onClick={() => setShowFilterPopover(false)} />
          <div className="filter-popover" role="dialog" aria-label={tr(locale, 'filterAndSettings')} data-testid="filter-popover">
            <div className="popover-head">
              <span>{tr(locale, 'filterAndSettings')}</span>
              <button type="button" className="btn btn-xs btn-ghost" onClick={() => setShowFilterPopover(false)} aria-label={tr(locale, 'close')}>
                <X size={13} />
              </button>
            </div>

            <div className="popover-section">
              <span className="popover-label">{tr(locale, 'workspace')}</span>
              <PopoverMenu
                ariaLabel={tr(locale, 'workspace')}
                value={resolvedSelectFilterValue}
                options={(() => {
                  const opts: PopoverMenuOption[] = [{ value: '', label: tr(locale, 'allWorkspaces') }]
                  if (workspaceFilter === '__unbound__') {
                    opts.push({ value: '__unbound__', label: tr(locale, 'unboundBadge') })
                  }
                  for (const ws of sortedWorkspaces) {
                    const folders = collectWorkspaceFolders(ws)
                    const hasMulti =
                      folders.length > 1 ||
                      (folders.length === 1 && pathComparisonKey(folders[0]) !== pathComparisonKey(ws.rootPath))
                    opts.push({
                      value: ws.id,
                      label: `${ws.pinned ? '★ ' : ''}${ws.name}`,
                      hint: ws.rootPath || undefined,
                    })
                    if (hasMulti) {
                      for (const fp of folders) {
                        opts.push({
                          value: `path:${fp}`,
                          label: `↳ ${ws.name} / ${pathBasename(fp)}`,
                          hint: fp,
                        })
                      }
                    }
                  }
                  return opts
                })()}
                onChange={(val) => {
                  setWorkspaceFilter(val)
                  setOnlyThisWorkspace(false)
                }}
              />

              <div className="row-wrap">
                {activeWorkspacePaths.length > 0 && (
                  <button
                    type="button"
                    className={`btn btn-xs btn-pill${onlyThisWorkspace ? ' is-active' : ''}`}
                    onClick={() => {
                      setOnlyThisWorkspace((v) => !v)
                      setWorkspaceFilter('')
                    }}
                    title={activeWorkspacePaths.join(', ')}
                  >
                    {tr(locale, 'thisWorkspace')}
                  </button>
                )}
                <button
                  type="button"
                  className={`btn btn-xs${showAddWorkspace ? ' is-active' : ''}`}
                  onClick={() => setShowAddWorkspace((v) => !v)}
                >
                  <FolderPlus size={12} />
                  <span>{tr(locale, 'manageWorkspaces')}</span>
                </button>
              </div>
            </div>

            {showAddWorkspace && (
              <div className="popover-section" style={{ paddingTop: 8 }}>
                <form className="row-wrap" onSubmit={(e) => void handleRegisterWorkspace(e)}>
                  <input
                    className="input-field"
                    style={{ flex: '1 1 160px', fontSize: 11.5 }}
                    value={newWsPath}
                    onChange={(e) => setNewWsPath(e.target.value)}
                    placeholder="/path/to/my-repo"
                  />
                  <input
                    className="input-field"
                    style={{ width: 95, fontSize: 11.5 }}
                    value={newWsName}
                    onChange={(e) => setNewWsName(e.target.value)}
                    placeholder="Label"
                  />
                  <button type="submit" className="btn btn-xs btn-primary">
                    {tr(locale, 'save')}
                  </button>
                </form>

                {sortedWorkspaces.length > 0 && (
                  <div className="ws-manager-list" style={{ maxHeight: 160, overflowY: 'auto' }}>
                    {sortedWorkspaces.map((ws) => {
                      const folders = collectWorkspaceFolders(ws)
                      const isRenaming = renamingWsId === ws.id
                      return (
                        <div key={ws.id} className="ws-manager-item">
                          <div className="row-wrap" style={{ flex: 1, minWidth: 0 }}>
                            {isRenaming ? (
                              <>
                                <input
                                  className="input-field"
                                  style={{ width: 120, fontSize: 11.5 }}
                                  value={renameWsDraft}
                                  onChange={(e) => setRenameWsDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault()
                                      void handleRenameWorkspace(ws.id)
                                    }
                                    if (e.key === 'Escape') setRenamingWsId(null)
                                  }}
                                  autoFocus
                                />
                                <button
                                  type="button"
                                  className="btn btn-xs btn-primary"
                                  onClick={() => void handleRenameWorkspace(ws.id)}
                                >
                                  {tr(locale, 'save')}
                                </button>
                              </>
                            ) : (
                              <>
                                <strong style={{ fontSize: 11.5 }}>{ws.name}</strong>
                                {folders.map((fp) => (
                                  <button
                                    key={fp}
                                    type="button"
                                    className="ws-micro-tag"
                                    title={fp}
                                    onClick={() => {
                                      setOnlyThisWorkspace(false)
                                      setWorkspaceFilter(`path:${fp}`)
                                    }}
                                  >
                                    {pathBasename(fp) || fp}
                                  </button>
                                ))}
                              </>
                            )}
                          </div>
                          <div className="row-wrap">
                            <button
                              type="button"
                              className={`btn btn-xs${ws.pinned ? ' is-active' : ''}`}
                              onClick={() => void handleToggleWorkspacePin(ws)}
                              title={ws.pinned ? tr(locale, 'unpin') : tr(locale, 'pin')}
                            >
                              {ws.pinned ? <PinOff size={10} /> : <Pin size={10} />}
                            </button>
                            <button
                              type="button"
                              className="btn btn-xs"
                              onClick={() => {
                                setRenamingWsId(ws.id)
                                setRenameWsDraft(ws.name)
                              }}
                              title={tr(locale, 'rename')}
                            >
                              <Pencil size={10} />
                            </button>
                            {ws.source === 'custom' && (
                              <button
                                type="button"
                                className="btn btn-xs btn-danger"
                                onClick={() => void handleDeleteWorkspace(ws)}
                                title={tr(locale, 'delete')}
                              >
                                <Trash2 size={10} />
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {knownTags.length > 0 && (
              <div className="popover-section" data-testid="filter-tags-section">
                <span className="popover-label">{tr(locale, 'allTags')}</span>
                <div className="row-wrap">
                  <button
                    type="button"
                    className={`btn btn-xs btn-pill${selectedTag === '' ? ' is-active' : ''}`}
                    onClick={() => setSelectedTag('')}
                  >
                    {tr(locale, 'allTags')}
                  </button>
                  {visibleTagEntries.map(({ name: tag, count }) => (
                    <button
                      key={tag}
                      type="button"
                      className={`btn btn-xs btn-pill${selectedTag === tag ? ' is-active' : ''}`}
                      onClick={() => setSelectedTag((cur) => (cur === tag ? '' : tag))}
                    >
                      #{tag}
                      <span className="tag-pill-count" aria-hidden="true">
                        {count}
                      </span>
                    </button>
                  ))}
                  {(hiddenTagCount > 0 || (showAllTags && knownTags.length > TAG_COLLAPSE_LIMIT)) && (
                    <button
                      type="button"
                      className="btn btn-xs btn-pill btn-ghost"
                      data-testid="filter-tags-expand-toggle"
                      onClick={() => setShowAllTags((v) => !v)}
                    >
                      {showAllTags
                        ? locale === 'zh'
                          ? '收起'
                          : 'Less'
                        : locale === 'zh'
                          ? `+${hiddenTagCount} 更多`
                          : `+${hiddenTagCount} more`}
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="popover-section">
              <span className="popover-label">{tr(locale, 'viewLabel')}</span>
              <div className="popover-grid-2">
                <button
                  type="button"
                  className={`btn btn-xs${listGroupBy === 'workspace' ? ' is-active' : ''}`}
                  onClick={() => setListGroupBy('workspace')}
                >
                  {tr(locale, 'groupByWorkspace')}
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${listGroupBy === 'track' ? ' is-active' : ''}`}
                  onClick={() => setListGroupBy('track')}
                >
                  {tr(locale, 'groupByTrack')}
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${listGroupBy === 'status' ? ' is-active' : ''}`}
                  onClick={() => setListGroupBy('status')}
                >
                  {tr(locale, 'groupByStatus')}
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${listGroupBy === 'schedule' ? ' is-active' : ''}`}
                  onClick={() => setListGroupBy('schedule')}
                >
                  {tr(locale, 'groupBySchedule')}
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${listGroupBy === 'tag' ? ' is-active' : ''}`}
                  onClick={() => setListGroupBy('tag')}
                >
                  {tr(locale, 'groupByTag')}
                </button>
              </div>
            </div>

            <div className="popover-section">
              <span className="popover-label">{tr(locale, 'themeLabel')}</span>
              <div className="popover-grid-3" role="group" aria-label={tr(locale, 'themeLabel')}>
                <button
                  type="button"
                  className={`btn btn-xs${themeSelection === 'agy' ? ' is-active' : ''}`}
                  onClick={() => selectTheme('system')}
                >
                  <Monitor size={11} />
                  <span>{tr(locale, 'followHostTheme')}</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${themeSelection !== 'agy' && computedTheme.polarity === 'light' ? ' is-active' : ''}`}
                  onClick={() => selectTheme('light')}
                >
                  <Sun size={11} />
                  <span>{tr(locale, 'lightTheme')}</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${themeSelection !== 'agy' && computedTheme.polarity === 'dark' ? ' is-active' : ''}`}
                  onClick={() => selectTheme('dark')}
                >
                  <Moon size={11} />
                  <span>{tr(locale, 'darkTheme')}</span>
                </button>
              </div>
            </div>

            <div className="popover-section" style={{ paddingTop: 8 }}>
              <div className="popover-grid-2">
                <button
                  type="button"
                  className={`btn btn-xs${onlyScheduled ? ' is-active' : ''}`}
                  onClick={() => setOnlyScheduled((v) => !v)}
                  data-testid="filter-only-scheduled"
                >
                  <Clock size={11} />
                  <span>
                    {tr(locale, 'onlyScheduled')} ({scheduledTaskCount})
                  </span>
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${showArchived ? ' is-active' : ''}`}
                  onClick={toggleArchiveBox}
                >
                  <Archive size={11} />
                  <span>{tr(locale, 'archived')}</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${autoOpenSession ? ' is-active' : ''}`}
                  onClick={toggleAutoOpenSession}
                >
                  <Zap size={11} />
                  <span>{tr(locale, 'autoOpenSession')}</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${followConversation ? ' is-active' : ''}`}
                  data-testid="toggle-follow-conversation"
                  onClick={toggleFollowConversation}
                >
                  <Link2 size={11} />
                  <span>{tr(locale, 'followConversation')}</span>
                </button>
                <button type="button" className="btn btn-xs" onClick={toggleLocale}>
                  <Languages size={11} />
                  <span>{locale === 'en' ? '中文' : 'English'}</span>
                </button>
                <button type="button" className="btn btn-xs" onClick={() => void fetchSnapshot()}>
                  <RefreshCw size={11} />
                  <span>{tr(locale, 'refresh')}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  style={{ gridColumn: '1 / -1' }}
                  onClick={handleOpenFullScreen}
                >
                  <Maximize2 size={11} />
                  <span>{tr(locale, 'openFullScreen')}</span>
                </button>
              </div>
            </div>

            <NotificationSettings
              state={snapshot?.notifications}
              tasks={allTasks}
              locale={locale}
              demo={demoMode}
              detailDirty={detailDirty}
              onFocus={(id) => { setShowFilterPopover(false); openTaskDetail(id) }}
              onSave={async (patch) => {
                const controller = demoControllerRef.current
                const result = await boardApi.updateNotifications(patch)
                if (controller !== demoControllerRef.current) return
                setSnapshot((prev) => prev && prev.revision <= result.revision
                  ? { ...prev, notifications: result.notifications } : prev)
                showToast(locale === 'zh' ? '已保存通知设置' : 'Notification settings saved')
              }}
            />

            <div className="popover-section" style={{ paddingTop: 8 }}>
              <span className="popover-label">
                {locale === 'zh' ? '会话侧栏治理 (agy 2.35+)' : 'Sidebar Governance (agy 2.35+)'}
              </span>
              <div className="popover-grid-2">
                <button
                  type="button"
                  className={`btn btn-xs${governance.autoRename ? ' is-active' : ''}`}
                  aria-pressed={governance.autoRename}
                  data-testid="gov-toggle-rename"
                  onClick={() => void handleToggleGovernance('autoRename')}
                >
                  <Pencil size={11} />
                  <span>{locale === 'zh' ? `自动改名 ${governance.titlePrefix}` : `Rename ${governance.titlePrefix}`}</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${governance.autoTag ? ' is-active' : ''}`}
                  aria-pressed={governance.autoTag}
                  data-testid="gov-toggle-tag"
                  onClick={() => void handleToggleGovernance('autoTag')}
                >
                  <Tag size={11} />
                  <span>{locale === 'zh' ? '打标 agy-board' : 'Tag agy-board'}</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${governance.autoGroup ? ' is-active' : ''}`}
                  aria-pressed={governance.autoGroup}
                  data-testid="gov-toggle-group"
                  onClick={() => void handleToggleGovernance('autoGroup')}
                >
                  <Layers size={11} />
                  <span>{locale === 'zh' ? '归组折叠' : 'Group sidebar'}</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${governance.autoArchiveOnFinish ? ' is-active' : ''}`}
                  aria-pressed={governance.autoArchiveOnFinish}
                  data-testid="gov-toggle-archive"
                  onClick={() => void handleToggleGovernance('autoArchiveOnFinish')}
                >
                  <Archive size={11} />
                  <span>{locale === 'zh' ? '完结同步归档' : 'Auto-archive done'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  style={{ gridColumn: '1 / -1' }}
                  disabled={cleaningConversations}
                  data-testid="gov-cleanup-finished"
                  onClick={() => void handleCleanupFinishedConversations()}
                >
                  <Sparkles size={11} />
                  <span>
                    {cleaningConversations
                      ? locale === 'zh'
                        ? '正在清理已完结会话...'
                        : 'Archiving finished chats...'
                      : locale === 'zh'
                        ? `一键清理已完结会话 (${finishedConversationCount})`
                        : `Archive Finished Chats (${finishedConversationCount})`}
                  </span>
                </button>
              </div>
            </div>

            <div className="popover-section" style={{ paddingTop: 8 }}>
              <button
                type="button"
                className={`demo-sandbox-toggle-btn${demoMode ? ' is-active' : ''}`}
                aria-pressed={demoMode}
                data-testid="demo-sandbox-toggle"
                onClick={() => (demoMode ? exitDemoSandbox() : enterDemoSandbox())}
              >
                <span className="demo-sandbox-toggle-main">
                  <FlaskConical size={14} style={{ flexShrink: 0 }} />
                  <span className="demo-sandbox-toggle-text">
                    <span className="demo-sandbox-toggle-title">{tr(locale, 'demoSandbox')}</span>
                    <span className="demo-sandbox-toggle-sub">{tr(locale, 'demoSandboxHint')}</span>
                  </span>
                </span>
                <span className="demo-sandbox-state-pill">
                  {demoMode ? tr(locale, 'demoSandboxOn') : tr(locale, 'demoSandboxOff')}
                </span>
              </button>
            </div>
          </div>
        </>
      )}

      {demoMode && (
        <div className="demo-sandbox-banner" role="status" data-testid="demo-sandbox-banner">
          <span className="demo-sandbox-banner-label">
            <FlaskConical size={13} style={{ flexShrink: 0 }} />
            <span>{tr(locale, 'demoSandboxBanner')}</span>
          </span>
          <div className="demo-sandbox-banner-actions">
            <button
              type="button"
              className="btn btn-xs"
              data-testid="demo-sandbox-reset"
              onClick={resetDemoSandbox}
            >
              <RotateCcw size={11} />
              <span>{tr(locale, 'demoSandboxReset')}</span>
            </button>
            <button
              type="button"
              className="btn btn-xs btn-primary"
              data-testid="demo-sandbox-exit"
              onClick={exitDemoSandbox}
            >
              <LogOut size={11} />
              <span>{tr(locale, 'demoSandboxExit')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Active Filter Chips Bar (only shown when filtered) */}
      {hasNonSearchFilter && (
        <div className="active-filter-bar">
          {onlyThisWorkspace && (
            <button
              type="button"
              className="btn btn-xs btn-pill is-active"
              onClick={() => setOnlyThisWorkspace(false)}
            >
              <span>{tr(locale, 'thisWorkspace')}</span>
              <X size={10} />
            </button>
          )}
          {workspaceFilter && (
            <button
              type="button"
              className="btn btn-xs btn-pill is-active"
              onClick={() => setWorkspaceFilter('')}
            >
              <span>{activeWorkspaceLabel || normalizeFsPath(workspaceFilter.replace(/^path:/, ''))}</span>
              <X size={10} />
            </button>
          )}
          {selectedTag && (
            <button
              type="button"
              className="btn btn-xs btn-pill is-active"
              onClick={() => setSelectedTag('')}
            >
              <span>#{selectedTag}</span>
              <X size={10} />
            </button>
          )}
          {onlyScheduled && (
            <button
              type="button"
              className="btn btn-xs btn-pill is-active"
              onClick={() => setOnlyScheduled(false)}
            >
              <Clock size={10} aria-hidden="true" />
              <span>{tr(locale, 'onlyScheduled')}</span>
              <X size={10} />
            </button>
          )}
          {showArchived && (
            <button
              type="button"
              className="btn btn-xs btn-pill is-active"
              onClick={toggleArchiveBox}
            >
              <span>{tr(locale, 'archiveBox')} · {filteredTasks.length}</span>
              <X size={10} />
            </button>
          )}
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={() => {
              setWorkspaceFilter('')
              setOnlyThisWorkspace(false)
              setSelectedTag('')
              setShowArchived(false)
              setOnlyScheduled(false)
            }}
          >
            {tr(locale, 'clearFilter')}
          </button>
        </div>
      )}

      {primaryConversationTask && !demoMode && (selectedTaskId !== primaryConversationTask.id || (viewMode === 'focus' && containerWidth < 820 && !(userDrilledIn || detailDirty))) && (
        <div className="current-session-bar" data-testid="current-session-bar">
          <div className="current-session-bar-main">
            <span className="current-session-pill">
              <Link2 size={10} />
              <span>{tr(locale, 'currentSessionBarLabel')}</span>
            </span>
            <StatusGlyph
              phase={primaryConversationTask.phase}
              subPhase={primaryConversationTask.subPhase}
              size={13}
            />
            <span className="current-session-bar-title" title={primaryConversationTask.title}>
              {primaryConversationTask.title}
            </span>
          </div>
          <div className="current-session-bar-actions">
            {conversationMatches.length > 1 && (
              <span className="badge tabular-nums">+{conversationMatches.length - 1}</span>
            )}
            <button
              type="button"
              className="btn btn-xs btn-primary"
              data-testid="open-current-session-task-btn"
              onClick={() => openTaskDetail(primaryConversationTask.id)}
            >
              {tr(locale, 'openCurrentTask')}
            </button>
          </div>
        </div>
      )}

      <ScheduleAlertBanner
        locale={locale}
        now={now}
        dueReminders={dueReminderTasks}
        missedSchedules={missedScheduleTasks}
        onOpenTask={openTaskDetail}
        onStartSession={(t) => void handleAlertStartSession(t)}
        onSnoozeReminder={(t) => void handleReminder(t, 'snooze')}
        onAckReminder={(t) => void handleReminder(t, 'ack')}
        onCatchUpRun={(id) => void handleCatchUpRun(id)}
        onCatchUpSkip={(id) => void handleCatchUpSkip(id)}
      />

      {loadError && (
        <div className="banner-strip banner-danger">
          <span>{loadError}</span>
        </div>
      )}

      <main
        className={`board-main${viewMode === 'list' ? ' is-list-mode' : ''}${
          viewMode === 'kanban' && selectedTask && containerWidth >= 1160 && kanbanDetailPinned
            ? ' is-split'
            : ''
        }${viewMode === 'focus' && selectedTask && containerWidth < 820 && (userDrilledIn || detailDirty) ? ' is-drill-mode' : ''}`}
      >
        {viewMode === 'focus' && !(selectedTask && containerWidth < 820 && (userDrilledIn || detailDirty)) && (
          <FocusView
            searching={!!search.trim()}
            tasks={filteredTasks}
            locale={locale}
            sessionDefaultPermission={sessionDefaultPermission}
            now={now}
            showWorkspaceTag
            currentConversationTaskIds={currentConversationTaskIds}
            onOpenTask={openTaskDetail}
            onFilterWorkspace={(key) => {
              const normalized = normalizeCardWorkspaceFilter(key)
              setOnlyThisWorkspace(false)
              setWorkspaceFilter((cur) => (normalizeCardWorkspaceFilter(cur) === normalized ? '' : normalized))
            }}
            onToggleManualComplete={(t) => void handleToggleManualComplete(t)}
            onToggleIgnore={(id, ignore) => void handleToggleIgnore(id, ignore)}
            onTogglePin={(id, pin) => void handleTogglePin(id, pin)}
            onSnoozeTask={(id, until) => void handleSnoozeTask(id, until)}
            onJump={(cid, opts) => void handleJump(cid, opts)}
            onJumpTask={(taskId, cid, opts) => void handleJump(cid, { ...opts, taskId })}
            onConfirmPermission={(id) => void handleConfirmPermission(id)}
            onApproveAndClose={(id) => void handleApproveAndClose(id)}
            onApproveDraft={(t) => void handleApproveDraftToReady(t)}
            onAcceptScheduleCycle={(id) => void handleAcceptScheduleCycle(id)}
            manualOrder={snapshot?.cardOrders?.focus}
            onReorderTodo={(ids, reset) => handleReorderPhase('focus', 'todo', ids, reset)}
          />
        )}

        {viewMode === 'focus' && selectedTask && containerWidth < 820 && (userDrilledIn || detailDirty) && (
          <div className="single-drill-pane">
            <TaskDetailView
              key={selectedTask.id}
              boardRevision={snapshot?.revision}
              task={selectedTask}
              allTasks={allTasks}
              locale={locale}
              workspaces={sortedWorkspaces}
              recentConversations={snapshot?.recentConversations ?? []}
              sessionDefaultPermission={sessionDefaultPermission}
              autoOpenSession={autoOpenSession}
              defaultTimeZone={snapshot?.timeZone}
              isCurrentConversation={currentConversationTaskIds.has(selectedTask.id)}
              variant="inline"
              showBackButton
              backLabel={locale === 'zh' ? '返回焦点' : 'Back to Focus'}
              onSelectTaskId={openTaskDetail}
              onDeriveFollowUp={handleDeriveFollowUp}
              onPushUndo={pushUndo}
              onDirtyChange={setDetailDirty}
              onClose={closeTaskDetail}
              onTaskUpdated={fetchSnapshot}
              onToast={showToast}
            />
          </div>
        )}

        {viewMode === 'kanban' && (
          <div
            className={
              selectedTask && containerWidth >= 1160 && kanbanDetailPinned ? 'board-split-main' : undefined
            }
          >
            <KanbanView
              tasks={filteredTasks}
              workspaces={sortedWorkspaces}
              activeWorkspacePaths={
                demoMode ? snapshot?.activeWorkspacePaths ?? [] : activeWorkspacePaths
              }
              selectedTaskId={selectedTaskId}
              locale={locale}
              layoutTier={layoutTier}
              sessionDefaultPermission={sessionDefaultPermission}
              maxConcurrentLaunches={snapshot?.maxConcurrentLaunches ?? 3}
              now={now}
              showWorkspaceTag
              currentConversationTaskIds={currentConversationTaskIds}
              onOpenTask={openTaskDetail}
              onFilterWorkspace={(key) => {
                const normalized = normalizeCardWorkspaceFilter(key)
                setOnlyThisWorkspace(false)
                setWorkspaceFilter((cur) => (normalizeCardWorkspaceFilter(cur) === normalized ? '' : normalized))
              }}
              onToggleManualComplete={(t) => void handleToggleManualComplete(t)}
              onJump={(cid, opts) => void handleJump(cid, opts)}
              onJumpTask={(taskId, cid, opts) => void handleJump(cid, { ...opts, taskId })}
              onConfirmPermission={(id) => void handleConfirmPermission(id)}
              onApproveAndClose={(id) => void handleApproveAndClose(id)}
              onApproveDraft={(t) => void handleApproveDraftToReady(t)}
              onAcceptScheduleCycle={(id) => void handleAcceptScheduleCycle(id)}
              onMovePhase={(id, phase, order) => void handleMovePhase(id, phase, order)}
              cardOrders={snapshot?.cardOrders}
              onReorderPhase={(phase, ids, reset) => void handleReorderPhase('kanban', phase, ids, reset)}
              onDispatchTask={handleKanbanDispatch}
              onConfirmAndDispatch={handleKanbanConfirmAndDispatch}
              onSwitchToList={(nextGroupBy) => {
                if (nextGroupBy) setListGroupBy(nextGroupBy)
                setViewMode('list')
              }}
            />
          </div>
        )}

        {viewMode === 'kanban' && selectedTask && containerWidth >= 1160 && kanbanDetailPinned && (
          <aside className="board-split-right">
            <TaskDetailView
              key={selectedTask.id}
              boardRevision={snapshot?.revision}
              task={selectedTask}
              allTasks={allTasks}
              locale={locale}
              workspaces={sortedWorkspaces}
              recentConversations={snapshot?.recentConversations ?? []}
              sessionDefaultPermission={sessionDefaultPermission}
              autoOpenSession={autoOpenSession}
              defaultTimeZone={snapshot?.timeZone}
              isCurrentConversation={currentConversationTaskIds.has(selectedTask.id)}
              variant="inline"
              showBackButton
              backLabel={locale === 'zh' ? '返回看板' : 'Back to Kanban'}
              showKanbanPin
              kanbanDetailPinned
              onToggleKanbanPin={() => setKanbanDetailPinned(false)}
              onSelectTaskId={openTaskDetail}
              onDeriveFollowUp={handleDeriveFollowUp}
              onPushUndo={pushUndo}
              onDirtyChange={setDetailDirty}
              onClose={closeTaskDetail}
              onTaskUpdated={fetchSnapshot}
              onToast={showToast}
            />
          </aside>
        )}

        {viewMode === 'list' && (
          <ListView
            tasks={filteredTasks}
            allTasks={allTasks}
            workspaces={sortedWorkspaces}
            recentConversations={snapshot?.recentConversations ?? []}
            activeWorkspacePaths={activeWorkspacePaths}
            hasActiveFilter={Boolean(search.trim() || selectedTag || workspaceFilter || onlyThisWorkspace || showArchived || onlyScheduled)}
            showArchived={showArchived}
            locale={locale}
            now={now}
            groupBy={listGroupBy}
            isNarrow={containerWidth < 740}
            selectedTask={selectedTask}
            currentConversationTaskIds={currentConversationTaskIds}
            sessionDefaultPermission={sessionDefaultPermission}
            autoOpenSession={autoOpenSession}
            defaultTimeZone={snapshot?.timeZone}
            onChangeGroupBy={setListGroupBy}
            detailDirty={detailDirty}
            onSelectTask={(id) => (id ? openTaskDetail(id) : closeTaskDetail())}
            onDeriveFollowUp={handleDeriveFollowUp}
            onDirtyChange={setDetailDirty}
            onCreateInWorkspace={(wsPath, wsId, conv?: DiscoveredConversation) => {
              setNewTaskDefaults({
                workspacePath: wsPath,
                workspaceId: wsId,
                title: conv?.title,
                conversationId: conv?.conversationId,
              })
              setShowNewModal(true)
            }}
            onToggleManualComplete={(t) => void handleToggleManualComplete(t)}
            onTogglePin={(id, pin) => void handleTogglePin(id, pin)}
            onToggleTodoSubPhase={(t) => void handleToggleTodoSubPhase(t)}
            onPushUndo={pushUndo}
            onTaskUpdated={fetchSnapshot}
            onToast={showToast}
          />
        )}
      </main>
      </CardOrganizer>

      {showNewModal && (
        <NewTaskModal
          locale={locale}
          workspaces={sortedWorkspaces}
          recentConversations={snapshot?.recentConversations ?? []}
          defaultWorkspaceId={newTaskDefaults.workspaceId}
          defaultWorkspacePath={newTaskDefaults.workspacePath}
          defaultTitle={newTaskDefaults.title}
          defaultDescription={newTaskDefaults.description}
          defaultTrackName={newTaskDefaults.trackName}
          defaultDiscoveredFromTaskId={newTaskDefaults.discoveredFromTaskId}
          defaultDiscoveredFromTitle={newTaskDefaults.discoveredFromTitle}
          defaultOriginSummary={newTaskDefaults.originSummary}
          defaultRefs={newTaskDefaults.refs}
          defaultConversationId={newTaskDefaults.conversationId}
          defaultPinToFocus={viewMode === 'focus'}
          onClose={() => setShowNewModal(false)}
          onResearchCreated={async (taskId) => {
            setShowNewModal(false)
            await fetchSnapshot()
            openTaskDetail(taskId)
            showToast(locale === 'zh' ? '已创建任务，先审校再执行' : 'Review the new drafts before starting.')
          }}
          onCreate={async (input, linkConversationId) => {
            const { task } = await boardApi.createTask(input)
            if (linkConversationId) {
              try {
                await boardApi.linkConversation(task.id, {
                  conversationId: linkConversationId,
                  role: task.subPhase === 'idea' ? 'origin' : 'primary',
                })
              } catch (err) {
                showToast(`Task created, link failed: ${err instanceof Error ? err.message : String(err)}`)
                await fetchSnapshot()
                return
              }
            }
            showToast(locale === 'zh' ? '已新建待办' : 'Todo created')
            await fetchSnapshot()
            if (task.subPhase === 'idea') openTaskDetail(task.id)
          }}
        />
      )}

      {selectedTask &&
        viewMode !== 'list' &&
        !(viewMode === 'focus' && containerWidth < 820 && (userDrilledIn || detailDirty)) &&
        !(viewMode === 'kanban' && containerWidth >= 1160 && kanbanDetailPinned) && (
          <TaskDetailDrawer
            key={selectedTask.id}
            boardRevision={snapshot?.revision}
            task={selectedTask}
            allTasks={allTasks}
            locale={locale}
            workspaces={sortedWorkspaces}
            recentConversations={snapshot?.recentConversations ?? []}
            sessionDefaultPermission={sessionDefaultPermission}
            autoOpenSession={autoOpenSession}
            defaultTimeZone={snapshot?.timeZone}
            isCurrentConversation={currentConversationTaskIds.has(selectedTask.id)}
            onSelectTaskId={openTaskDetail}
            onDeriveFollowUp={handleDeriveFollowUp}
            onPushUndo={pushUndo}
            onDirtyChange={setDetailDirty}
            backLabel={
              viewMode === 'kanban'
                ? locale === 'zh'
                  ? '返回看板'
                  : 'Back to Kanban'
                : locale === 'zh'
                  ? '返回焦点'
                  : 'Back to Focus'
            }
            showKanbanPin={viewMode === 'kanban' && containerWidth >= 1160}
            kanbanDetailPinned={kanbanDetailPinned}
            onToggleKanbanPin={() => setKanbanDetailPinned((v) => !v)}
            onClose={closeTaskDetail}
            onTaskUpdated={fetchSnapshot}
            onToast={showToast}
          />
        )}

      {dispatchConfirmTask && (
        <div className="modal-backdrop" onClick={() => !dispatchConfirmBusy && setDispatchRequest(null)}>
          <div
            className="modal-box"
            role="dialog"
            aria-modal="true"
            aria-label={tr(locale, 'dispatchConfirmTitle')}
            style={{ width: 'min(440px, 100%)' }}
            data-testid="dispatch-confirm-dialog"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="drawer-header">
              <strong style={{ fontSize: 13.5 }}>{tr(locale, 'dispatchConfirmTitle')}</strong>
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                disabled={dispatchConfirmBusy}
                onClick={() => setDispatchRequest(null)}
                aria-label={tr(locale, 'close')}
              >
                <X size={13} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontWeight: 600, fontSize: 13 }}>{dispatchConfirmTask.title}</div>
              <div className="card-meta-line" style={{ whiteSpace: 'normal' }}>
                {tr(locale, 'dispatchConfirmBody')}
              </div>
              {dispatchConfirmTask.workspacePath || dispatchConfirmTask.workspaceLabel ? (
                <div className="card-meta-line">
                  <FolderGit2 size={11} />{' '}
                  {dispatchConfirmTask.workspaceLabel || pathBasename(dispatchConfirmTask.workspacePath)}
                  {dispatchConfirmTask.useWorktree ? ' · Worktree' : ''}
                </div>
              ) : (
                <div className="badge badge-warn">{tr(locale, 'dispatchWorkspaceUnbound')}</div>
              )}
              {dispatchConfirmTask.phase === 'todo' && dispatchConfirmTask.subPhase === 'draft' && (
                <div className="detail-status-banner is-warn" data-testid="dispatch-confirm-draft-warn">
                  <span>{tr(locale, 'dispatchDraftWarn')}</span>
                </div>
              )}
              {requiresPermissionConfirmation(dispatchConfirmTask, sessionDefaultPermission) && (
                <div className="detail-status-banner is-warn">
                  <span>{tr(locale, 'permissionPendingBanner')}</span>
                </div>
              )}
              <div className="row-wrap" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={dispatchConfirmBusy}
                  onClick={() => setDispatchRequest(null)}
                >
                  {tr(locale, 'cancel')} (Esc)
                </button>
                {dispatchConfirmTask.phase === 'todo' && dispatchConfirmTask.subPhase === 'draft' ? (
                  <button
                    type="button"
                    className="btn btn-xs btn-ok"
                    disabled={dispatchConfirmBusy}
                    onClick={() => void handleApproveDraftToReady(dispatchConfirmTask)}
                  >
                    {tr(locale, 'dispatchApproveFirst')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    disabled={dispatchConfirmBusy}
                    data-testid="dispatch-confirm-submit"
                    onClick={() => void handleConfirmShortcutDispatch(dispatchConfirmTask)}
                  >
                    {requiresPermissionConfirmation(dispatchConfirmTask, sessionDefaultPermission)
                      ? tr(locale, 'dispatchConfirmAndPerm')
                      : tr(locale, 'dispatchConfirmStart')}{' '}
                    (Enter)
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {showHelpPopover && (
        <>
          <div className="popover-backdrop" onClick={() => setShowHelpPopover(false)} />
          <div
            className="shortcut-help-popover"
            role="dialog"
            aria-label={tr(locale, 'shortcutHelpTitle')}
            data-testid="shortcut-help-popover"
          >
            <div className="popover-head">
              <span>{tr(locale, 'shortcutHelpTitle')}</span>
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                onClick={() => setShowHelpPopover(false)}
                aria-label={tr(locale, 'close')}
              >
                <X size={13} />
              </button>
            </div>
            <p className="shortcut-hint">{tr(locale, 'shortcutScope')}</p>
            {([
              ['shortcutSelect', '↑ / ↓'],
              ['shortcutOpen', 'Enter'],
              ['organizeCards', 'X'],
              ['shortcutArchive', 'E'],
              ['shortcutLater', 'L'],
              ['archiveBox', 'B'],
              ['shortcutUndo', 'Z / Ctrl+Z / ⌘Z'],
              ['close', 'Esc'],
            ] as const).map(([label, key]) => (
              <div key={key} className="shortcut-help-row">
                <span>{tr(locale, label)}</span><kbd className="help-kbd">{key}</kbd>
              </div>
            ))}
            <div className="shortcut-group-title">{tr(locale, 'shortcutDetail')}</div>
            {([
              ['shortcutApproveReady', 'A'],
              ['shortcutToggleFocus', 'F'],
              ['shortcutSnooze', 'S'],
              ['shortcutDispatch', 'D'],
            ] as const).map(([label, key]) => (
              <div key={key} className="shortcut-help-row">
                <span>{tr(locale, label)}</span><kbd className="help-kbd">{key}</kbd>
              </div>
            ))}
          </div>
        </>
      )}

      <ThemeStudioPopover
        open={showThemeStudio}
        anchorEl={themeTriggerRef.current}
        locale={locale}
        selection={themeSelection}
        contrast={contrastMode}
        hostPalette={hostPalette}
        seedBg={computedTheme.seedBg}
        seedFg={computedTheme.seedFg}
        seedAccent={computedTheme.seedAccent}
        customSeeds={customSeeds}
        activePolarity={computedTheme.polarity}
        onSelectTheme={selectThemeSelection}
        onChangeContrast={handleChangeContrast}
        onUpdateCustomSeed={handleUpdateCustomSeed}
        onResetCustomSeeds={handleResetCustomSeeds}
        onClose={() => setShowThemeStudio(false)}
      />

      {toast && (
        <div className="toast-bar" data-testid="toast-bar">
          <span>{toast.message}</span>
          {toast.canUndo && undoStack.length > 0 && (
            <button
              type="button"
              className="toast-undo-btn"
              data-testid="toast-undo-btn"
              onClick={() => void handleUndo()}
            >
              {tr(locale, 'undoAction')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
