import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { Compass, FileUp, LibraryBig, SearchX } from 'lucide-react'
import type { ReactNode } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from './button'
import { CitingScanDialog } from './citing-scan-dialog'
import {
  CustomPropertyDialog,
  LibraryColumnSettingsPopover,
  type PropertyDialogDraft,
} from './custom-property-dialogs'
import { DiscoverResults } from './discover-results'
import { EditPaperMetaDialog } from './edit-paper-meta-dialog'
import { ExportDialog, type ExportDialogState } from './export-dialog'
import { LibraryGraphView } from './graph/library-graph-view'
import { LibraryNavigation } from './library-navigation'
import { LibraryActions, type LibraryCommands } from './library-actions'
import { LibraryCardView } from './library-card-view'
import {
  COLUMN_META,
  COLUMN_ORDER,
  customColumnKey,
  defaultColumnWidthRem,
  SelectBox,
  SortIcon,
  sortValue,
  type BuiltinColumnKey,
  type CellCtx,
  type ColumnKey,
  type SortDir,
} from './library-columns'
import { LibraryFilters } from './library-filters'
import {
  LibraryFolderNameDialog,
  LibraryTrashDialog,
  type FolderDialogDraft,
} from './library-folder-name-dialog'
import { LibraryPaperRow, type RowActions } from './library-paper-row'
import { LibraryPdfDropSurface } from './library-pdf-drop-surface'
import { PaperComparison } from './paper-comparison'
import { LibrarySelectionBar } from './library-selection-bar'
import { LibraryTableHeader } from './library-table-header'
import { LibraryUndoBar, type UndoEntry } from './library-undo-bar'
import {
  chatContextText,
  directChildFolders,
  EMPTY_FILTER,
  filterActive,
  filterPapers,
  formatLabel,
  libraryFolders,
  libraryMetaFrom,
  loadColumnWidths,
  loadExportPrefs,
  loadVenueMetricPrefs,
  loadViewMode,
  paperIsInFolder,
  papersFrom,
  quickCopyOrder,
  quickCopyRequest,
  runBatch,
  saveColumnWidths,
  saveExportPrefs,
  saveVenueMetricPrefs,
  saveViewMode,
  shown,
  vaultDisplayName,
  vaultTags as collectTags,
  type CustomPropertyDef,
  type DiscoverItem,
  type LibraryFace,
  type LibraryFilter,
  type LibraryMeta,
  type LibraryViewMode,
  type PaperRow,
  type PaperUpdatePatch,
  type PdfImportFile,
  type QuickCopyFormat,
  type VaultInfo,
  type VenueMetricPrefs,
} from './papers'
import type { TagState } from './tag-composer'
import { cn, controlReset } from './utils'
import { remapPapers } from './workspace-tabs'
import { ResearchWorkspace, useReadingTabs, type ResearchSlots } from './research-workspace'
import { VaultSwitcher } from './vault-switcher'

type LibraryVaultInfo = VaultInfo & {
  workspaceInitError?: string
}

export type LibraryPanelProps =
  (PropsRuntime<'sidebar.right.pane.tab'> | PropsRuntime<'main'>) &
  PropsLocale<'agentero.library'> &
  LibraryFace & {
    surface?: 'sidebar' | 'main'
    research?: ResearchSlots
    getActiveSession?(): string
  }

function compareRows(
  a: PaperRow,
  b: PaperRow,
  key: ColumnKey,
  dir: SortDir,
  customProperties: readonly CustomPropertyDef[],
): number {
  let cmp = sortValue(a, key, customProperties).localeCompare(sortValue(b, key, customProperties), undefined, {
    numeric: true,
    sensitivity: 'base',
  })
  if (cmp === 0) cmp = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
  if (cmp === 0) cmp = a.openId.localeCompare(b.openId)
  return dir === 'asc' ? cmp : -cmp
}

function defaultSortDir(key: ColumnKey): SortDir {
  return key === 'year' ? 'desc' : 'asc'
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : ''
}

function isCliMissingError(error: string): boolean {
  return /enoent|not found|command not found|agentero|cli|spawn/i.test(error)
}

export function LibraryPanel({
  t,
  loadPapers,
  openPaper: openInChat,
  openNote: openNoteInChat,
  research,
  getActiveSession,
  importId,
  importBib,
  importPdfs,
  exportPapers,
  discover,
  searchOnline,
  addTag,
  removeTag,
  deletePaper,
  download,
  setRead,
  updatePaper,
  loadProperties,
  saveProperties,
  createFolder,
  renameFolder,
  deleteFolder,
  movePapers,
  loadTrash,
  restoreTrash,
  purgeTrash,
  loadRelations,
  analyzePaper,
  addToChat,
  copyText,
  notify,
  notifyError,
  loadVault,
  selectVault,
  subscribeVaultChange,
  loadThumbnail,
  loadGraph,
  translateText,
  getWorkspace,
  subscribeWorkspace,
  surface = 'sidebar',
}: LibraryPanelProps): ReactNode {
  const container = useRef<HTMLDivElement>(null)
  const commands = useRef<LibraryCommands>(null)
  const [compact, setCompact] = useState(surface === 'sidebar')
  const [collapsed, setCollapsed] = useState(false)
  useEffect(() => {
    const el = container.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setCompact(entry.contentRect.width < 910)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const [workspaceCwd, setWorkspaceCwd] = useState<string>(() => getWorkspace?.() ?? '')
  const [vault, setVault] = useState<LibraryVaultInfo | null>(null)
  const vaultKey = vault?.path ? JSON.stringify([workspaceCwd, vault.scope, vault.path]) : ''
  const reading = useReadingTabs(research ? vaultKey : '')
  const openPaper = useCallback((id: string) => research ? reading.openTarget('paper', id) : openInChat(id),
    [research, reading.openTarget, openInChat])
  const openNote = useCallback((id: string) => research ? reading.openTarget('note', id) : openNoteInChat(id),
    [research, reading.openTarget, openNoteInChat])
  // Keep the mounted table and its scroll position during background reloads.
  const [papers, setPapers] = useState<PaperRow[]>([])
  const [meta, setMeta] = useState<LibraryMeta>({ folders: [], allTags: [] })
  const [customProperties, setCustomProperties] = useState<CustomPropertyDef[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [filter, setFilter] = useState<LibraryFilter>(EMPTY_FILTER)
  const [graphSearchQuery, setGraphSearchQuery] = useState('')
  const [vaultRevision, setVaultRevision] = useState(0)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<{ keyword: string, sourceLabel?: string, items: DiscoverItem[] } | null>(null)
  const [sortKey, setSortKey] = useState<ColumnKey>('title')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [comparing, setComparing] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [exportState, setExportState] = useState<ExportDialogState | null>(null)
  const [quickCopy, setQuickCopy] = useState<QuickCopyFormat>(() => loadExportPrefs().quickCopy)
  const [viewMode, setViewMode] = useState<LibraryViewMode>(() => loadViewMode())
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(() => loadColumnWidths())
  const [venueMetricPrefs, setVenueMetricPrefs] = useState<VenueMetricPrefs>(() => loadVenueMetricPrefs())
  const [editingPaper, setEditingPaper] = useState<PaperRow | null>(null)
  const [propertyDraft, setPropertyDraft] = useState<PropertyDialogDraft | null>(null)
  const [folderDraft, setFolderDraft] = useState<FolderDialogDraft | null>(null)
  const [pendingMoveRefs, setPendingMoveRefs] = useState<string[] | null>(null)
  const [trashOpen, setTrashOpen] = useState(false)
  const [undoEntry, setUndoEntry] = useState<UndoEntry | null>(null)
  const [relationsPaper, setRelationsPaper] = useState<PaperRow | null>(null)
  const anchor = useRef<string | null>(null)
  const undoSeq = useRef(0)

  useEffect(() => {
    setPapers([])
    setMeta({ folders: [], allTags: [] })
    setCustomProperties([])
    setLoaded(false)
    setLoadError('')
    setFilter(EMPTY_FILTER)
    setGraphSearchQuery('')
    setSelected(new Set())
    setComparing(false)
    anchor.current = null
    setFound(null)
    setUndoEntry(null)
    setEditingPaper(null)
    setRelationsPaper(null)
    setPendingMoveRefs(null)
    setPropertyDraft(null)
    setFolderDraft(null)
    setExportState(null)
    setTrashOpen(false)
  }, [vaultKey])

  // Observe the owning DSH session's workspace directory (`cwd`) and reload automatically on switch.
  useEffect(() => {
    setWorkspaceCwd(getWorkspace?.() ?? '')
    if (!subscribeWorkspace) return undefined
    return subscribeWorkspace((nextCwd) => {
      setVault(null)
      setWorkspaceCwd(nextCwd)
    })
  }, [getWorkspace, subscribeWorkspace])

  useEffect(() => {
    let cancelled = false
    loadVault()
      .then((value) => { if (!cancelled) setVault(value) })
      .catch((error: unknown) => {
        if (cancelled) return
        notifyError(shown(message(error), t))
        setVault({ path: '', name: '', scope: '', recentVaults: [], canPick: false })
      })
    return () => { cancelled = true }
  }, [loadVault, notifyError, t, workspaceCwd, vaultRevision])

  useEffect(() => {
    if (vault === null) return
    if (vault.path === '') {
      setPapers([])
      setCustomProperties([])
      setLoaded(true)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    Promise.all([
      loadPapers(),
      loadProperties().catch(() => [] as CustomPropertyDef[]),
    ])
      .then(([body, props]) => {
        if (cancelled) return
        const rows = papersFrom(body)
        setPapers(rows)
        setMeta(libraryMetaFrom(body))
        setCustomProperties(props)
        setLoadError('')
        setLoaded(true)
        // Drop selections whose rows disappeared (deleted, moved, or another vault).
        setSelected((current) => {
          if (current.size === 0) return current
          const ids = new Set(rows.map(row => row.openId))
          const next = new Set([...current].filter(id => ids.has(id)))
          return next.size === current.size ? current : next
        })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        const text = shown(message(error), t)
        setLoadError(text)
        notifyError(text)
        setLoaded(true)
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [loadPapers, loadProperties, notifyError, revision, t, vault])

  const filtered = useMemo(() => {
    const copy = filterPapers(papers, filter)
    copy.sort((a, b) => compareRows(a, b, sortKey, sortDir, customProperties))
    return copy
  }, [customProperties, filter, papers, sortDir, sortKey])

  const folders = useMemo(() => libraryFolders(papers, meta.folders), [meta.folders, papers])
  const cardFiltering = filter.query.trim() !== '' || filter.read !== 'all' || filter.tags.length > 0
  const cardChildFolders = useMemo(
    () => (viewMode === 'card' && !cardFiltering ? directChildFolders(folders, filter.folder) : []),
    [cardFiltering, filter.folder, folders, viewMode],
  )
  const cardPapers = useMemo(
    () => (viewMode === 'card' && !cardFiltering
      ? filtered.filter(paper => paperIsInFolder(paper, filter.folder))
      : filtered),
    [cardFiltering, filter.folder, filtered, viewMode],
  )
  const visiblePapers = viewMode === 'card' ? cardPapers : filtered
  const filteredRef = useRef(visiblePapers)
  filteredRef.current = visiblePapers

  const tags = useMemo(() => collectTags(papers, meta.allTags), [meta.allTags, papers])
  const active = filterActive(filter)
  const byId = useMemo(() => new Map(papers.map(paper => [paper.openId, paper])), [papers])
  const selectedRows = useMemo(() => [...selected].map(id => byId.get(id)).filter((row): row is PaperRow => row !== undefined), [byId, selected])
  const visibleSelectable = visiblePapers.filter(paper => paper.openId !== '')
  const visibleSelected = visibleSelectable.filter(paper => selected.has(paper.openId)).length
  const selectAllState = visibleSelected === 0 ? 'none' : visibleSelected === visibleSelectable.length ? 'all' : 'some'
  const copyFormats = useMemo(() => quickCopyOrder({ ...loadExportPrefs(), quickCopy }), [quickCopy])

  /** Resolves true when the action succeeded, so callers can clear their draft. */
  const run = useCallback((action: () => Promise<void>): Promise<boolean> => {
    setBusy(true)
    return Promise.resolve().then(action)
      .then(() => true)
      .catch((error: unknown) => {
        notifyError(shown(message(error), t))
        return false
      })
      .finally(() => { setBusy(false) })
  }, [notifyError, t])

  const reload = useCallback((): void => {
    if (vault?.path) setRevision(value => value + 1)
    else setVaultRevision(value => value + 1)
  }, [vault?.path])

  useEffect(() => {
    if (!subscribeVaultChange) return undefined
    return subscribeVaultChange(() => {
      loadVault()
        .then((value) => {
          setVault(value)
          setRevision(current => current + 1)
        })
        .catch(() => {
          // Keep current vault state; explicit user actions surface errors.
        })
    })
  }, [loadVault, subscribeVaultChange])

  const handleSelectVault = useCallback(async (input: { path?: string, followWorkspace?: boolean }): Promise<void> => {
    if (!selectVault) return
    await run(async () => {
      const next = await selectVault(input)
      setVault(next)
      const nextName = vaultDisplayName(next, workspaceCwd)
      if (nextName !== '') {
        notify(t('vaultSwitched', { name: nextName }))
      }
      setRevision(current => current + 1)
    })
  }, [notify, run, selectVault, t, workspaceCwd])

  /** Local echo of a tag change, so the picker's checkmark flips before the reload lands. */
  const patchTags = useCallback((refs: string[], name: string, add: boolean): void => {
    const set = new Set(refs)
    const lower = name.toLowerCase()
    setPapers(current => current.map((row) => {
      if (!set.has(row.openId)) return row
      const has = row.tags.some(tag => tag.name.toLowerCase() === lower)
      if (add === has) return row
      return { ...row, tags: add ? [...row.tags, { name }] : row.tags.filter(tag => tag.name.toLowerCase() !== lower) }
    }))
  }, [])

  const addTagFor = useCallback((ref: string, tag: string): Promise<boolean> => run(async () => {
    await addTag(ref, tag)
    patchTags([ref], tag, true)
    reload()
  }), [addTag, patchTags, reload, run])

  const removeTagFor = useCallback((ref: string, tag: string): Promise<boolean> => run(async () => {
    await removeTag(ref, tag)
    patchTags([ref], tag, false)
    reload()
  }), [patchTags, reload, removeTag, run])

  const updateCustomPropertyFor = useCallback((paper: PaperRow, propId: string, value: unknown): Promise<boolean> => run(async () => {
    const nextProps = { ...paper.customProperties, [propId]: value }
    await updatePaper({
      ref: paper.openId,
      ...(paper.revision !== '' ? { revision: paper.revision } : {}),
      customProperties: { [propId]: value },
    })
    setPapers(current => current.map(row =>
      row.openId === paper.openId ? { ...row, customProperties: nextProps } : row,
    ))
    reload()
  }), [reload, run, updatePaper])

  const savePaperMeta = useCallback((patch: PaperUpdatePatch): Promise<boolean> => run(async () => {
    await updatePaper(patch)
    notify(t('metaSaved'))
    reload()
  }), [notify, reload, run, t, updatePaper])

  const savePropertySchema = useCallback((nextList: CustomPropertyDef[]): Promise<boolean> => run(async () => {
    const saved = await saveProperties(nextList)
    setCustomProperties(saved.length > 0 || nextList.length === 0 ? saved : nextList)
    notify(t('propertySaved'))
    reload()
  }), [notify, reload, run, saveProperties, t])

  const deletePropertyColumn = useCallback((prop: CustomPropertyDef): void => {
    if (prop.source === 'cli') return
    if (!window.confirm(t('confirmDeleteProperty', { name: prop.name }))) return
    const nextList = customProperties.filter(item => item.id !== prop.id)
    void run(async () => {
      const saved = await saveProperties(nextList)
      setCustomProperties(saved.length > 0 || nextList.length === 0 ? saved : nextList)
      if (sortKey === customColumnKey(prop.id)) setSortKey('title')
      notify(t('propertyDeleted', { name: prop.name }))
      reload()
    })
  }, [customProperties, notify, reload, run, saveProperties, sortKey, t])

  const reportBatch = useCallback((total: number, failed: { error: string }[]): void => {
    if (failed.length === 0) notify(t('batchDone', { count: total }))
    else notifyError(t('batchFailed', { failed: failed.length, total, error: shown(failed[0].error, t) }))
  }, [notify, notifyError, t])

  const pushTrashUndo = useCallback((trashIds: string[], totalDeleted: number): void => {
    const validIds = trashIds.filter(id => id.trim() !== '')
    if (validIds.length === 0) return
    setUndoEntry({
      key: ++undoSeq.current,
      label: totalDeleted <= 1 ? t('movedToTrashOne') : t('movedToTrashMany', { count: totalDeleted }),
      trashIds: validIds,
      createdAt: Date.now(),
      durationMs: 10_000,
    })
  }, [t])

  const handleUndoTrash = useCallback((entry: UndoEntry): void => {
    setUndoEntry(null)
    void run(async () => {
      for (const id of entry.trashIds) {
        await restoreTrash(id)
      }
      notify(t('restoredFromTrash'))
      reload()
    })
  }, [notify, reload, restoreTrash, run, t])

  const updatePaths = useCallback((changes: Map<string, string | null>) => {
    reading.change(tabs => remapPapers(tabs, changes))
    setSelected(current => new Set([...current].flatMap(id => changes.has(id) ? changes.get(id) ?? [] : id)))
    if (anchor.current && changes.has(anchor.current)) anchor.current = changes.get(anchor.current) ?? null
  }, [reading.change])

  const moveIntoFolder = useCallback(async (refs: string[], folder: string) => {
    await movePapers(refs, folder)
    updatePaths(new Map(refs.map(ref => [ref, folder + '/' + ref.split('/').pop()])))
  }, [movePapers, updatePaths])

  const handleMovePapers = useCallback((refs: string[], targetFolder: string): void => {
    const uniqueRefs = [...new Set(refs.filter(Boolean))]
    if (uniqueRefs.length === 0) return
    void run(async () => {
      await moveIntoFolder(uniqueRefs, targetFolder)
      const folderDisplay = targetFolder === 'papers' ? t('libraryRoot') : targetFolder.replace(/^papers\//, '')
      notify(t('movedToFolder', { count: uniqueRefs.length, folder: folderDisplay }))
      reload()
    })
  }, [moveIntoFolder, notify, reload, run, t])

  const handleDeleteFolder = useCallback((path: string, folderName: string): void => {
    if (!window.confirm(t('confirmDeleteFolder', { name: folderName }))) return
    void run(async () => {
      await deleteFolder(path)
      if (filter.folder !== null && (filter.folder.toLowerCase() === path.toLowerCase() || filter.folder.toLowerCase().startsWith(`${path.toLowerCase()}/`))) {
        setFilter(prev => ({ ...prev, folder: null }))
      }
      notify(t('folderDeleted', { name: folderName }))
      reload()
    })
  }, [deleteFolder, filter.folder, notify, reload, run, t])

  const handleImportPdfBatch = useCallback((files: PdfImportFile[]): Promise<boolean> => run(async () => {
    if (files.length === 0) return
    const targetFolder = filter.folder ?? 'papers'
    const count = await importPdfs(files, targetFolder)
    notify(t('pdfImported', { count }))
    reload()
  }), [filter.folder, importPdfs, notify, reload, run, t])

  const copyCitation = useCallback((rows: PaperRow[], format: QuickCopyFormat): void => {
    const paths = rows.map(row => row.openId).filter(Boolean)
    if (paths.length === 0) return
    setQuickCopy(saveExportPrefs({ quickCopy: format }).quickCopy)
    void run(async () => {
      const result = await exportPapers(quickCopyRequest(format, paths))
      const content = result.content.trim()
      if (content === '') throw new Error(t('citationUnavailable'))
      await copyText(content)
      notify(t('citationCopied', { format: formatLabel(format) }))
    })
  }, [copyText, exportPapers, notify, run, t])

  const sendToChat = useCallback((rows: PaperRow[]): void => {
    if (rows.length === 0) return
    void run(async () => {
      await addToChat(chatContextText(rows))
      notify(t('addedToChat', { count: rows.length }))
    })
  }, [addToChat, notify, run, t])

  const openFor = useCallback((ref: string): void => {
    if (!openPaper(ref)) notifyError(t('pdfDisabled'))
  }, [notifyError, openPaper, t])

  const select = useCallback((paper: PaperRow, value: boolean, shift: boolean): void => {
    if (paper.openId === '') return
    const rows = filteredRef.current
    // Capture before React queues the updater. The next click can move the anchor.
    const previous = anchor.current
    setSelected((current) => {
      const next = new Set(current)
      const from = shift && previous !== null ? rows.findIndex(row => row.openId === previous) : -1
      const to = rows.findIndex(row => row.openId === paper.openId)
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from]
        for (const row of rows.slice(start, end + 1)) {
          if (row.openId === '') continue
          if (value) next.add(row.openId)
          else next.delete(row.openId)
        }
      } else if (value) next.add(paper.openId)
      else next.delete(paper.openId)
      return next
    })
    if (!shift || previous === null) anchor.current = paper.openId
  }, [])

  const selectedRef = useRef(selected)
  selectedRef.current = selected

  const downloadPdf = useCallback(async (ref: string) => {
    const outcome = await download(ref)
    if (outcome && !outcome.ok) throw new Error(outcome.message || t('downloadUnavailable'))
    reload()
  }, [download, reload, t])

  const rowActions = useMemo<RowActions>(() => ({
    onOpen: openFor,
    onOpenNotes(paper) {
      const path = paper.notesPath !== '' ? paper.notesPath : `${paper.openId}/NOTES.md`
      if (!openNote(path)) openFor(paper.openId)
    },
    onDownload(ref) {
      void run(async () => {
        await downloadPdf(ref)
        notify(t('downloadStarted'))
      })
    },
    onDelete(ref) {
      void run(async () => {
        const trashId = await deletePaper(ref)
        updatePaths(new Map([[ref, null]]))
        pushTrashUndo(trashId ? [trashId] : [], 1)
        reload()
      })
    },
    onSetRead(paper, read) {
      void run(async () => {
        await setRead(paper.openId, read, paper.revision)
        setPapers(current => current.map(row => row.openId === paper.openId ? { ...row, isRead: read } : row))
        reload()
      })
    },
    onCopyCitation(paper, format) { copyCitation([paper], format) },
    onExport(paper) { setExportState({ selection: [paper.openId], initial: 'selection' }) },
    onAddToChat(paper) { sendToChat([paper]) },
    onSelect: select,
    onEditMeta(paper) { setEditingPaper(paper) },
    onMoveToFolder: handleMovePapers,
    onNewFolderForMove(refs) {
      setPendingMoveRefs(refs)
      setFolderDraft({ kind: 'create', parentFolder: filter.folder })
    },
    onOpenRelations(paper) { setRelationsPaper(paper) },
    onReanalyze(paper) {
      void run(async () => {
        await analyzePaper(paper.openId)
        notify(t('reanalyzeDone'))
        reload()
      })
    },
    dragRefsFor(paper) {
      if (paper.openId === '') return []
      const cur = selectedRef.current
      return cur.has(paper.openId) ? [...cur] : [paper.openId]
    },
  }), [
    analyzePaper,
    copyCitation,
    deletePaper,
    downloadPdf,
    filter.folder,
    handleMovePapers,
    notify,
    openFor,
    openNote,
    pushTrashUndo,
    reload,
    run,
    select,
    sendToChat,
    updatePaths,
    setRead,
    t,
  ])

  const ctx = useMemo<CellCtx>(() => ({
    t,
    busy,
    vaultTags: tags,
    venueMetricPrefs,
    onAddTag: addTagFor,
    onRemoveTag: removeTagFor,
    onUpdateCustomProperty: updateCustomPropertyFor,
  }), [addTagFor, busy, removeTagFor, t, tags, updateCustomPropertyFor, venueMetricPrefs])

  const batchTagState = useCallback((name: string): TagState => {
    const lower = name.toLowerCase()
    const count = selectedRows.filter(row => row.tags.some(tag => tag.name.toLowerCase() === lower)).length
    return count === 0 ? 'none' : count === selectedRows.length ? 'all' : 'some'
  }, [selectedRows])

  const batchToggleTag = useCallback((name: string, add: boolean): Promise<boolean> => run(async () => {
    const lower = name.toLowerCase()
    const targets = selectedRows.filter(row => row.tags.some(tag => tag.name.toLowerCase() === lower) !== add)
    const outcome = await runBatch(targets, row => add ? addTag(row.openId, name) : removeTag(row.openId, name))
    patchTags(outcome.done.map(row => row.openId), name, add)
    reload()
    if (outcome.failed.length !== 0) reportBatch(targets.length, outcome.failed)
  }), [addTag, patchTags, reload, removeTag, reportBatch, run, selectedRows])

  const batchSetRead = useCallback((read: boolean): void => {
    void run(async () => {
      const targets = selectedRows.filter(row => row.isRead !== read)
      const outcome = await runBatch(targets, row => setRead(row.openId, read, row.revision))
      const done = new Set(outcome.done.map(row => row.openId))
      setPapers(current => current.map(row => done.has(row.openId) ? { ...row, isRead: read } : row))
      reload()
      reportBatch(targets.length, outcome.failed)
    })
  }, [reload, reportBatch, run, selectedRows, setRead])

  const batchDelete = useCallback((): void => {
    if (selectedRows.length === 0 || !window.confirm(t('confirmBatchDelete', { count: selectedRows.length }))) return
    void run(async () => {
      const trashIds: string[] = []
      const outcome = await runBatch(selectedRows, async (row) => {
        const trashId = await deletePaper(row.openId)
        if (trashId) trashIds.push(trashId)
      }, 2)
      updatePaths(new Map(outcome.done.map(row => [row.openId, null])))
      if (trashIds.length > 0) pushTrashUndo(trashIds, outcome.done.length)
      reload()
      if (outcome.failed.length !== 0) reportBatch(selectedRows.length, outcome.failed)
    })
  }, [deletePaper, pushTrashUndo, reload, reportBatch, run, selectedRows, t, updatePaths])

  const onSort = (key: ColumnKey): void => {
    if (key === sortKey) {
      setSortDir(dir => dir === 'asc' ? 'desc' : 'asc')
      return
    }
    setSortKey(key)
    setSortDir(defaultSortDir(key))
  }

  const handleResizeColumn = useCallback((key: ColumnKey, widthRem: number, commit: boolean): void => {
    setColumnWidths((prev) => {
      const next = { ...prev, [key]: widthRem }
      if (commit) saveColumnWidths(next)
      return next
    })
  }, [])

  const handleResetColumn = useCallback((key: ColumnKey): void => {
    setColumnWidths((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      saveColumnWidths(next)
      return next
    })
  }, [])

  const handleResetAllColumns = useCallback((): void => {
    setColumnWidths({})
    saveColumnWidths({})
  }, [])

  const openExport = useCallback((): void => {
    setExportState({
      selection: selectedRows.map(row => row.openId),
      initial: selectedRows.length !== 0 ? 'selection' : filter.folder !== null ? 'folder' : 'all',
    })
  }, [filter.folder, selectedRows])

  const columnSettings = (
    <LibraryColumnSettingsPopover
      t={t}
      busy={busy || loading}
      customProperties={customProperties}
      onOpenCreateProperty={() => { setPropertyDraft({ mode: 'create' }) }}
      onOpenEditProperty={(property) => { setPropertyDraft({ mode: 'edit', property }) }}
      onDeleteProperty={deletePropertyColumn}
      venueMetricPrefs={venueMetricPrefs}
      onChangeVenueMetricPrefs={(next) => { setVenueMetricPrefs(saveVenueMetricPrefs(next)) }}
      hasCustomWidths={Object.keys(columnWidths).length > 0}
      onResetColumnWidths={handleResetAllColumns}
    />
  )

  const actions = (
    <LibraryActions
      commands={commands}
      hasVault={Boolean(vault?.path)}
      t={t}
      busy={busy || loading}
      onReload={reload}
      onImport={text => run(async () => {
        await importId(text)
        notify(t('importDone', { name: text }))
        reload()
      })}
      onDiscover={keyword => run(async () => { setFound({ keyword, items: await discover(keyword) }) })}
      onSearchOnline={searchOnline && ((keyword, scope) => run(async () => {
        const result = await searchOnline(keyword, scope)
        setFound({ keyword, items: result.items, sourceLabel: t(result.fallback ? 'searchFallbackArxiv' : 'searchModeMulti') })
      }))}
      onImportBib={file => run(async () => {
        await importBib(await file.text())
        notify(t('bibImported'))
        reload()
      })}
      onImportPdfs={handleImportPdfBatch}
      onExport={openExport}
      onOpenTrash={() => { setTrashOpen(true) }}
    />
  )

  const dropFolderLabel = filter.folder === null ? t('libraryRoot') : filter.folder.replace(/^papers\//, '')
  const isEmptyView = viewMode === 'card'
    ? (cardPapers.length === 0 && cardChildFolders.length === 0)
    : filtered.length === 0

  const toggleSelectAll = (value: boolean): void => {
    setSelected((current) => {
      const next = new Set(current)
      for (const row of visibleSelectable) {
        if (value) next.add(row.openId)
        else next.delete(row.openId)
      }
      return next
    })
  }

  const navigation = (
    <LibraryNavigation
      t={t} papers={papers} folders={folders} tags={tags} filter={filter} busy={busy || loading || !vault?.path}
      onChange={patch => setFilter(current => ({ ...current, ...patch }))}
      onMove={handleMovePapers}
      onNew={() => setFolderDraft({ kind: 'create', parentFolder: filter.folder })}
      onRename={folder => setFolderDraft({ kind: 'rename', path: folder.path, name: folder.name })}
      onDelete={folder => handleDeleteFolder(folder.path, folder.name)}
      onTrash={() => setTrashOpen(true)}
    />
  )
  const showNav = !compact && !collapsed && Boolean(vault?.path) && papers.length + folders.length > 0
  const count = active ? t('filteredCount', { count: filtered.length, total: papers.length }) : t('paperCount', { count: papers.length })
  const catalog = (
    <LibraryPdfDropSurface
      t={t}
      folderLabel={dropFolderLabel}
      disabled={busy || !vault?.path}
      onImportPdfs={async (pdfs) => { await handleImportPdfBatch(pdfs) }}
      onImportBibs={async (bibs) => {
        await run(async () => {
          for (const content of bibs) await importBib(content)
          notify(t('bibImported'))
          reload()
        })
      }}
      className='agentero-library agentero-surface flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground'
    >
      <div className="desk-body" ref={container}>
        {showNav && navigation}
        <div className="desk-catalog">
          <LibraryFilters
            t={t} surface={surface} filter={filter} active={active} viewMode={viewMode} count={count}
            showNav={showNav}
            onToggleNav={() => setCollapsed(value => !value)}
            compactNav={compact || (!papers.length && !folders.length) || !vault?.path ? navigation : undefined}
            searchQuery={viewMode === 'graph' ? graphSearchQuery : filter.query}
            onOpenFirst={viewMode !== 'graph' && visibleSelectable.length && !found
              ? () => openFor(visibleSelectable[0]!.openId) : undefined}
            onSearchChange={query => {
              if (viewMode === 'graph') setGraphSearchQuery(query)
              else setFilter(current => ({ ...current, query }))
            }}
            onChangeViewMode={next => setViewMode(saveViewMode(next))}
            onChange={patch => setFilter(current => ({ ...current, ...patch }))}
            onClear={() => { setFilter(EMPTY_FILTER); setGraphSearchQuery('') }}
            actions={actions}
            vaultSwitcher={surface === 'sidebar' ? (
              <VaultSwitcher t={t} vault={vault} workspaceCwd={workspaceCwd} busy={busy || loading} compact
                onSelectVault={selectVault ? handleSelectVault : undefined} />
            ) : null}
          />
          {found === null ? null : (
            <DiscoverResults
              key={found.keyword}
              t={t}
              keyword={found.keyword}
              sourceLabel={found.sourceLabel}
              items={found.items}
              onClose={() => { setFound(null) }}
              onImport={item => run(async () => {
                await importId(item.id)
                notify(t('importDone', { name: item.title }))
                reload()
              })}
            />
          )}

          {/* Sorting and selection remain available in card mode. */}
          {viewMode === 'card' ? (
            <div className='flex shrink-0 items-center gap-2 border-b border-border/40 bg-background/75 px-3 py-1.5 text-xs'>
              <SelectBox
                checked={selectAllState === 'all'}
                indeterminate={selectAllState === 'some'}
                label={t(selectAllState === 'all' ? 'clearSelection' : 'selectAll')}
                disabled={visibleSelectable.length === 0}
                onChange={(checked) => { toggleSelectAll(checked) }}
              />
              <div className='flex-1' />
              <div className='flex items-center gap-1'>
                {(['title', 'year', 'venue'] as BuiltinColumnKey[]).map((key) => {
                  const activeSort = sortKey === key
                  return (
                    <button
                      key={key}
                      type='button'
                      onClick={() => { onSort(key) }}
                      className={cn(
                        controlReset,
                        'inline-flex h-6 cursor-pointer items-center gap-0.5 rounded px-1.5 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                        activeSort && 'bg-muted/70 font-medium text-foreground',
                      )}
                    >
                      <span>{t(COLUMN_META[key].labelKey)}</span>
                      <SortIcon active={activeSort} dir={sortDir} />
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          <div className='relative flex min-h-0 min-w-0 flex-1 flex-col'>
            {viewMode === 'graph' ? (
              vault !== null && vault.path === '' ? (
                <div className='flex flex-1 flex-col items-center justify-center gap-2 px-6 py-12 text-center text-sm text-muted-foreground' role='status'>
                  {vault.workspaceInitError !== undefined && vault.workspaceInitError.trim() !== '' ? (
                    <>
                      <span className='font-medium text-foreground'>{t('workspaceInitTitle')}</span>
                      <span className='max-w-md text-xs text-muted-foreground'>
                        {t(isCliMissingError(vault.workspaceInitError) ? 'workspaceInitHint' : 'workspaceInitGenericHint')}
                      </span>
                      <span className='max-w-md text-xs text-muted-foreground/80'>{vault.workspaceInitError.trim()}</span>
                      <Button variant='ghost' size='sm' disabled={loading} onClick={reload}>{t('refresh')}</Button>
                    </>
                  ) : (vault.workspacePath ?? workspaceCwd).trim() === '' ? (
                    <>
                      <span className='font-medium text-foreground'>{t('workspaceSelectTitle')}</span>
                      <span className='max-w-md text-xs text-muted-foreground'>{t('workspaceSelectHint')}</span>
                      <Button variant='ghost' size='sm' disabled={loading} onClick={reload}>{t('refresh')}</Button>
                    </>
                  ) : (
                    <>
                      <span>{t('vaultMissing')}</span>
                      <Button variant='ghost' size='sm' disabled={loading} onClick={reload}>{t('refresh')}</Button>
                    </>
                  )}
                </div>
              ) : (
                <LibraryGraphView
                  t={t}
                  hasVault={vault === null ? true : vault.path !== ''}
                  vaultPath={vault?.path ?? ''}
                  papers={papers}
                  filtered={filtered}
                  filterActive={active}
                  compact={surface !== 'main'}
                  loadGraph={loadGraph}
                  loadThumbnail={loadThumbnail}
                  translateText={translateText}
                  openPaper={openPaper}
                  openNote={openNote}
                  importId={importId}
                  notify={notify}
                  notifyError={notifyError}
                  reloadTrigger={revision}
                  onPapersChanged={reload}
                  externalSearchQuery={graphSearchQuery}
                  onExternalSearchQueryChange={setGraphSearchQuery}
                />
              )
            ) : (
              <div data-library-scroll className='relative min-h-0 min-w-0 flex-1 overflow-auto' aria-busy={loading || busy}>
                {isEmptyView ? null : viewMode === 'table' ? (
                  <table data-default-columns={customProperties.length === 0 && !Object.keys(columnWidths).length || undefined}
                    className='w-full min-w-[54rem] table-fixed border-collapse text-left text-sm' aria-multiselectable>
                    <colgroup>
                      <col style={{ width: '2rem' }} />
                      {COLUMN_ORDER.map((key) => {
                        const width = columnWidths[key] ?? defaultColumnWidthRem(key)
                        return <col key={key} style={width !== undefined ? { width: `${width}rem` } : undefined} />
                      })}
                      {customProperties.map((prop) => {
                        const key = customColumnKey(prop.id)
                        const width = columnWidths[key] ?? defaultColumnWidthRem(key)
                        return <col key={key} style={{ width: `${width ?? 8}rem` }} />
                      })}
                      <col style={{ width: '6rem' }} />
                    </colgroup>
                    <LibraryTableHeader
                      t={t}
                      sortKey={sortKey}
                      sortDir={sortDir}
                      onSort={onSort}
                      customProperties={customProperties}
                      onResizeColumn={handleResizeColumn}
                      onResetColumn={handleResetColumn}
                      selection={selectAllState}
                      canSelect={visibleSelectable.length !== 0}
                      onSelectAll={toggleSelectAll}
                      columnSettings={columnSettings}
                    />
                    <tbody>
                      {filtered.map(paper => (
                        <LibraryPaperRow
                          key={paper.key}
                          paper={paper}
                          ctx={ctx}
                          busy={busy || loading}
                          selected={selected.has(paper.openId)}
                          folders={folders}
                          customProperties={customProperties}
                          copyFormats={copyFormats}
                          actions={rowActions}
                        />
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <LibraryCardView
                    t={t}
                    papers={cardPapers}
                    allPapers={papers}
                    folders={folders}
                    childFolders={cardChildFolders}
                    selected={selected}
                    busy={busy || loading}
                    copyFormats={copyFormats}
                    workspaceKey={vault?.path || workspaceCwd}
                    loadThumbnail={loadThumbnail}
                    actions={rowActions}
                    onNavigateFolder={(folderPath) => { setFilter(prev => ({ ...prev, folder: folderPath })) }}
                    onRenameFolder={(folder) => { setFolderDraft({ kind: 'rename', path: folder.path, name: folder.name }) }}
                    onDeleteFolder={(folder) => { handleDeleteFolder(folder.path, folder.name) }}
                  />
                )}

                {!isEmptyView ? null : (
                  <div className='desk-empty sticky left-0 flex min-h-48 flex-col items-center justify-center gap-2 px-6 py-12 text-center text-sm text-muted-foreground' role='status'>
                    {!loaded ? (
                      <span>{t('loading')}</span>
                    ) : vault !== null && vault.path === '' ? (
                      vault.workspaceInitError !== undefined && vault.workspaceInitError.trim() !== '' ? (
                        <>
                          <span className='font-medium text-foreground'>{t('workspaceInitTitle')}</span>
                          <span className='max-w-md text-xs text-muted-foreground'>
                            {t(isCliMissingError(vault.workspaceInitError) ? 'workspaceInitHint' : 'workspaceInitGenericHint')}
                          </span>
                          <span className='max-w-md text-xs text-muted-foreground/80'>{vault.workspaceInitError.trim()}</span>
                          <Button variant='ghost' size='sm' disabled={loading} onClick={reload}>{t('refresh')}</Button>
                        </>
                      ) : (vault.workspacePath ?? workspaceCwd).trim() === '' ? (
                        <>
                          <span className='font-medium text-foreground'>{t('workspaceSelectTitle')}</span>
                          <span className='max-w-md text-xs text-muted-foreground'>{t('workspaceSelectHint')}</span>
                          <Button variant='ghost' size='sm' disabled={loading} onClick={reload}>{t('refresh')}</Button>
                        </>
                      ) : (
                        <>
                          <span>{t('vaultMissing')}</span>
                          <Button variant='ghost' size='sm' disabled={loading} onClick={reload}>{t('refresh')}</Button>
                        </>
                      )
                    ) : loadError ? (
                      <><span>{loadError}</span><Button variant="ghost" size="sm" onClick={reload}>{t('refresh')}</Button></>
                    ) : !papers.length && !active ? (
                      <>
                        <div className="desk-empty-icon"><LibraryBig /></div>
                        <strong>{t('startLibrary')}</strong>
                        <span>{t('dropToStart')}</span>
                        <div className="desk-files">
                          <button type="button" disabled={busy} onClick={() => commands.current?.importPdf()}><FileUp />{t('importPdf')}</button>
                          <button type="button" disabled={busy} onClick={() => commands.current?.open('import')}>DOI / arXiv</button>
                          <button type="button" disabled={busy} onClick={() => commands.current?.open('discover')}><Compass />{t('discoverAction')}</button>
                        </div>
                      </>
                    ) : (
                      <>
                        <SearchX className="size-6" />
                        <strong>{t('noMatches')}</strong>
                        {filter.query.trim() && (
                          <Button size="sm" variant="secondary" disabled={busy} onClick={() => commands.current?.open('discover', filter.query.trim())}>
                            {t('searchInstead', { query: filter.query.trim() })}
                          </Button>
                        )}
                        <Button variant="ghost" size="sm" onClick={() => setFilter(EMPTY_FILTER)}>{t('clearFilters')}</Button>
                      </>
                    )}
                  </div>
                )}

                {selected.size === 0 && undoEntry === null ? null : <div className='h-16' aria-hidden />}
              </div>
            )}

            <LibraryUndoBar
              t={t}
              entry={undoEntry}
              busy={busy}
              raised={viewMode !== 'graph' && selectedRows.length > 0}
              onUndo={handleUndoTrash}
              onDismiss={() => { setUndoEntry(null) }}
            />

            <LibrarySelectionBar
              t={t}
              count={viewMode === 'graph' ? 0 : selectedRows.length}
              busy={busy}
              copyLabel={`${t('copyCitation')} · ${formatLabel(quickCopy)}`}
              vaultTags={tags}
              folders={folders}
              tagStateOf={batchTagState}
              onToggleTag={batchToggleTag}
              onMoveToFolder={(targetFolder) => { handleMovePapers(selectedRows.map(r => r.openId), targetFolder) }}
              onNewFolderForMove={() => {
                setPendingMoveRefs(selectedRows.map(r => r.openId))
                setFolderDraft({ kind: 'create', parentFolder: filter.folder })
              }}
              onCompare={() => setComparing(true)}
              onAddToChat={() => { sendToChat(selectedRows) }}
              onCopyCitations={() => { copyCitation(selectedRows, quickCopy) }}
              onExport={openExport}
              onSetRead={batchSetRead}
              onDelete={batchDelete}
              onClear={() => { setSelected(new Set()) }}
            />
          </div>

        </div>
      </div>

      {comparing && selectedRows.length > 1 && (
        <PaperComparison t={t} papers={selectedRows} actions={rowActions} copyText={copyText}
          onClose={() => setComparing(false)} />
      )}

      <ExportDialog
        t={t}
        state={exportState}
        onClose={() => { setExportState(null) }}
        papers={papers}
        viewPaths={active ? filtered.map(row => row.openId).filter(Boolean) : null}
        folder={filter.folder}
        exportPapers={exportPapers}
        copyText={copyText}
        notify={notify}
        onLocate={(path) => {
          setExportState(null)
          openFor(path)
        }}
      />

      <EditPaperMetaDialog
        t={t}
        paper={editingPaper}
        customProperties={customProperties}
        onClose={() => { setEditingPaper(null) }}
        onSave={savePaperMeta}
      />

      <CustomPropertyDialog
        t={t}
        draft={propertyDraft}
        existingProperties={customProperties}
        onClose={() => { setPropertyDraft(null) }}
        onSave={savePropertySchema}
      />

      <LibraryFolderNameDialog
        t={t}
        draft={folderDraft}
        onClose={() => {
          setFolderDraft(null)
          setPendingMoveRefs(null)
        }}
        notifyError={notifyError}
        onCreate={(path, name) => run(async () => {
          await createFolder(path)
          setMeta(prev => ({
            ...prev,
            folders: prev.folders.includes(path) ? prev.folders : [...prev.folders, path],
          }))
          if (pendingMoveRefs !== null && pendingMoveRefs.length > 0) {
            await moveIntoFolder(pendingMoveRefs, path)
            notify(t('movedToFolder', { count: pendingMoveRefs.length, folder: name }))
            setPendingMoveRefs(null)
          } else {
            notify(t('folderCreated', { name }))
          }
          reload()
        })}
        onRename={(oldPath, newPath, newName) => run(async () => {
          await renameFolder(oldPath, newPath)
          const affected = papers.filter(row => row.openId.startsWith(oldPath + '/'))
          updatePaths(new Map(affected.map(row => [row.openId, newPath + row.openId.slice(oldPath.length)])))
          if (filter.folder !== null) {
            const lowerOld = oldPath.toLowerCase()
            const lowerCur = filter.folder.toLowerCase()
            if (lowerCur === lowerOld) {
              setFilter(prev => ({ ...prev, folder: newPath }))
            } else if (lowerCur.startsWith(`${lowerOld}/`)) {
              setFilter(prev => ({ ...prev, folder: `${newPath}${filter.folder!.slice(oldPath.length)}` }))
            }
          }
          notify(t('folderRenamed', { name: newName }))
          reload()
        })}
      />

      <LibraryTrashDialog
        t={t}
        open={trashOpen}
        onClose={() => { setTrashOpen(false) }}
        loadTrash={loadTrash}
        onRestore={id => run(async () => {
          await restoreTrash(id)
          notify(t('restoredFromTrash'))
          reload()
        })}
        onPurge={id => run(async () => {
          await purgeTrash(id)
          notify(t('purgedFromTrash'))
        })}
      />

      <CitingScanDialog
        t={t}
        paper={relationsPaper}
        vaultPapers={papers}
        onClose={() => { setRelationsPaper(null) }}
        loadRelations={loadRelations}
        onImportOne={(identifier, title) => run(async () => {
          await importId(identifier)
          notify(t('importDone', { name: title || identifier }))
          reload()
        })}
        onOpenPaper={openFor}
      />
    </LibraryPdfDropSurface>
  )
  if (!research) return catalog
  return (
    <ResearchWorkspace {...reading} {...research} t={t} byId={byId} activeSession={getActiveSession?.() ?? ''}
      downloadPdf={downloadPdf} openInChat={openInChat} notifyError={notifyError} ready={Boolean(vault?.path)}
      vaultSwitcher={<VaultSwitcher variant="title" t={t} vault={vault} workspaceCwd={workspaceCwd}
        busy={busy || loading} onSelectVault={selectVault ? handleSelectVault : undefined} />}
    >
      {catalog}
    </ResearchWorkspace>
  )
}

export function LibraryMainPanel(
  props: PropsRuntime<'main'> & PropsLocale<'agentero.library'> & LibraryFace & ResearchSlots & { getActiveSession(): string },
): ReactNode {
  return <LibraryPanel {...props} research={props} surface='main' />
}
