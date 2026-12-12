import { ArrowDown, ArrowUp, ArrowUpDown, FileX2, Quote } from 'lucide-react'
import type { ReactNode } from 'react'
import type { LibraryT, PaperRow, PaperTag } from './papers'
import { PaperTags } from './tag-composer'
import { cn, controlReset } from './utils'

export type SortDir = 'asc' | 'desc'

export const COLUMN_ORDER = ['title', 'authors', 'venue', 'year', 'tags'] as const

export type ColumnKey = (typeof COLUMN_ORDER)[number]

export interface CellCtx {
  t: LibraryT
  busy: boolean
  vaultTags: PaperTag[]
  /** Resolves true when the tag was written, so the picker keeps its draft on failure. */
  onAddTag: (ref: string, tag: string) => Promise<boolean>
  onRemoveTag: (ref: string, name: string) => Promise<boolean>
}

interface ColumnDef {
  labelKey: 'colTitle' | 'colAuthors' | 'colVenue' | 'colYear' | 'colTags'
  headerClassName: string
  render: (paper: PaperRow, ctx: CellCtx) => ReactNode
}

export function SortIcon({ active, dir }: { active: boolean, dir: SortDir }) {
  if (!active) {
    return <ArrowUpDown className='size-3 shrink-0 opacity-40' aria-hidden />
  }
  return dir === 'asc' ? (
    <ArrowUp className='size-3 shrink-0 text-foreground' aria-hidden />
  ) : (
    <ArrowDown className='size-3 shrink-0 text-foreground' aria-hidden />
  )
}

function readLabel(paper: PaperRow): 'readUnknown' | 'read' | 'unread' {
  return paper.isRead === null ? 'readUnknown' : paper.isRead ? 'read' : 'unread'
}

/** Compact count, e.g. 1234 → 1.2k, so the badge never widens the title cell much. */
export function compactCount(value: number): string {
  if (value < 1000) return String(value)
  if (value < 10_000) return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return `${Math.round(value / 1000)}k`
}

export const COLUMN_META: Record<ColumnKey, ColumnDef> = {
  title: {
    labelKey: 'colTitle',
    headerClassName: 'min-w-[15rem]',
    render: (paper, ctx) => (
      <td className='min-w-0 max-w-0 overflow-hidden px-3 py-2.5'>
        <div className='flex min-w-0 items-center gap-2'>
          <span
            className={cn('size-2 shrink-0 rounded-full', paper.isRead === false ? 'bg-primary' : paper.isRead === true ? 'border border-muted-foreground/60' : 'border border-dashed border-muted-foreground/60')}
            role='img'
            aria-label={ctx.t(readLabel(paper))}
            title={ctx.t(readLabel(paper))}
          />
          <span className='block min-w-0 flex-1 truncate text-left font-medium' title={paper.title || undefined}>
            {paper.title || '—'}
          </span>
          {paper.citationCount === null ? null : (
            <span
              className='inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-caption leading-none tabular-nums text-muted-foreground'
              title={ctx.t('citationCount', { count: paper.citationCount })}
              aria-label={ctx.t('citationCount', { count: paper.citationCount })}
            >
              <Quote className='size-2.5' aria-hidden />{compactCount(paper.citationCount)}
            </span>
          )}
          {paper.hasPdf !== false ? null : (
            <span className='shrink-0 text-muted-foreground/70' title={ctx.t('noPdf')} aria-label={ctx.t('noPdf')} role='img'>
              <FileX2 className='size-3' aria-hidden />
            </span>
          )}
        </div>
      </td>
    ),
  },
  authors: {
    labelKey: 'colAuthors',
    headerClassName: 'min-w-[8rem]',
    render: (paper) => (
      <td className='min-w-0 max-w-0 overflow-hidden px-3 py-2.5 text-xs text-muted-foreground'>
        <span className='block truncate' title={paper.authors || undefined}>
          {paper.authors || '—'}
        </span>
      </td>
    ),
  },
  venue: {
    labelKey: 'colVenue',
    headerClassName: 'min-w-[6rem]',
    render: (paper) => (
      <td className='min-w-0 max-w-0 overflow-hidden px-3 py-2.5 text-xs text-muted-foreground'>
        <span className='block truncate' title={paper.venue || undefined}>
          {paper.venue || '—'}
        </span>
      </td>
    ),
  },
  year: {
    labelKey: 'colYear',
    headerClassName: 'min-w-[4.5rem]',
    render: (paper) => (
      <td className='whitespace-nowrap px-3 py-2.5 text-xs tabular-nums text-muted-foreground'>
        {paper.year || '—'}
      </td>
    ),
  },
  tags: {
    labelKey: 'colTags',
    headerClassName: 'min-w-[7rem]',
    render: (paper, ctx) => (
      <td className='min-w-0 max-w-0 overflow-hidden px-3 py-2.5'>
        <PaperTags paper={paper} t={ctx.t} busy={ctx.busy} vaultTags={ctx.vaultTags} onAdd={ctx.onAddTag} onRemove={ctx.onRemoveTag} />
      </td>
    ),
  },
}

export function sortValue(paper: PaperRow, key: ColumnKey): string {
  if (key === 'tags') return paper.tags.map(tag => tag.name).join(', ')
  return paper[key]
}

export function controlButtonClass(extra?: string): string {
  return cn(
    controlReset,
    'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground',
    'hover:bg-muted/60 hover:text-foreground',
    'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
    'disabled:pointer-events-none disabled:opacity-50',
    extra,
  )
}

/** Native checkbox that can show the indeterminate state of a select-all. */
export function SelectBox({ checked, indeterminate = false, label, onChange, disabled }: {
  checked: boolean
  indeterminate?: boolean
  label: string
  onChange: (checked: boolean, shift: boolean) => void
  disabled?: boolean
}) {
  return (
    <input
      type='checkbox'
      className='size-3.5 cursor-pointer accent-primary align-middle disabled:cursor-default'
      checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      ref={(node) => { if (node !== null) node.indeterminate = indeterminate && !checked }}
      onClick={(event) => { event.stopPropagation() }}
      onChange={(event) => { onChange(event.target.checked, (event.nativeEvent as MouseEvent).shiftKey === true) }}
    />
  )
}
