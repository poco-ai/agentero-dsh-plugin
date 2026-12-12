import {
  Check,
  ClipboardCopy,
  FileText,
  FileX2,
  Folder,
  FolderOpen,
  MoreHorizontal,
  NotebookPen,
  Pencil,
  Quote,
  Trash2,
} from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { memo, useState, useRef, useEffect, type MouseEvent, type ReactNode } from 'react'
import {
  compactCount,
  controlButtonClass,
  readDotLabel,
  VenueMetricBadges,
  type CellCtx,
} from './library-columns'
import { LibraryMenuContent, LibraryMenuItem } from './library-controls'
import {
  LibraryPaperMenuItems,
  readDraggedPaperRefs,
  startPaperDrag,
  type RowActions,
} from './library-paper-row'
import { PaperTagChip } from './paper-tag-chip'
import {
  directChildFolders,
  formatLabel,
  type LibraryFolder,
  type LibraryT,
  type PaperRow,
  type QuickCopyFormat,
} from './papers'
import { cn, controlReset } from './utils'

type LibraryCardViewProps = {
  t: LibraryT
  papers: readonly PaperRow[]
  folders: readonly LibraryFolder[]
  currentFolder: string | null
  showChildFolders: boolean
  selected: ReadonlySet<string>
  ctx: CellCtx
  busy: boolean
  copyFormats: readonly QuickCopyFormat[]
  actions: RowActions
  onNavigateFolder: (folderPath: string) => void
  onRenameFolder: (folder: LibraryFolder) => void
  onDeleteFolder: (folder: LibraryFolder) => void
}

// Keep at most one extra PDF open while rendering visible covers.
let pendingCover = Promise.resolve()
function Cover({ paper, load }: { paper: PaperRow, load: RowActions['thumbnail'] }): ReactNode {
  const node = useRef<HTMLSpanElement>(null)
  const [url, setUrl] = useState('')
  useEffect(() => {
    setUrl('')
    if (paper.hasPdf === false || !node.current || !globalThis.IntersectionObserver) return
    const controller = new AbortController()
    let objectUrl = ''
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) {
        return
      }
      observer.disconnect()
      pendingCover = pendingCover.then(async () => {
        if (controller.signal.aborted) return
        const blob = await load(paper.openId, controller.signal)
        if (blob && !controller.signal.aborted) {
          objectUrl = URL.createObjectURL(blob)
          setUrl(objectUrl)
        }
      }).catch(() => {})
    })
    observer.observe(node.current)
    return () => {
      observer.disconnect()
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [paper.openId, paper.revision, paper.hasPdf, load])
  return <span ref={node} className="flex h-12 w-9 shrink-0 items-center justify-center bg-background">
    {url ? <img src={url} alt="" className="size-full object-contain" /> : <FileText className="size-4" aria-hidden />}
  </span>
}

const PaperCard = memo(function PaperCard({
  paper,
  ctx,
  busy,
  selected,
  folders,
  copyFormats,
  actions,
}: {
  paper: PaperRow
  ctx: CellCtx
  busy: boolean
  selected: boolean
  folders: readonly LibraryFolder[]
  copyFormats: readonly QuickCopyFormat[]
  actions: RowActions
}) {
  const { t } = ctx
  const quick = copyFormats[0] ?? 'bibtex'
  const open = (): void => { actions.onOpen(paper.openId) }

  return (
    <li
      data-library-card
      data-selected={selected || undefined}
      draggable={paper.openId !== ''}
      onDragStart={(event) => { startPaperDrag(event, paper, actions) }}
      className={cn(
        'group/card relative flex min-w-0 flex-col overflow-hidden rounded-xl border border-border/65 bg-card transition-all duration-150 hover:border-border hover:shadow-md',
        selected && 'border-primary/65 bg-primary/5 ring-1 ring-primary/35',
      )}
    >
      {/* Top cover / document preview banner */}
      <div
        className='relative flex h-24 cursor-pointer flex-col justify-between overflow-hidden border-b border-border/50 bg-gradient-to-br from-muted/65 via-muted/30 to-background p-2.5'
        onClick={(event: MouseEvent<HTMLDivElement>) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) {
            actions.onSelect(paper, !selected, event.shiftKey)
            return
          }
          open()
        }}
      >
        <div className='flex items-center justify-between gap-1.5'>
          <button
            type='button'
            role='checkbox'
            aria-checked={selected}
            aria-label={`${t('selectRow')}: ${paper.title}`}
            disabled={paper.openId === ''}
            onClick={(event) => {
              event.stopPropagation()
              actions.onSelect(paper, !selected, event.shiftKey)
            }}
            className={cn(
              controlReset,
              'flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-opacity',
              selected
                ? 'border-primary bg-primary text-primary-foreground opacity-100'
                : 'border-muted-foreground/50 bg-popover/90 text-muted-foreground opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
            )}
          >
            {selected ? <Check className='size-3' aria-hidden /> : null}
          </button>

          <div className='flex items-center gap-1'>
            {paper.year !== '' ? (
              <span className='rounded bg-background/85 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground ring-1 ring-border/50'>
                {paper.year}
              </span>
            ) : null}
            {paper.citationCount !== null ? (
              <span
                className='inline-flex items-center gap-0.5 rounded bg-background/85 px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground ring-1 ring-border/50'
                title={t('citationCount', { count: paper.citationCount })}
              >
                <Quote className='size-2.5' aria-hidden />{compactCount(paper.citationCount)}
              </span>
            ) : null}
            {paper.hasPdf === false ? (
              <span
                className='inline-flex items-center rounded bg-background/85 p-0.5 text-muted-foreground ring-1 ring-border/50'
                title={t('noPdf')}
              >
                <FileX2 className='size-3' aria-hidden />
              </span>
            ) : null}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type='button'
                  onClick={(e) => { e.stopPropagation() }}
                  className={cn(
                    controlButtonClass('size-6 rounded-full bg-popover/90 shadow-xs'),
                    'opacity-0 group-hover/card:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100',
                  )}
                  aria-label={`${t('moreActions')}: ${paper.title}`}
                  title={t('moreActions')}
                >
                  <MoreHorizontal className='size-3.5' aria-hidden />
                </button>
              </DropdownMenu.Trigger>
              <LibraryMenuContent align='end' onClick={(e) => { e.stopPropagation() }} onKeyDown={(e) => { e.stopPropagation() }}>
                <LibraryPaperMenuItems
                  t={t}
                  paper={paper}
                  busy={busy}
                  folders={folders}
                  copyFormats={copyFormats}
                  actions={actions}
                />
              </LibraryMenuContent>
            </DropdownMenu.Root>
          </div>
        </div>

        {/* Subtle paper page silhouette & abstract preview */}
        <div className='flex items-end gap-2'>
          <Cover paper={paper} load={actions.thumbnail} />
          <p className='m-0 line-clamp-2 min-w-0 flex-1 text-[11px] leading-snug text-muted-foreground/80'>
            {paper.abstract || paper.venue || paper.openId}
          </p>
        </div>
      </div>

      {/* Card body */}
      <div
        className='flex flex-1 cursor-pointer flex-col gap-1.5 p-3'
        onClick={(event: MouseEvent<HTMLDivElement>) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) {
            actions.onSelect(paper, !selected, event.shiftKey)
            return
          }
          open()
        }}
      >
        <div className='flex items-start gap-1.5'>
          <span
            className={cn(
              'mt-1.5 size-2 shrink-0 rounded-full',
              paper.isRead === false ? 'bg-primary' : paper.isRead === true ? 'border border-muted-foreground/60' : 'border border-dashed border-muted-foreground/60',
            )}
            title={t(readDotLabel(paper))}
            aria-label={t(readDotLabel(paper))}
          />
          <h3 className='m-0 line-clamp-2 min-w-0 flex-1 text-xs leading-snug font-medium text-foreground' title={paper.title || undefined}>
            {paper.title || '—'}
          </h3>
        </div>

        {paper.authors !== '' ? (
          <p className='m-0 truncate text-[11px] text-muted-foreground' title={paper.authors}>
            {paper.authors}
          </p>
        ) : null}

        {paper.venue !== '' || paper.venueMetrics !== undefined ? (
          <div className='flex flex-wrap items-center gap-1 pt-0.5'>
            {paper.venue !== '' ? (
              <span className='max-w-full truncate text-[11px] font-medium text-muted-foreground' title={paper.venue}>
                {paper.venue}
              </span>
            ) : null}
            <VenueMetricBadges metrics={paper.venueMetrics} prefs={ctx.venueMetricPrefs} t={t} />
          </div>
        ) : null}

        {paper.tags.length > 0 ? (
          <div className='mt-auto flex flex-wrap gap-1 pt-1'>
            {paper.tags.slice(0, 4).map(tag => (
              <PaperTagChip key={tag.name} tag={tag} className='max-w-[7.5rem]' />
            ))}
            {paper.tags.length > 4 ? (
              <span className='text-[10px] text-muted-foreground'>+{paper.tags.length - 4}</span>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Footer quick actions */}
      <div
        className='flex items-center justify-between border-t border-border/40 px-2.5 py-1 text-[11px] text-muted-foreground'
        onClick={(e) => { e.stopPropagation() }}
      >
        <span className='truncate tabular-nums'>
          {paper.addedAt ? t('addedOn', { date: Number.isNaN(Date.parse(paper.addedAt)) ? paper.addedAt.slice(0, 10)
            : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(paper.addedAt)) }) : (paper.folder === 'papers' ? t('libraryRoot') : paper.folder.replace(/^papers\//, ''))}
        </span>
        <div className='flex items-center gap-0.5'>
          <button
            type='button'
            disabled={paper.openId === ''}
            className={controlButtonClass('size-5')}
            title={t('openNotes')}
            aria-label={t('openNotes')}
            onClick={() => { actions.onOpenNotes(paper) }}
          >
            <NotebookPen className='size-3' aria-hidden />
          </button>
          <button
            type='button'
            disabled={paper.openId === ''}
            className={controlButtonClass('size-5')}
            title={`${t('copyCitation')} · ${formatLabel(quick)}`}
            aria-label={`${t('copyCitation')} (${formatLabel(quick)})`}
            onClick={() => { actions.onCopyCitation(paper, quick) }}
          >
            <ClipboardCopy className='size-3' aria-hidden />
          </button>
        </div>
      </div>
    </li>
  )
})

export function LibraryCardView({
  t,
  papers,
  folders,
  currentFolder,
  showChildFolders,
  selected,
  ctx,
  busy,
  copyFormats,
  actions,
  onNavigateFolder,
  onRenameFolder,
  onDeleteFolder,
}: LibraryCardViewProps): ReactNode {
  const [dropFolder, setDropFolder] = useState<string | null>(null)
  const childFolders = showChildFolders ? directChildFolders(folders, currentFolder) : []

  return (
    <div data-library-card-view className='flex flex-col gap-4 p-3'>
      {childFolders.length === 0 ? null : (
        <section aria-label={t('foldersSection')}>
          <div className='mb-2 px-0.5 text-caption font-medium text-muted-foreground'>{t('foldersSection')}</div>
          <ul className='m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] gap-2.5 p-0'>
            {childFolders.map((folder) => {
              const dropActive = dropFolder === folder.path
              return (
                <li
                  key={folder.path}
                  data-library-folder-card={folder.path}
                  onDragOver={(event) => {
                    if (readDraggedPaperRefs(event) === null) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                    if (dropFolder !== folder.path) setDropFolder(folder.path)
                  }}
                  onDragLeave={() => {
                    if (dropFolder === folder.path) setDropFolder(null)
                  }}
                  onDrop={(event) => {
                    const refs = readDraggedPaperRefs(event)
                    setDropFolder(null)
                    if (refs === null || refs.length === 0) return
                    event.preventDefault()
                    event.stopPropagation()
                    actions.onMoveToFolder(refs, folder.path)
                  }}
                  className={cn(
                    'group/folder relative flex items-center gap-2.5 rounded-xl border border-border/65 bg-muted/35 px-3 py-2.5 transition-colors hover:border-border hover:bg-muted/65',
                    dropActive && 'border-primary bg-primary/12 ring-1 ring-primary/40',
                  )}
                >
                  <button
                    type='button'
                    onClick={() => { onNavigateFolder(folder.path) }}
                    className={cn(controlReset, 'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left')}
                  >
                    <Folder className='size-5 shrink-0 text-primary/80' aria-hidden />
                    <span className='min-w-0 flex-1'>
                      <span className='block truncate text-xs font-medium text-foreground'>{folder.name}</span>
                      <span className='block text-caption tabular-nums text-muted-foreground'>
                        {t('folderPaperCount', { count: folder.count })}
                      </span>
                    </span>
                  </button>

                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                      <button
                        type='button'
                        className={cn(
                          controlButtonClass('size-6'),
                          'opacity-0 group-hover/folder:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100',
                        )}
                        aria-label={`${t('moreActions')}: ${folder.name}`}
                      >
                        <MoreHorizontal className='size-3.5' aria-hidden />
                      </button>
                    </DropdownMenu.Trigger>
                    <LibraryMenuContent align='end'>
                      <LibraryMenuItem onSelect={() => { onNavigateFolder(folder.path) }}>
                        <FolderOpen aria-hidden />{t('openPaper')}
                      </LibraryMenuItem>
                      <LibraryMenuItem disabled={busy} onSelect={() => { onRenameFolder(folder) }}>
                        <Pencil aria-hidden />{t('renameFolder')}
                      </LibraryMenuItem>
                      <LibraryMenuItem
                        className='text-destructive'
                        disabled={busy}
                        onSelect={() => { onDeleteFolder(folder) }}
                      >
                        <Trash2 aria-hidden />{t('deleteFolder')}
                      </LibraryMenuItem>
                    </LibraryMenuContent>
                  </DropdownMenu.Root>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {papers.length === 0 ? null : (
        <section aria-label={t('papersSection')}>
          {childFolders.length > 0 ? (
            <div className='mb-2 px-0.5 text-caption font-medium text-muted-foreground'>{t('papersSection')}</div>
          ) : null}
          <ul className='m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-3 p-0'>
            {papers.map(paper => (
              <PaperCard
                key={paper.key}
                paper={paper}
                ctx={ctx}
                busy={busy}
                selected={selected.has(paper.openId)}
                folders={folders}
                copyFormats={copyFormats}
                actions={actions}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
