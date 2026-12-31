import { LayoutGrid, PanelLeft, Search, Share2, Table2, X } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useRef, type ReactNode } from 'react'
import { Input } from './input'
import { LibraryPopoverContent } from './library-controls'
import type { LibraryFilter, LibraryT, LibraryViewMode } from './papers'

const modes = [
  { value: 'table', label: 'viewTable', icon: Table2 },
  { value: 'card', label: 'viewCard', icon: LayoutGrid },
  { value: 'graph', label: 'viewGraph', icon: Share2 },
] as const

export function LibraryFilters({
  t, surface, filter, active, viewMode, searchQuery, onSearchChange, onChangeViewMode, onChange, onClear,
  showNav, onToggleNav, compactNav, count, actions, vaultSwitcher, onOpenFirst,
}: {
  t: LibraryT
  surface: 'sidebar' | 'main'
  filter: LibraryFilter
  active: boolean
  viewMode: LibraryViewMode
  searchQuery: string
  onSearchChange(query: string): void
  onOpenFirst?(): void
  onChangeViewMode(mode: LibraryViewMode): void
  onChange(patch: Partial<LibraryFilter>): void
  onClear(): void
  showNav: boolean
  onToggleNav(): void
  compactNav?: ReactNode
  count: string
  actions: ReactNode
  vaultSwitcher?: ReactNode
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (surface !== 'main') return
    const focus = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented) return
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return
      if (!input.current?.getClientRects().length || document.querySelector('[role="dialog"], [role="menu"]')) return
      event.preventDefault()
      input.current.focus()
    }
    document.addEventListener('keydown', focus)
    return () => document.removeEventListener('keydown', focus)
  }, [surface])
  const toggleLabel = t(showNav ? 'hideNavigation' : 'showNavigation')
  const navButton = (
    <button type="button" className="desk-icon" aria-label={toggleLabel} title={toggleLabel}
      onClick={compactNav ? undefined : onToggleNav} aria-expanded={showNav}>
      <PanelLeft />
    </button>
  )
  return (
    <div data-library-header>
      <div data-library-toolbar role="toolbar" aria-label={t('viewModeLabel')}>
        {compactNav ? (
          <Popover.Root>
            <Popover.Trigger asChild>{navButton}</Popover.Trigger>
            <LibraryPopoverContent align="start" aria-label={t('libraryRoot')} className="w-60 p-0">
              {compactNav}
            </LibraryPopoverContent>
          </Popover.Root>
        ) : navButton}
        {vaultSwitcher}
        <div className="desk-search">
          <Search aria-hidden />
          <Input ref={input} type="search" value={searchQuery} onChange={event => onSearchChange(event.target.value)}
            aria-label={t('filter')} placeholder={t('filter')} onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
              if (event.key === 'Enter' && onOpenFirst && searchQuery.trim()) {
                event.preventDefault()
                onOpenFirst()
              } else if (event.key === 'ArrowDown' && viewMode === 'table') {
                const first = event.currentTarget.closest('.desk-catalog')?.querySelector<HTMLElement>('[data-library-row]')
                if (first) { event.preventDefault(); first.focus() }
              } else if (event.key === 'Escape') {
                event.preventDefault()
                if (searchQuery) onSearchChange('')
                else event.currentTarget.blur()
              }
            }} />
          {surface === 'main' && !searchQuery && <kbd title={t('searchHint')}>/</kbd>}
        </div>
        <span className="desk-count" role="status">{count}</span>
        <div className="desk-modes" data-library-view-toggle role="group" aria-label={t('viewModeLabel')}>
          {modes.map(({ value, label, icon: Icon }) => (
            <button key={value} type="button" aria-pressed={viewMode === value} title={t(label)}
              aria-label={t(label)} onClick={() => onChangeViewMode(value)}>
              <Icon /><span>{t(label)}</span>
            </button>
          ))}
        </div>
        {actions}
      </div>
      {active && (
        <div className="desk-chips">
          {filter.folder && (
            <button type="button" onClick={() => onChange({ folder: null })}>{filter.folder.replace(/^papers\//, '')}<X /></button>
          )}
          {filter.read !== 'all' && (
            <button type="button" onClick={() => onChange({ read: 'all' })}>{t(filter.read === 'read' ? 'readOnly' : 'unreadOnly')}<X /></button>
          )}
          {filter.tags.map(name => (
            <button key={name} type="button" onClick={() => onChange({ tags: filter.tags.filter(tag => tag !== name) })}>
              {name}<X />
            </button>
          ))}
          <span>{count}</span>
          <button type="button" onClick={onClear}>{t('clearFilters')}</button>
        </div>
      )}
    </div>
  )
}
