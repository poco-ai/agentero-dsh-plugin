import { Check, ChevronDown, ChevronRight, Folder, FolderOpen, Tags, X } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import type { ReactNode } from 'react'
import { LibraryMenuContent } from './library-controls'
import { PaperTagChip } from './paper-tag-chip'
import { folderCrumbs, type LibraryFilter, type LibraryFolder, type LibraryT, type PaperTag, type ReadFilter } from './papers'
import { TagSwatch } from './tag-composer'
import { cn, controlReset } from './utils'

type LibraryFiltersProps = {
  t: LibraryT
  filter: LibraryFilter
  folders: LibraryFolder[]
  tags: PaperTag[]
  /** Papers in the whole library, for the «all folders» count. */
  total: number
  active: boolean
  onChange: (patch: Partial<LibraryFilter>) => void
  onClear: () => void
}

const pill = cn(
  controlReset,
  'inline-flex h-6 min-w-0 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground',
  'hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
  'data-[state=open]:bg-muted/60 data-[state=open]:text-foreground',
)

const item = 'flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-highlighted:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0'

const READ_OPTIONS: { value: ReadFilter, label: 'allPapers' | 'unreadOnly' | 'readOnly' }[] = [
  { value: 'all', label: 'allPapers' },
  { value: 'unread', label: 'unreadOnly' },
  { value: 'read', label: 'readOnly' },
]

/** Folder scope, reading status, and tag filters above the catalog table. */
export function LibraryFilters({ t, filter, folders, tags, total, active, onChange, onClear }: LibraryFiltersProps): ReactNode {
  const crumbs = folderCrumbs(filter.folder)
  const selectedTags = filter.tags
  const tagByName = new Map(tags.map(tag => [tag.name.toLowerCase(), tag]))
  const toggleTag = (name: string): void => {
    const lower = name.toLowerCase()
    onChange({ tags: selectedTags.some(tag => tag.toLowerCase() === lower)
      ? selectedTags.filter(tag => tag.toLowerCase() !== lower)
      : [...selectedTags, name] })
  }

  return (
    <div className='flex shrink-0 flex-wrap items-center gap-1 border-b border-border/40 px-2 py-1.5' role='toolbar' aria-label={t('folderLabel')}>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button type='button' className={cn(pill, filter.folder !== null && 'text-foreground')} aria-label={t('folderLabel')} title={t('folderLabel')}>
            {filter.folder === null ? <Folder className='size-3.5' aria-hidden /> : <FolderOpen className='size-3.5' aria-hidden />}
            {crumbs.length === 0 ? <span>{t('folderAll')}</span> : null}
            <ChevronDown className='size-3 opacity-60' aria-hidden />
          </button>
        </DropdownMenu.Trigger>
        <LibraryMenuContent align='start' className='max-h-80 w-60 overflow-y-auto'>
          <DropdownMenu.Item className={item} onSelect={() => { onChange({ folder: null }) }}>
            {filter.folder === null ? <Check aria-hidden /> : <span className='size-3.5' aria-hidden />}
            <span className='min-w-0 flex-1 truncate'>{t('folderAll')}</span>
            <span className='tabular-nums text-muted-foreground'>{total}</span>
          </DropdownMenu.Item>
          {folders.length === 0 ? null : <DropdownMenu.Separator className='my-1 h-px bg-border' />}
          {folders.map(folder => (
            <DropdownMenu.Item key={folder.path} className={item} onSelect={() => { onChange({ folder: folder.path }) }} title={folder.path}>
              {filter.folder?.toLowerCase() === folder.path.toLowerCase() ? <Check aria-hidden /> : <span className='size-3.5' aria-hidden />}
              <span className='flex min-w-0 flex-1 items-center gap-1.5' style={{ paddingLeft: `${folder.depth * 0.75}rem` }}>
                <Folder className='text-muted-foreground' aria-hidden />
                <span className='min-w-0 truncate'>{folder.name}</span>
              </span>
              <span className='tabular-nums text-muted-foreground'>{folder.count}</span>
            </DropdownMenu.Item>
          ))}
          {filter.folder === null ? null : (
            <>
              <DropdownMenu.Separator className='my-1 h-px bg-border' />
              <DropdownMenu.CheckboxItem className={item} checked={filter.recursive} onCheckedChange={(checked) => { onChange({ recursive: checked === true }) }} onSelect={(event) => { event.preventDefault() }}>
                {filter.recursive ? <Check aria-hidden /> : <span className='size-3.5' aria-hidden />}
                {t('includeSubfolders')}
              </DropdownMenu.CheckboxItem>
            </>
          )}
        </LibraryMenuContent>
      </DropdownMenu.Root>
      {crumbs.length === 0 ? null : (
        <nav className='flex min-w-0 items-center gap-0.5 text-xs' aria-label={t('folderLabel')}>
          <button type='button' className={cn(controlReset, 'cursor-pointer rounded px-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring')} onClick={() => { onChange({ folder: null }) }}>
            {t('libraryRoot')}
          </button>
          {crumbs.map((crumb, index) => (
            <span key={crumb.path} className='flex min-w-0 items-center gap-0.5'>
              <ChevronRight className='size-3 shrink-0 text-muted-foreground/60' aria-hidden />
              <button
                type='button'
                className={cn(controlReset, 'min-w-0 max-w-[10rem] cursor-pointer truncate rounded px-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring', index === crumbs.length - 1 ? 'font-medium text-foreground' : 'text-muted-foreground')}
                aria-current={index === crumbs.length - 1 ? 'location' : undefined}
                title={crumb.path}
                onClick={() => { onChange({ folder: crumb.path }) }}
              >
                {crumb.name}
              </button>
            </span>
          ))}
          {filter.recursive ? null : <span className='ml-1 text-caption text-muted-foreground'>· {t('flatScope')}</span>}
        </nav>
      )}
      <div className='mx-1 h-4 w-px shrink-0 bg-border/70' aria-hidden />
      <div className='inline-flex h-6 shrink-0 items-center rounded-md bg-muted/60 p-0.5' role='radiogroup' aria-label={t('readFilter')}>
        {READ_OPTIONS.map(option => (
          <button
            key={option.value}
            type='button'
            role='radio'
            aria-checked={filter.read === option.value}
            className={cn(controlReset, 'h-5 cursor-pointer rounded px-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring', filter.read === option.value && 'bg-background text-foreground shadow-sm')}
            onClick={() => { onChange({ read: option.value }) }}
          >
            {t(option.label)}
          </button>
        ))}
      </div>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button type='button' className={cn(pill, selectedTags.length !== 0 && 'text-foreground')} aria-label={t('tagFilter')} title={t('tagFilter')} disabled={tags.length === 0}>
            <Tags className='size-3.5' aria-hidden />
            {selectedTags.length === 0 ? null : <span className='tabular-nums'>{selectedTags.length}</span>}
            <ChevronDown className='size-3 opacity-60' aria-hidden />
          </button>
        </DropdownMenu.Trigger>
        <LibraryMenuContent align='start' className='max-h-80 w-56 overflow-y-auto'>
          {tags.map(tag => {
            const checked = selectedTags.some(name => name.toLowerCase() === tag.name.toLowerCase())
            return (
              <DropdownMenu.CheckboxItem key={tag.name} className={item} checked={checked} onCheckedChange={() => { toggleTag(tag.name) }} onSelect={(event) => { event.preventDefault() }}>
                {checked ? <Check aria-hidden /> : <span className='size-3.5' aria-hidden />}
                <TagSwatch color={tag.color} />
                <span className='min-w-0 flex-1 truncate'>{tag.name}</span>
                {tag.count === undefined ? null : <span className='tabular-nums text-muted-foreground'>{tag.count}</span>}
              </DropdownMenu.CheckboxItem>
            )
          })}
        </LibraryMenuContent>
      </DropdownMenu.Root>
      {selectedTags.map(name => (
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
        <button type='button' className={cn(pill, 'ml-auto')} onClick={onClear} title={t('clearFilters')}>
          <X className='size-3' aria-hidden />{t('clearFilters')}
        </button>
      ) : null}
    </div>
  )
}
