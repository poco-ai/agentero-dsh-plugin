import {
  ChevronRight,
  LayoutGrid,
  LibraryBig,
  Search,
  Share2,
  Table2,
  X,
} from 'lucide-react'
import { useState, type DragEvent, type ReactNode } from 'react'
import { Input } from './input'
import { readDraggedPaperRefs } from './library-paper-row'
import { PaperTagChip } from './paper-tag-chip'
import {
  folderCrumbs,
  type LibraryFilter,
  type LibraryT,
  type LibraryViewMode,
  type PaperTag,
  type ReadFilter,
  type VaultInfo,
} from './papers'
import { cn, controlReset } from './utils'
import { VaultSwitcher } from './vault-switcher'

type LibraryFiltersProps = {
  t: LibraryT
  surface?: 'sidebar' | 'main'
  vault: VaultInfo | null
  workspaceCwd: string
  filter: LibraryFilter
  tags: PaperTag[]
  active: boolean
  busy: boolean
  viewMode: LibraryViewMode
  searchQuery?: string
  onSearchChange?: (query: string) => void
  onChangeViewMode: (mode: LibraryViewMode) => void
  onChange: (patch: Partial<LibraryFilter>) => void
  onClear: () => void
  onDropPapersToFolder: (refs: string[], targetFolder: string) => void
  onSelectVault?: (input: { path?: string, followWorkspace?: boolean }) => void | Promise<void>
}

const pill = cn(
  controlReset,
  'inline-flex h-6 min-w-0 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors',
  'hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
)

const READ_OPTIONS: { value: ReadFilter, label: 'allPapers' | 'unreadOnly' | 'readOnly' }[] = [
  { value: 'all', label: 'allPapers' },
  { value: 'unread', label: 'unreadOnly' },
  { value: 'read', label: 'readOnly' },
]

/** View mode switcher, optional subfolder breadcrumbs, reading status filter, and search bar matching Motif's toolbar. */
export function LibraryFilters({
  t,
  surface = 'sidebar',
  vault,
  workspaceCwd,
  filter,
  tags,
  active,
  busy,
  viewMode,
  searchQuery,
  onSearchChange,
  onChangeViewMode,
  onChange,
  onClear,
  onDropPapersToFolder,
  onSelectVault,
}: LibraryFiltersProps): ReactNode {
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const crumbs = folderCrumbs(filter.folder)
  const selectedTags = filter.tags
  const tagByName = new Map(tags.map(tag => [tag.name.toLowerCase(), tag]))
  const toggleTag = (name: string): void => {
    const lower = name.toLowerCase()
    onChange({
      tags: selectedTags.some(tag => tag.toLowerCase() === lower)
        ? selectedTags.filter(tag => tag.toLowerCase() !== lower)
        : [...selectedTags, name],
    })
  }

  const dropHandlers = (targetFolder: string) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (readDraggedPaperRefs(event) === null) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      if (dropTarget !== targetFolder) setDropTarget(targetFolder)
    },
    onDragLeave: () => {
      if (dropTarget === targetFolder) setDropTarget(null)
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const refs = readDraggedPaperRefs(event)
      setDropTarget(null)
      if (refs === null || refs.length === 0) return
      event.preventDefault()
      event.stopPropagation()
      onDropPapersToFolder(refs, targetFolder)
    },
  })

  const isMain = surface === 'main'
  const isGraph = viewMode === 'graph'

  return (
    <div
      data-library-toolbar
      className={cn(
        'flex shrink-0 flex-wrap items-center gap-2.5 border-b border-border/40 bg-background/60',
        isMain ? 'min-h-10 px-3.5 py-1' : 'px-2.5 py-1.5',
      )}
      role='toolbar'
      aria-label={t('viewModeLabel')}
    >
      {!isMain && vault !== null && (vault.path !== '' || onSelectVault !== undefined) ? (
        <VaultSwitcher
          t={t}
          vault={vault}
          workspaceCwd={workspaceCwd}
          busy={busy}
          compact
          onSelectVault={onSelectVault}
        />
      ) : null}

      <div
        data-library-view-toggle
        className={cn(
          'inline-flex shrink-0 items-center rounded-lg border border-border/60 bg-muted/50 p-0.5',
          isMain ? 'h-7' : 'h-6',
        )}
        role='radiogroup'
        aria-label={t('viewModeLabel')}
      >
        <button
          type='button'
          role='radio'
          aria-checked={viewMode === 'table'}
          aria-label={t('viewTable')}
          title={t('viewTable')}
          onClick={() => { onChangeViewMode('table') }}
          className={cn(
            controlReset,
            'flex cursor-pointer items-center justify-center rounded-md text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            isMain ? 'h-6 gap-1.5 px-2.5 font-medium' : 'size-5',
            viewMode === 'table' && 'bg-background text-foreground shadow-xs',
          )}
        >
          <Table2 className='size-3.5 shrink-0' aria-hidden />
          {isMain ? <span>{t('viewTable')}</span> : null}
        </button>
        <button
          type='button'
          role='radio'
          aria-checked={viewMode === 'card'}
          aria-label={t('viewCard')}
          title={t('viewCard')}
          onClick={() => { onChangeViewMode('card') }}
          className={cn(
            controlReset,
            'flex cursor-pointer items-center justify-center rounded-md text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            isMain ? 'h-6 gap-1.5 px-2.5 font-medium' : 'size-5',
            viewMode === 'card' && 'bg-background text-foreground shadow-xs',
          )}
        >
          <LayoutGrid className='size-3.5 shrink-0' aria-hidden />
          {isMain ? <span>{t('viewCard')}</span> : null}
        </button>
        <button
          type='button'
          role='radio'
          aria-checked={viewMode === 'graph'}
          aria-label={t('viewGraph')}
          title={t('viewGraph')}
          onClick={() => { onChangeViewMode('graph') }}
          className={cn(
            controlReset,
            'flex cursor-pointer items-center justify-center rounded-md text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            isMain ? 'h-6 gap-1.5 px-2.5 font-medium' : 'size-5',
            viewMode === 'graph' && 'bg-background text-foreground shadow-xs',
          )}
        >
          <Share2 className='size-3.5 shrink-0' aria-hidden />
          {isMain ? <span>{t('viewGraph')}</span> : null}
        </button>
      </div>

      {crumbs.length > 0 ? (
        <nav className='flex min-w-0 items-center gap-0.5 text-xs' aria-label={t('folderLabel')}>
          <button
            type='button'
            {...(!isGraph ? dropHandlers('papers') : {})}
            title={t('libraryRoot')}
            aria-label={t('libraryRoot')}
            className={cn(
              controlReset,
              'inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              !isGraph && dropTarget === 'papers' && 'bg-primary/15 text-primary ring-1 ring-primary/40',
            )}
            onClick={() => { onChange({ folder: null }) }}
          >
            <LibraryBig className='size-3.5' aria-hidden />
          </button>
          {crumbs.map((crumb, index) => (
            <span key={crumb.path} className='flex min-w-0 items-center gap-0.5'>
              <ChevronRight className='size-3 shrink-0 text-muted-foreground/60' aria-hidden />
              <button
                type='button'
                {...(!isGraph ? dropHandlers(crumb.path) : {})}
                className={cn(
                  controlReset,
                  'min-w-0 max-w-[10rem] cursor-pointer truncate rounded-md px-1.5 py-0.5 transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                  index === crumbs.length - 1 ? 'font-medium text-foreground' : 'text-muted-foreground',
                  !isGraph && dropTarget === crumb.path && 'bg-primary/15 text-primary ring-1 ring-primary/40',
                )}
                aria-current={index === crumbs.length - 1 ? 'location' : undefined}
                title={crumb.path}
                onClick={() => { onChange({ folder: crumb.path }) }}
              >
                {crumb.name}
              </button>
            </span>
          ))}
        </nav>
      ) : null}

      {!isGraph ? (
        <div
          className={cn(
            'inline-flex shrink-0 items-center rounded-lg bg-muted/50 p-0.5',
            isMain ? 'h-7' : 'h-6',
          )}
          role='radiogroup'
          aria-label={t('readFilter')}
        >
          {READ_OPTIONS.map(option => (
            <button
              key={option.value}
              type='button'
              role='radio'
              aria-checked={filter.read === option.value}
              className={cn(
                controlReset,
                'cursor-pointer rounded-md text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                isMain ? 'h-6 px-2.5' : 'h-5 px-1.5',
                filter.read === option.value && 'bg-background font-medium text-foreground shadow-xs',
              )}
              onClick={() => { onChange({ read: option.value }) }}
            >
              {t(option.label)}
            </button>
          ))}
        </div>
      ) : null}

      <div className='ml-auto flex min-w-0 items-center gap-1.5'>
        {!isGraph && selectedTags.map(name => (
          <PaperTagChip
            key={name}
            tag={tagByName.get(name.toLowerCase()) ?? { name }}
            className='max-w-[8rem]'
            trailing={(
              <button type='button' className={cn(controlReset, 'cursor-pointer rounded opacity-70 hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring')} aria-label={`${t('removeTag')} ${name}`} onClick={() => { toggleTag(name) }}>
                <X className='size-2.5' aria-hidden />
              </button>
            )}
          />
        ))}

        {active ? (
          <button type='button' className={pill} onClick={onClear} title={t('clearFilters')}>
            <X className='size-3' aria-hidden />{t('clearFilters')}
          </button>
        ) : null}

        {viewMode !== 'table' && onSearchChange !== undefined ? (
          <div className={cn('relative min-w-0', isMain ? 'w-56 max-w-[40vw]' : 'w-36')}>
            <Search className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground' aria-hidden />
            <Input
              type='search'
              value={searchQuery ?? ''}
              onChange={(event) => { onSearchChange(event.target.value) }}
              aria-label={t('filter')}
              placeholder={t('filter')}
              className='h-7 rounded-lg border-border/60 bg-muted/50 pr-2.5 pl-8 text-xs shadow-none placeholder:text-muted-foreground/70 focus-visible:bg-background'
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
