import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ReactNode } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from './button'
import { DiscoverResults } from './discover-results'
import { ExportDialog, type ExportDialogState } from './export-dialog'
import { LibraryActions } from './library-actions'
import { sortValue, type CellCtx, type ColumnKey, type SortDir } from './library-columns'
import { LibraryFilters } from './library-filters'
import { LibraryPaperRow, type RowActions } from './library-paper-row'
import { LibrarySelectionBar } from './library-selection-bar'
import { LibraryTableHeader } from './library-table-header'
import {
  chatContextText,
  EMPTY_FILTER,
  filterActive,
  filterPapers,
  formatLabel,
  libraryFolders,
  libraryMetaFrom,
  loadExportPrefs,
  papersFrom,
  quickCopyOrder,
  quickCopyRequest,
  runBatch,
  saveExportPrefs,
  shown,
  vaultTags as collectTags,
  type DiscoverItem,
  type LibraryFace,
  type LibraryFilter,
  type LibraryMeta,
  type PaperRow,
  type QuickCopyFormat,
  type VaultInfo,
} from './papers'
import type { TagState } from './tag-composer'

type LibraryPanelProps =
  PropsRuntime<'sidebar.right.pane.tab'> &
  PropsLocale<'agentero.library'> &
  LibraryFace

function compareRows(a: PaperRow, b: PaperRow, key: ColumnKey, dir: SortDir): number {
  let cmp = sortValue(a, key).localeCompare(sortValue(b, key), undefined, {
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

export function LibraryPanel({
  t,
  loadPapers,
  openPaper,
  openNote,
  importId,
  importBib,
  exportPapers,
  discover,
  addTag,
  removeTag,
  deletePaper,
  download,
  setRead,
  addToChat,
  copyText,
  notify,
  notifyError,
  loadVault,
}: LibraryPanelProps): ReactNode {
  const [vault, setVault] = useState<VaultInfo | null>(null)
  // Keep the mounted table and its scroll position during background reloads.
  const [papers, setPapers] = useState<PaperRow[]>([])
  const [meta, setMeta] = useState<LibraryMeta>({ folders: [], allTags: [] })
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [filter, setFilter] = useState<LibraryFilter>(EMPTY_FILTER)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<{ keyword: string, items: DiscoverItem[] } | null>(null)
  const [sortKey, setSortKey] = useState<ColumnKey>('title')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [exportState, setExportState] = useState<ExportDialogState | null>(null)
  const [quickCopy, setQuickCopy] = useState<QuickCopyFormat>(() => loadExportPrefs().quickCopy)
  const anchor = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false
    loadVault().then((value) => { if (!cancelled) setVault(value) })
      .catch((error: unknown) => {
        if (cancelled) return
        notifyError(shown(message(error), t))
        setVault({ path: '', name: '', scope: '', recentVaults: [], canPick: false })
      })
    return () => { cancelled = true }
  }, [loadVault, notifyError, t])

  useEffect(() => {
    if (vault === null) return
    if (vault.path === '') {
      setLoaded(true)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    loadPapers()
      .then((body) => {
        if (cancelled) return
        const rows = papersFrom(body)
        setPapers(rows)
        setMeta(libraryMetaFrom(body))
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
  }, [loadPapers, notifyError, revision, t, vault])

  const filtered = useMemo(() => {
    const copy = filterPapers(papers, filter)
    copy.sort((a, b) => compareRows(a, b, sortKey, sortDir))
    return copy
  }, [papers, filter, sortKey, sortDir])
  // Row handlers read the current order without changing identity on every keystroke.
  const filteredRef = useRef(filtered)
  filteredRef.current = filtered
  const folders = useMemo(() => libraryFolders(papers, meta.folders), [meta.folders, papers])
  const tags = useMemo(() => collectTags(papers, meta.allTags), [meta.allTags, papers])
  const active = filterActive(filter)
  const byId = useMemo(() => new Map(papers.map(paper => [paper.openId, paper])), [papers])
  const selectedRows = useMemo(() => [...selected].map(id => byId.get(id)).filter((row): row is PaperRow => row !== undefined), [byId, selected])
  const visibleSelectable = filtered.filter(paper => paper.openId !== '')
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

  const reload = useCallback((): void => { setRevision(value => value + 1) }, [])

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

  const reportBatch = useCallback((total: number, failed: { error: string }[]): void => {
    if (failed.length === 0) notify(t('batchDone', { count: total }))
    else notifyError(t('batchFailed', { failed: failed.length, total, error: shown(failed[0].error, t) }))
  }, [notify, notifyError, t])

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
    setSelected((current) => {
      const next = new Set(current)
      const from = shift && anchor.current !== null ? rows.findIndex(row => row.openId === anchor.current) : -1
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
    anchor.current = paper.openId
  }, [])

  const rowActions = useMemo<RowActions>(() => ({
    onOpen: openFor,
    onOpenNotes(paper) {
      const path = paper.notesPath !== '' ? paper.notesPath : `${paper.openId}/NOTES.md`
      // Paper notes also live in the PDF tab's side rail, so opening the paper is the fallback.
      if (!openNote(path)) openFor(paper.openId)
    },
    onDownload(ref) {
      void run(async () => {
        await download(ref)
        notify(t('downloadStarted'))
        reload()
      })
    },
    onDelete(ref) {
      void run(async () => {
        await deletePaper(ref)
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
  }), [copyCitation, deletePaper, download, notify, openFor, openNote, reload, run, select, sendToChat, setRead, t])

  const ctx = useMemo<CellCtx>(() => ({
    t,
    busy,
    vaultTags: tags,
    onAddTag: addTagFor,
    onRemoveTag: removeTagFor,
  }), [addTagFor, busy, removeTagFor, t, tags])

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
      const outcome = await runBatch(selectedRows, row => deletePaper(row.openId), 2)
      setSelected(new Set(outcome.failed.map(({ item }) => item.openId)))
      reload()
      reportBatch(selectedRows.length, outcome.failed)
    })
  }, [deletePaper, reload, reportBatch, run, selectedRows, t])

  const onSort = (key: ColumnKey): void => {
    if (key === sortKey) {
      setSortDir(dir => dir === 'asc' ? 'desc' : 'asc')
      return
    }
    setSortKey(key)
    setSortDir(defaultSortDir(key))
  }

  const openExport = useCallback((): void => {
    setExportState({
      selection: selectedRows.map(row => row.openId),
      initial: selectedRows.length !== 0 ? 'selection' : filter.folder !== null ? 'folder' : 'all',
    })
  }, [filter.folder, selectedRows])

  const actions = <LibraryActions
    t={t}
    busy={busy || loading}
    onReload={reload}
    onImport={text => run(async () => {
      await importId(text)
      notify(t('importDone', { name: text }))
      reload()
    })}
    onDiscover={keyword => run(async () => { setFound({ keyword, items: await discover(keyword) }) })}
    onImportBib={file => run(async () => {
      await importBib(await file.text())
      notify(t('bibImported'))
      reload()
    })}
    onExport={openExport}
  />

  return (
    <div className='agentero-library agentero-surface flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground'>
      {found === null ? null : (
        <DiscoverResults
          key={found.keyword}
          t={t}
          keyword={found.keyword}
          items={found.items}
          onClose={() => { setFound(null) }}
          onImport={item => run(async () => {
            await importId(item.id)
            notify(t('importDone', { name: item.title }))
            reload()
          })}
        />
      )}
      <LibraryFilters
        t={t}
        filter={filter}
        folders={folders}
        tags={tags}
        total={papers.length}
        active={active}
        onChange={(patch) => { setFilter(current => ({ ...current, ...patch })) }}
        onClear={() => { setFilter(EMPTY_FILTER) }}
      />
      <div className='relative flex min-h-0 min-w-0 flex-1 flex-col'>
      <div data-library-scroll className='relative min-h-0 min-w-0 flex-1 overflow-auto' aria-busy={loading || busy}>
        <table className='w-full min-w-[44rem] table-fixed border-collapse text-left text-sm' aria-multiselectable>
          <colgroup>
            <col style={{ width: '2rem' }} />
            <col />
            <col style={{ width: '18%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '4.5rem' }} />
            <col style={{ width: '18%' }} />
            <col style={{ width: '4.5rem' }} />
          </colgroup>
          <LibraryTableHeader
            t={t}
            sortKey={sortKey}
            sortDir={sortDir}
            onSort={onSort}
            inputValue={filter.query}
            onInputChange={(query) => { setFilter(current => ({ ...current, query })) }}
            selection={selectAllState}
            canSelect={visibleSelectable.length !== 0}
            onSelectAll={(value) => {
              setSelected((current) => {
                const next = new Set(current)
                for (const row of visibleSelectable) {
                  if (value) next.add(row.openId)
                  else next.delete(row.openId)
                }
                return next
              })
            }}
            actions={actions}
          />
          <tbody>
            {filtered.map(paper => (
              <LibraryPaperRow
                key={paper.key}
                paper={paper}
                ctx={ctx}
                busy={busy || loading}
                selected={selected.has(paper.openId)}
                copyFormats={copyFormats}
                actions={rowActions}
              />
            ))}
          </tbody>
        </table>
        {filtered.length !== 0 ? null : (
          <div className='sticky left-0 flex min-h-48 flex-col items-center justify-center gap-2 px-6 py-12 text-center text-sm text-muted-foreground' role='status'>
            <span>{!loaded ? t('loading') : vault?.path === '' ? t('vaultMissing') : loadError !== '' ? loadError : papers.length === 0 ? t('empty') : t('noMatches')}</span>
            {loadError !== '' ? <Button variant='ghost' size='sm' disabled={loading} onClick={reload}>{t('refresh')}</Button>
              : active && papers.length !== 0 ? <Button variant='ghost' size='sm' onClick={() => { setFilter(EMPTY_FILTER) }}>{t('clearFilters')}</Button> : null}
          </div>
        )}
        {/* Room for the floating selection pill so it never covers the last row. */}
        {selected.size === 0 ? null : <div className='h-14' aria-hidden />}
      </div>
      <LibrarySelectionBar
        t={t}
        count={selectedRows.length}
        busy={busy}
        copyLabel={`${t('copyCitation')} · ${formatLabel(quickCopy)}`}
        vaultTags={tags}
        tagStateOf={batchTagState}
        onToggleTag={batchToggleTag}
        onAddToChat={() => { sendToChat(selectedRows) }}
        onCopyCitations={() => { copyCitation(selectedRows, quickCopy) }}
        onExport={openExport}
        onSetRead={batchSetRead}
        onDelete={batchDelete}
        onClear={() => { setSelected(new Set()) }}
      />
      </div>
      <div className='shrink-0 border-t border-border/40 px-3 py-2 text-caption tabular-nums text-muted-foreground' role='status'>
        {t(active ? 'filteredCount' : 'paperCount', { count: filtered.length, total: papers.length })}
      </div>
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
    </div>
  )
}
