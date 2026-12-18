// Ported from motif (Copyright (c) 2026 poco-ai, MIT).

import {
  ArrowDownNarrowWide,
  ArrowUpNarrowWide,
  Crosshair,
  Loader2,
  Pin,
  RefreshCw,
  Share2,
} from 'lucide-react'
import { Tooltip } from 'radix-ui'
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Button } from '../button'
import type { LibraryT, PaperRow } from '../papers'
import { cn } from '../utils'
import {
  GraphCanvas,
  type GraphCanvasHandle,
  type GraphHoverState,
  type GraphMinimapFrame,
} from './graph-canvas'
import { GraphFilterPopover } from './graph-filter-popover'
import { GraphHoverTooltip } from './graph-hover-tooltip'
import { GraphInspectorCard } from './graph-inspector-card'
import {
  GraphMinimap,
  type GraphMinimapHandle,
  MINIMAP_HEIGHT,
} from './graph-minimap'
import { GraphSegmentedControl } from './graph-segmented-control'
import { GraphZoom } from './graph-zoom'
import {
  computeActiveGraph,
  countNodeRelationships,
  DEFAULT_GRAPH_FILTERS,
  type GraphDepth,
  type GraphFilters,
  type GraphGhostNode,
  type GraphNode,
  type GraphNodeStyle,
  type GraphNoteNode,
  type GraphPaperNode,
  type GraphPaperNoteNode,
  type GraphScope,
  type GraphSizeBy,
  hasNonDefaultFilters,
  nodeCanvasLabel,
  parsePaperMonth,
  setGraphNodeStyle,
  useGraphNodeStyle,
  type VaultGraphSnapshot,
} from './index'

export interface LibraryGraphViewProps {
  t: LibraryT
  hasVault: boolean
  vaultPath: string
  papers: readonly PaperRow[]
  filtered: readonly PaperRow[]
  filterActive: boolean
  compact?: boolean
  loadGraph?: () => Promise<VaultGraphSnapshot>
  loadThumbnail?: (ref: string, signal?: AbortSignal) => Promise<Blob | null>
  translateText?: (text: string, signal?: AbortSignal) => Promise<string>
  openPaper: (id: string) => boolean
  openNote: (path: string) => boolean
  importId: (text: string) => Promise<void>
  notify: (message: string) => void
  notifyError: (message: string) => void
  reloadTrigger?: number
  onPapersChanged?: () => void
  externalSearchQuery?: string
  onExternalSearchQueryChange?: (query: string) => void
  className?: string
}

const DOT_GRID_STYLE: CSSProperties = {
  backgroundImage:
    'radial-gradient(color-mix(in oklch, var(--foreground) 9%, transparent) 1px, transparent 1px)',
  backgroundSize: '18px 18px',
}

function ghostImportIdentifier(node: GraphGhostNode): string {
  const direct = node.identifier?.trim()
  if (direct) return direct
  const doi = node.doi?.trim()
  if (doi) return doi
  const arxiv = node.arxivId?.trim()
  if (arxiv) return arxiv.startsWith('arXiv:') ? arxiv : `arXiv:${arxiv}`
  return node.title.trim()
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return fallback
}

export function LibraryGraphView({
  t,
  hasVault,
  vaultPath,
  papers,
  filtered,
  filterActive,
  compact = false,
  loadGraph,
  loadThumbnail,
  translateText,
  openPaper,
  openNote,
  importId,
  notify,
  notifyError,
  reloadTrigger = 0,
  onPapersChanged,
  externalSearchQuery,
  onExternalSearchQueryChange,
  className,
}: LibraryGraphViewProps): ReactNode {
  const [snapshot, setSnapshot] = useState<VaultGraphSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [importingGhostId, setImportingGhostId] = useState<string | null>(null)

  const [scope, setScope] = useState<GraphScope>(() =>
    compact ? 'local' : 'global',
  )
  const [lineageOrder, setLineageOrder] = useState<'asc' | 'desc'>('asc')
  const [followActive, setFollowActive] = useState(true)
  const [pinnedFocusId, setPinnedFocusId] = useState<string | null>(null)
  const [depth, setDepth] = useState<GraphDepth>(1)
  const [sizeBy, setSizeBy] = useState<GraphSizeBy>('degree')
  const nodeStyle = useGraphNodeStyle()
  const [filters, setFilters] = useState<GraphFilters>(DEFAULT_GRAPH_FILTERS)
  const [internalSearchQuery, setInternalSearchQuery] = useState('')
  const searchQuery = externalSearchQuery !== undefined ? externalSearchQuery : internalSearchQuery
  const setSearchQuery = useCallback((next: string) => {
    setInternalSearchQuery(next)
    onExternalSearchQueryChange?.(next)
  }, [onExternalSearchQueryChange])
  const [filterOpen, setFilterOpen] = useState(false)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [hoverState, setHoverState] = useState<GraphHoverState>(null)
  const [viewportWidth, setViewportWidth] = useState(440)
  const [viewportHeight, setViewportHeight] = useState(520)
  const [fitTrigger, setFitTrigger] = useState(0)

  const canvasRef = useRef<GraphCanvasHandle>(null)
  const minimapRef = useRef<GraphMinimapHandle>(null)
  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)
  const importingRef = useRef<string | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const fetchSnapshot = useCallback(
    async (opts?: { notifyOnError?: boolean }) => {
      if (!hasVault || vaultPath === '' || !loadGraph) {
        setSnapshot(null)
        setError(null)
        setLoading(false)
        return
      }
      const seq = ++requestSeqRef.current
      setLoading(true)
      try {
        const next = await loadGraph()
        if (!mountedRef.current || requestSeqRef.current !== seq) return
        setSnapshot(next)
        setError(null)
      } catch (err) {
        if (!mountedRef.current || requestSeqRef.current !== seq) return
        const msg = messageOf(err, t('graphLoadFailed'))
        setError(msg)
        if (opts?.notifyOnError) {
          notifyError(msg)
        }
      } finally {
        if (mountedRef.current && requestSeqRef.current === seq) {
          setLoading(false)
        }
      }
    },
    [hasVault, loadGraph, notifyError, t, vaultPath],
  )

  useEffect(() => {
    setSnapshot(null)
    setError(null)
    void fetchSnapshot()
  }, [fetchSnapshot, reloadTrigger])

  const filteredPaths = useMemo(() => {
    if (!filterActive) return null
    const set = new Set<string>()
    for (const p of filtered) {
      if (p.openId !== '') set.add(p.openId)
    }
    return set
  }, [filterActive, filtered])

  const scopedSnapshot = useMemo<VaultGraphSnapshot | null>(() => {
    if (!filteredPaths || !snapshot) return snapshot
    const allowed = new Set(
      snapshot.nodes
        .filter((n) => {
          if (n.kind === 'paper') {
            return filteredPaths.has(n.path) || filteredPaths.has(n.id)
          }
          if (n.kind === 'paper_note') {
            return filteredPaths.has(n.parentPaperId)
          }
          return false
        })
        .map(n => n.id),
    )
    const members = new Set(allowed)
    for (const edge of snapshot.edges) {
      if (members.has(edge.source)) allowed.add(edge.target)
      if (members.has(edge.target)) allowed.add(edge.source)
    }
    const nodes = snapshot.nodes.filter(
      n =>
        allowed.has(n.id) &&
        (members.has(n.id) || n.kind === 'note' || n.kind === 'ghost'),
    )
    const ids = new Set(nodes.map(n => n.id))
    return {
      ...snapshot,
      nodes,
      edges: snapshot.edges.filter(
        e => ids.has(e.source) && ids.has(e.target),
      ),
    }
  }, [filteredPaths, snapshot])

  const allNodeMap = useMemo(() => {
    const map = new Map<string, GraphNode>()
    if (!scopedSnapshot) return map
    for (const node of scopedSnapshot.nodes) {
      map.set(node.id, node)
    }
    return map
  }, [scopedSnapshot])

  const papersByPath = useMemo(() => {
    const map = new Map<string, PaperRow>()
    for (const paper of papers) {
      if (paper.openId !== '') map.set(paper.openId, paper)
    }
    return map
  }, [papers])

  const fallbackFocusId = useMemo(() => {
    if (!scopedSnapshot || scopedSnapshot.nodes.length === 0) return null
    const allowed = new Set<string>()
    for (const node of scopedSnapshot.nodes) {
      if (node.kind === 'note' && !filters.showNotes) continue
      if (node.kind === 'paper' && !filters.showPapers) continue
      if (node.kind === 'ghost' && !filters.showGhosts) continue
      if (node.kind === 'paper_note' && !filters.expandPaperNotes) continue
      allowed.add(node.id)
    }
    if (allowed.size === 0) return null
    const deg = new Map<string, number>()
    for (const edge of scopedSnapshot.edges) {
      if (allowed.has(edge.source) && allowed.has(edge.target)) {
        deg.set(edge.source, (deg.get(edge.source) ?? 0) + 1)
        deg.set(edge.target, (deg.get(edge.target) ?? 0) + 1)
      }
    }
    let bestId: string | null = null
    let bestDeg = -1
    for (const id of allowed) {
      const d = deg.get(id) ?? 0
      if (d > bestDeg) {
        bestDeg = d
        bestId = id
      }
    }
    return bestId
  }, [scopedSnapshot, filters])

  const effectiveFocusInput = followActive
    ? (selectedNodeId ?? pinnedFocusId)
    : (pinnedFocusId ?? selectedNodeId)

  const activeGraph = useMemo(() => {
    if (!scopedSnapshot) {
      return {
        nodes: [],
        edges: [],
        nodeMap: new Map<string, GraphNode>(),
        degreeMap: new Map<string, number>(),
        searchMatches: new Set<string>(),
        resolvedFocusId: null,
      }
    }
    const candidateFocus =
      scope === 'local'
        ? (effectiveFocusInput ?? selectedNodeId ?? fallbackFocusId)
        : effectiveFocusInput
    const computed = computeActiveGraph(scopedSnapshot, {
      filters,
      scope,
      focusNodeId: candidateFocus,
      depth,
      searchQuery,
    })
    if (
      scope === 'local' &&
      !computed.resolvedFocusId &&
      (selectedNodeId || fallbackFocusId)
    ) {
      return computeActiveGraph(scopedSnapshot, {
        filters,
        scope,
        focusNodeId: selectedNodeId ?? fallbackFocusId,
        depth,
        searchQuery,
      })
    }
    return computed
  }, [
    scopedSnapshot,
    filters,
    scope,
    effectiveFocusInput,
    selectedNodeId,
    fallbackFocusId,
    depth,
    searchQuery,
  ])

  const nodeMonths = useMemo(() => {
    const map = new Map<string, number | null>()
    for (const node of activeGraph.nodes) {
      if (node.kind === 'paper') {
        const record = papersByPath.get(node.path) ?? papersByPath.get(node.id)
        map.set(
          node.id,
          parsePaperMonth(record?.date, node.arxivId ?? record?.arxivId),
        )
      } else if (node.kind === 'ghost') {
        map.set(node.id, parsePaperMonth(null, node.arxivId))
      }
    }
    return map
  }, [activeGraph.nodes, papersByPath])

  useEffect(() => {
    if (scopedSnapshot && selectedNodeId && !allNodeMap.has(selectedNodeId)) {
      setSelectedNodeId(null)
    }
  }, [selectedNodeId, allNodeMap, scopedSnapshot])

  const selectedNode = selectedNodeId
    ? (allNodeMap.get(selectedNodeId) ?? null)
    : null
  const selectedPaperRecord =
    selectedNode?.kind === 'paper'
      ? (papersByPath.get(selectedNode.path) ?? papersByPath.get(selectedNode.id))
      : undefined

  const selectedRelationships = useMemo(() => {
    if (!scopedSnapshot || !selectedNode) {
      return { citesOut: 0, citedIn: 0, wikis: 0, bridges: 0 }
    }
    return countNodeRelationships(scopedSnapshot, selectedNode.id)
  }, [scopedSnapshot, selectedNode])

  const focusNode = activeGraph.resolvedFocusId
    ? (allNodeMap.get(activeGraph.resolvedFocusId) ?? null)
    : null

  const activeFiltersFlag = hasNonDefaultFilters(filters, searchQuery)

  const handleToggleFilter = useCallback((key: keyof GraphFilters) => {
    setFilters(prev => ({ ...prev, [key]: !prev[key] }))
    setFitTrigger(n => n + 1)
  }, [])

  const handleResetFilters = useCallback(() => {
    setFilters(DEFAULT_GRAPH_FILTERS)
    setSearchQuery('')
    setFitTrigger(n => n + 1)
  }, [])

  const prevViewControlsRef = useRef({ scope, lineageOrder })
  useEffect(() => {
    const prev = prevViewControlsRef.current
    if (prev.scope !== scope || prev.lineageOrder !== lineageOrder) {
      prevViewControlsRef.current = { scope, lineageOrder }
      setFitTrigger(n => n + 1)
    }
  }, [scope, lineageOrder])

  const handleDepthChange = useCallback((next: GraphDepth) => {
    setDepth(next)
    setScope('local')
    setFitTrigger(n => n + 1)
  }, [])

  const handleNodeStyleChange = useCallback((next: GraphNodeStyle) => {
    setGraphNodeStyle(next)
  }, [])

  const handleToggleFollow = useCallback(() => {
    setFollowActive((prev) => {
      const next = !prev
      if (!next) {
        setPinnedFocusId(activeGraph.resolvedFocusId ?? selectedNodeId ?? null)
      } else {
        setFitTrigger(n => n + 1)
      }
      return next
    })
  }, [activeGraph.resolvedFocusId, selectedNodeId])

  const handleOpenPaperPdf = useCallback(
    (node: GraphPaperNode) => {
      const ref = node.path || node.id
      if (!openPaper(ref)) notifyError(t('pdfDisabled'))
    },
    [notifyError, openPaper, t],
  )

  const handleOpenPaperNote = useCallback(
    (node: GraphPaperNode | GraphPaperNoteNode) => {
      if (node.kind === 'paper_note') {
        if (!openNote(node.path)) {
          const fallbackRef = node.parentPaperId
          if (fallbackRef) openPaper(fallbackRef)
        }
        return
      }
      const paperRef = node.path || node.id
      const notePath = node.mainNotePath || `${paperRef}/NOTES.md`
      if (!openNote(notePath)) {
        if (!openPaper(paperRef)) notifyError(t('pdfDisabled'))
      }
    },
    [notifyError, openNote, openPaper, t],
  )

  const handleOpenNote = useCallback(
    (node: GraphNoteNode) => {
      if (!openNote(node.path || node.id)) {
        notifyError(t('actionFailed'))
      }
    },
    [notifyError, openNote, t],
  )

  const handleImportGhostPaper = useCallback(
    (node: GraphGhostNode) => {
      if (importingRef.current) return
      const identifier = ghostImportIdentifier(node)
      if (!identifier) {
        notifyError(t('graphImportMissingId'))
        return
      }
      importingRef.current = node.id
      setImportingGhostId(node.id)
      void (async () => {
        try {
          await importId(identifier)
          notify(t('importDone', { name: node.title || identifier }))
          onPapersChanged?.()
          await fetchSnapshot()
        } catch (err) {
          notifyError(messageOf(err, t('actionFailed')))
        } finally {
          importingRef.current = null
          if (mountedRef.current) {
            setImportingGhostId(null)
          }
        }
      })()
    },
    [fetchSnapshot, importId, notify, notifyError, onPapersChanged, t],
  )

  const handleDoubleClickNode = useCallback(
    (node: GraphNode) => {
      if (node.kind === 'ghost') {
        handleImportGhostPaper(node)
      } else if (node.kind === 'paper') {
        handleOpenPaperPdf(node)
      } else if (node.kind === 'paper_note') {
        handleOpenPaperNote(node)
      } else {
        handleOpenNote(node)
      }
    },
    [handleImportGhostPaper, handleOpenNote, handleOpenPaperNote, handleOpenPaperPdf],
  )

  const handleViewportResize = useCallback(
    ({ width, height }: { width: number, height: number }) => {
      setViewportWidth(width)
      setViewportHeight(height)
    },
    [],
  )

  const handleCanvasInteract = useCallback(() => {
    setFilterOpen(false)
  }, [])

  const handleCanvasFrame = useCallback((frame: GraphMinimapFrame) => {
    minimapRef.current?.renderFrame(frame)
  }, [])

  const handleMinimapNavigate = useCallback(
    (worldX: number, worldY: number, immediate: boolean) => {
      canvasRef.current?.centerOnWorld(worldX, worldY, immediate)
    },
    [],
  )

  const handleMinimapReady = useCallback(() => {
    canvasRef.current?.requestRedraw()
  }, [])

  useEffect(() => {
    if (!selectedNodeId || filterOpen) return undefined
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setSelectedNodeId(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [filterOpen, selectedNodeId])

  const activeTooltipHover =
    hoverState &&
    !(hoverState.kind === 'node' && hoverState.node.id === selectedNodeId)
      ? hoverState
      : null

  if (!hasVault || vaultPath === '') {
    return (
      <div
        className={cn(
          'relative flex h-full min-h-0 w-full flex-1 flex-col items-center justify-center gap-2 overflow-hidden bg-sidebar px-6 py-12 text-center',
          className,
        )}
        style={DOT_GRID_STYLE}
      >
        <Share2 className='size-8 text-muted-foreground/55' strokeWidth={1.35} aria-hidden />
        <p className='m-0 text-xs text-muted-foreground'>{t('graphEmptyNoVault')}</p>
      </div>
    )
  }

  if (error && !snapshot) {
    return (
      <div
        className={cn(
          'relative flex h-full min-h-0 w-full flex-1 flex-col items-center justify-center gap-2.5 overflow-hidden bg-sidebar px-6 py-12 text-center',
          className,
        )}
        style={DOT_GRID_STYLE}
      >
        <p className='m-0 text-xs font-medium text-foreground'>{t('graphLoadFailed')}</p>
        <p className='m-0 max-w-[260px] text-xs text-muted-foreground'>{error}</p>
        <Button
          type='button'
          variant='outline'
          size='sm'
          onClick={() => void fetchSnapshot({ notifyOnError: true })}
          className='gap-1.5'
        >
          <RefreshCw className='size-3.5' aria-hidden />
          {t('graphRetry')}
        </Button>
      </div>
    )
  }

  if (loading && !snapshot) {
    return (
      <div
        className={cn(
          'relative flex h-full min-h-0 w-full flex-1 items-center justify-center overflow-hidden bg-sidebar',
          className,
        )}
        style={DOT_GRID_STYLE}
        role='status'
      >
        <Loader2 className='size-5 animate-spin text-muted-foreground' aria-hidden />
      </div>
    )
  }

  const isSnapshotEmpty = !scopedSnapshot || scopedSnapshot.nodes.length === 0
  const isFilteredEmpty = !isSnapshotEmpty && activeGraph.nodes.length === 0
  const hasVisibleNodes = !isSnapshotEmpty && !isFilteredEmpty
  const availableRightHeight = viewportHeight - 10 - 48
  const showMinimap =
    hasVisibleNodes &&
    viewportWidth >= 600 &&
    availableRightHeight >= MINIMAP_HEIGHT + 4
  const liftZoomForBottomDock = !showMinimap && viewportWidth < 520

  return (
    <div
      data-library-graph-view
      className={cn(
        'paper-graph relative flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-sidebar select-none',
        className,
      )}
      style={DOT_GRID_STYLE}
    >
      {hasVisibleNodes ? (
        <GraphCanvas
          ref={canvasRef}
          graph={activeGraph}
          scope={scope}
          layout='lineage'
          lineageOrder={lineageOrder}
          nodeMonths={nodeMonths}
          sizeBy={sizeBy}
          nodeStyle={nodeStyle}
          expandPaperNotes={filters.expandPaperNotes}
          focusNodeId={activeGraph.resolvedFocusId}
          selectedNodeId={selectedNodeId}
          inspectorHeight={0}
          visible
          lineageNoteTrackLabel={t('graphLineageNoteTrack')}
          fitTrigger={fitTrigger}
          onSelectNode={setSelectedNodeId}
          onDoubleClickNode={handleDoubleClickNode}
          onHoverChange={setHoverState}
          onCanvasInteract={handleCanvasInteract}
          onViewportResize={handleViewportResize}
          onFrameRendered={handleCanvasFrame}
        />
      ) : isSnapshotEmpty ? (
        <div className='flex flex-1 flex-col items-center justify-center gap-2 px-6 py-12 text-center'>
          <Share2
            className='size-9 text-muted-foreground/50'
            strokeWidth={1.3}
            aria-hidden
          />
          <p className='m-0 text-sm font-medium text-foreground'>
            {t('graphEmpty')}
          </p>
          <p className='m-0 max-w-[260px] text-xs text-muted-foreground'>
            {t('graphEmptyHint')}
          </p>
        </div>
      ) : (
        <div className='flex flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center'>
          <p className='m-0 text-xs font-medium text-muted-foreground'>
            {t('graphEmptyFiltered')}
          </p>
          <Button
            type='button'
            variant='outline'
            size='sm'
            onClick={handleResetFilters}
          >
            {t('graphResetFilters')}
          </Button>
        </div>
      )}

      <Tooltip.Provider delayDuration={300}>
        <div className='pointer-events-none absolute inset-x-2.5 top-2.5 z-10 flex items-center justify-between gap-1.5'>
          <div className='pointer-events-none flex min-w-0 items-center gap-1.5'>
            {!isSnapshotEmpty &&
            ((scope === 'local' && focusNode) || loading) ? (
              <>
                {scope === 'local' && focusNode ? (
                  <span className='flex items-center gap-1.5 rounded-md border border-border/70 bg-popover/85 px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground shadow-sm backdrop-blur-md'>
                    <span
                      aria-hidden
                      className={cn(
                        'size-1.5 rounded-full transition-colors duration-150',
                        followActive
                          ? 'bg-emerald-500'
                          : 'bg-[#d97706] dark:bg-[#f59e0b]',
                      )}
                    />
                    <span className='max-w-[180px] truncate'>
                      {followActive
                        ? t('graphFollowing')
                        : t('graphPinned')}{' '}
                      · {nodeCanvasLabel(focusNode)}
                    </span>
                  </span>
                ) : null}
                {loading ? (
                  <Loader2 className='size-3.5 animate-spin text-muted-foreground/80' aria-hidden />
                ) : null}
              </>
            ) : null}
          </div>

          <div className='pointer-events-auto flex shrink-0 items-center gap-1'>
            {!compact ? null : (
              <>
                {focusNode ? (
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <Button
                        type='button'
                        variant='ghost'
                        size='icon-xs'
                        aria-pressed={followActive}
                        aria-label={
                          followActive
                            ? t('graphFollowActive')
                            : t('graphPinFocus')
                        }
                        title={
                          followActive
                            ? t('graphFollowActive')
                            : t('graphPinFocus')
                        }
                        onClick={handleToggleFollow}
                        className={cn(
                          'size-7 rounded-lg border border-border/70 bg-popover/85 shadow-sm backdrop-blur-md',
                          followActive
                            ? 'text-brand hover:text-brand'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {followActive ? (
                          <Crosshair className='size-3.5' aria-hidden />
                        ) : (
                          <Pin className='size-3.5' aria-hidden />
                        )}
                      </Button>
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Content
                        side='bottom'
                        sideOffset={4}
                        className='agentero-library agentero-surface z-50 rounded-md bg-foreground px-2 py-1 text-[11px] font-medium text-background shadow-md select-none'
                      >
                        {followActive
                          ? t('graphFollowActive')
                          : t('graphPinFocus')}
                      </Tooltip.Content>
                    </Tooltip.Portal>
                  </Tooltip.Root>
                ) : null}

                <Button
                  type='button'
                  variant='ghost'
                  size='icon-xs'
                  aria-label={t('refresh')}
                  title={t('refresh')}
                  disabled={loading}
                  onClick={() => void fetchSnapshot({ notifyOnError: true })}
                  className='size-7 rounded-lg border border-border/70 bg-popover/85 text-muted-foreground shadow-sm backdrop-blur-md hover:text-foreground'
                >
                  <RefreshCw
                    className={cn('size-3.5', loading && 'animate-spin')}
                    aria-hidden
                  />
                </Button>
              </>
            )}

            <GraphFilterPopover
              t={t}
              open={filterOpen}
              onOpenChange={setFilterOpen}
              nodeStyle={nodeStyle}
              onNodeStyleChange={handleNodeStyleChange}
              filters={filters}
              onToggleFilter={handleToggleFilter}
              depth={depth}
              onDepthChange={handleDepthChange}
              sizeBy={sizeBy}
              onSizeByChange={setSizeBy}
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              hasActiveFilters={activeFiltersFlag}
            />
          </div>
        </div>
      </Tooltip.Provider>

      <GraphHoverTooltip
        t={t}
        hover={activeTooltipHover}
        nodeMap={activeGraph.nodeMap}
        viewportWidth={viewportWidth}
      />

      {/* Bottom-Center Scope (Local | Global) & Timeline Order Toggle */}
      <div className='pointer-events-none absolute bottom-2.5 left-1/2 z-20 flex max-w-[calc(100%-1.25rem)] -translate-x-1/2 items-center gap-1.5'>
        <GraphSegmentedControl<GraphScope>
          surface='glass'
          value={scope}
          onChange={setScope}
          className='pointer-events-auto whitespace-nowrap'
          itemClassName={compact ? 'px-2' : undefined}
          options={[
            {
              value: 'local',
              label: t('graphScopeLocal'),
              title: t('graphScopeLocalHint'),
            },
            {
              value: 'global',
              label: t('graphScopeGlobal'),
              title: t('graphScopeGlobalHint'),
            },
          ]}
        />
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          aria-label={
            lineageOrder === 'asc'
              ? t('graphLineageOrderAsc')
              : t('graphLineageOrderDesc')
          }
          title={
            lineageOrder === 'asc'
              ? t('graphLineageOrderAsc')
              : t('graphLineageOrderDesc')
          }
          onClick={() => setLineageOrder(prev => (prev === 'asc' ? 'desc' : 'asc'))}
          className='pointer-events-auto size-7 shrink-0 rounded-lg border border-border/70 bg-popover/85 text-muted-foreground shadow-md backdrop-blur-md hover:text-foreground'
        >
          {lineageOrder === 'asc' ? (
            <ArrowDownNarrowWide className='size-3.5' aria-hidden />
          ) : (
            <ArrowUpNarrowWide className='size-3.5' aria-hidden />
          )}
        </Button>
      </div>

      {hasVisibleNodes ? (
        <div
          className={cn(
            'pointer-events-none absolute right-2.5 z-10 flex items-end gap-1.5',
            liftZoomForBottomDock ? 'bottom-12' : 'bottom-2.5',
          )}
        >
          {showMinimap ? (
            <GraphMinimap
              t={t}
              ref={minimapRef}
              onNavigate={handleMinimapNavigate}
              onInteract={handleCanvasInteract}
              onReady={handleMinimapReady}
              className='pointer-events-auto'
            />
          ) : null}

          <GraphZoom
            t={t}
            canvasRef={canvasRef}
            orientation={showMinimap ? 'vertical' : 'horizontal'}
          />
        </div>
      ) : null}

      {selectedNode ? (
        <GraphInspectorCard
          t={t}
          node={selectedNode}
          paperRecord={selectedPaperRecord}
          relationships={selectedRelationships}
          edges={activeGraph.edges}
          allNodeMap={allNodeMap}
          isImportingGhost={importingGhostId === selectedNode.id}
          loadThumbnail={loadThumbnail}
          translateText={translateText}
          onNotifyError={notifyError}
          onClose={() => setSelectedNodeId(null)}
          onSelectNode={setSelectedNodeId}
          onOpenPaperPdf={handleOpenPaperPdf}
          onOpenPaperNote={handleOpenPaperNote}
          onOpenNote={handleOpenNote}
          onImportGhostPaper={handleImportGhostPaper}
          hasMinimap={showMinimap}
        />
      ) : null}
    </div>
  )
}
