import type { ReactNode } from 'react'
import { COLUMN_ORDER, customColumnKey, type ColumnKey } from './library-column-layout'
import { LibraryColumnResizeHandle } from './library-column-resize-handle'
import {
  COLUMN_META,
  SelectBox,
  SortIcon,
  type SortDir,
} from './library-columns'
import type { CustomPropertyDef, LibraryT } from './papers'
import { cn, controlReset } from './utils'

type LibraryTableHeaderProps = {
  t: LibraryT
  sortKey: ColumnKey
  sortDir: SortDir
  onSort: (key: ColumnKey) => void
  customProperties: readonly CustomPropertyDef[]
  onResizeColumn: (key: ColumnKey, widthRem: number, commit: boolean) => void
  onResetColumn: (key: ColumnKey) => void
  /** Select-all state for the rows in view. */
  selection: 'none' | 'some' | 'all'
  canSelect: boolean
  onSelectAll: (selected: boolean) => void
  columnSettings?: ReactNode
}

export function LibraryTableHeader({
  t,
  sortKey,
  sortDir,
  onSort,
  customProperties,
  onResizeColumn,
  onResetColumn,
  selection,
  canSelect,
  onSelectAll,
  columnSettings,
}: LibraryTableHeaderProps) {
  return (
    <thead
      data-library-header
      className='sticky top-0 z-[1] select-none border-b border-transparent bg-background/72 shadow-[0_1px_0_0_color-mix(in_oklch,var(--border)_55%,transparent)] backdrop-blur-xl backdrop-saturate-150 supports-backdrop-blur:bg-background/60'
    >
      <tr className='text-xs tracking-wide text-muted-foreground'>
        <th className='w-8 p-0 text-center font-normal'>
          <SelectBox
            checked={selection === 'all'}
            indeterminate={selection === 'some'}
            label={t(selection === 'all' ? 'clearSelection' : 'selectAll')}
            disabled={!canSelect}
            onChange={(checked) => { onSelectAll(checked) }}
          />
        </th>
        {COLUMN_ORDER.map(key => {
          const meta = COLUMN_META[key]
          const label = t(meta.labelKey)
          const active = sortKey === key
          return (
            <th
              key={key}
              className={cn(meta.headerClassName, 'relative p-0 font-medium')}
              aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
            >
              <div className='flex h-9 min-w-0 items-center gap-1 pr-3 pl-3'>
                <button
                  type='button'
                  className={cn(
                    controlReset,
                    'flex min-w-0 shrink cursor-pointer items-center gap-1 py-0.5 text-left',
                    'hover:text-foreground',
                    'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                    active && 'text-foreground',
                  )}
                  onClick={() => { onSort(key) }}
                  aria-label={label}
                >
                  <span className='truncate'>{label}</span>
                  <SortIcon active={active} dir={sortDir} />
                </button>
              </div>
              <LibraryColumnResizeHandle
                label={t('resizeColumn', { label })}
                onResize={(width, commit) => { onResizeColumn(key, width, commit) }}
                onReset={() => { onResetColumn(key) }}
              />
            </th>
          )
        })}
        {customProperties.map((prop) => {
          const key = customColumnKey(prop.id)
          const active = sortKey === key
          return (
            <th
              key={key}
              className='relative min-w-[6rem] p-0 font-medium'
              aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
            >
              <div className='flex h-9 min-w-0 items-center gap-1 px-3'>
                <button
                  type='button'
                  className={cn(
                    controlReset,
                    'flex min-w-0 shrink cursor-pointer items-center gap-1 py-0.5 text-left',
                    'hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                    active && 'text-foreground',
                  )}
                  onClick={() => { onSort(key) }}
                  aria-label={prop.name}
                >
                  <span className='truncate'>{prop.name}</span>
                  <SortIcon active={active} dir={sortDir} />
                </button>
              </div>
              <LibraryColumnResizeHandle
                label={t('resizeColumn', { label: prop.name })}
                onResize={(width, commit) => { onResizeColumn(key, width, commit) }}
                onReset={() => { onResetColumn(key) }}
              />
            </th>
          )
        })}
        <th className='w-20 min-w-20 p-0 pr-2 font-normal'>
          <div className='flex h-9 items-center justify-end gap-0.5'>
            {columnSettings}
          </div>
        </th>
      </tr>
    </thead>
  )
}
