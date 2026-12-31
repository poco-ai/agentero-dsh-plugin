import { BookCheck, Circle, Folder, FolderPlus, LibraryBig, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { useState, type DragEvent } from 'react'
import { LibraryMenuContent, LibraryMenuItem } from './library-controls'
import { readDraggedPaperRefs } from './library-paper-row'
import type { LibraryFilter, LibraryFolder, LibraryT, PaperRow, PaperTag } from './papers'
import { tagSwatchStyle } from './tag-colors'

export function LibraryNavigation({
  t, papers, folders, tags, filter, busy, onChange, onNew, onRename, onDelete, onMove, onTrash,
}: {
  t: LibraryT
  papers: PaperRow[]
  folders: LibraryFolder[]
  tags: PaperTag[]
  filter: LibraryFilter
  busy: boolean
  onChange(patch: Partial<LibraryFilter>): void
  onNew(): void
  onRename(folder: LibraryFolder): void
  onDelete(folder: LibraryFolder): void
  onMove(refs: string[], folder: string): void
  onTrash(): void
}) {
  const [drop, setDrop] = useState('')
  const destination = (folder: string) => ({
    'data-drop': drop === folder || undefined,
    onDragOver(event: DragEvent<HTMLElement>) {
      if (busy || readDraggedPaperRefs(event) === null) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setDrop(folder)
    },
    onDragLeave() { setDrop('') },
    onDrop(event: DragEvent<HTMLElement>) {
      setDrop('')
      const refs = readDraggedPaperRefs(event)
      if (!refs?.length || busy) return
      event.preventDefault()
      event.stopPropagation()
      onMove(refs, folder)
    },
  })
  const collection = filter.folder === null && !filter.tags.length
  const readOptions = [
    { read: 'all', label: 'overview', icon: LibraryBig, count: papers.length },
    { read: 'unread', label: 'unreadOnly', icon: Circle, count: papers.filter(p => p.isRead === false).length },
    { read: 'read', label: 'readOnly', icon: BookCheck, count: papers.filter(p => p.isRead === true).length },
  ] as const

  return (
    <nav className="library-nav" aria-label={t('libraryRoot')}>
      {readOptions.map(({ read, label, icon: Icon, count }) => (
        <button key={read} type="button" aria-pressed={collection && filter.read === read}
          {...(read === 'all' ? destination('papers') : {})}
          onClick={() => onChange({ read, folder: null, tags: [] })}>
          <Icon /><span>{t(label)}</span><small>{count}</small>
        </button>
      ))}
      <div className="nav-label">
        {t('foldersSection')}
        <button type="button" title={t('newFolder')} aria-label={t('newFolder')} disabled={busy} onClick={onNew}><FolderPlus /></button>
      </div>
      {!folders.length && <button type="button" className="nav-hint" onClick={onNew} disabled={busy}>{t('noFolders')}</button>}
      {folders.map(folder => (
        <div className="nav-folder" key={folder.path}>
          <button type="button" title={folder.path} aria-pressed={folder.path === filter.folder}
            style={{ paddingLeft: 10 + Math.min(folder.depth, 5) * 12 }} {...destination(folder.path)}
            onClick={() => onChange({ folder: folder.path, tags: [] })}>
            <Folder /><span>{folder.name}</span><small>{folder.count}</small>
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type="button" disabled={busy} aria-label={t('moreActions') + ' · ' + folder.name}><MoreHorizontal /></button>
            </DropdownMenu.Trigger>
            <LibraryMenuContent align="start">
              <LibraryMenuItem onSelect={() => onRename(folder)}><Pencil />{t('renameFolder')}</LibraryMenuItem>
              <LibraryMenuItem className="text-destructive" onSelect={() => onDelete(folder)}><Trash2 />{t('deleteFolder')}</LibraryMenuItem>
            </LibraryMenuContent>
          </DropdownMenu.Root>
        </div>
      ))}
      {tags.length > 0 && <div className="nav-label">{t('colTags')}</div>}
      {tags.map(tag => {
        const checked = filter.tags.includes(tag.name)
        return (
          <button type="button" key={tag.name} aria-pressed={checked} title={tag.name} onClick={() => {
            onChange({ tags: checked ? filter.tags.filter(name => name !== tag.name) : [...filter.tags, tag.name] })
          }}>
            <i style={tagSwatchStyle(tag.color)} /><span>{tag.name}</span><small>{tag.count}</small>
          </button>
        )
      })}
      <div className="nav-footer"><button type="button" onClick={onTrash}><Trash2 />{t('trashTitle')}</button></div>
    </nav>
  )
}
