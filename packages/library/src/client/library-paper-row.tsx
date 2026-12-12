import { BookOpen, Check, ChevronRight, Circle, ClipboardCopy, Download, FileDown, MessageSquarePlus, MoreHorizontal, NotebookPen, Trash2 } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { Fragment, memo, type KeyboardEvent, type MouseEvent } from 'react'
import {
  COLUMN_META,
  COLUMN_ORDER,
  controlButtonClass,
  SelectBox,
  type CellCtx,
} from './library-columns'
import { formatLabel, type PaperRow, type QuickCopyFormat } from './papers'
import { LibraryMenuContent, LibraryMenuItem } from './library-controls'
import { cn } from './utils'

export interface RowActions {
  onOpen: (ref: string) => void
  onOpenNotes: (paper: PaperRow) => void
  onDownload: (ref: string) => void
  onDelete: (ref: string) => void
  /** Changing the reading state also needs the revision the row was listed at. */
  onSetRead: (paper: PaperRow, read: boolean) => void
  onCopyCitation: (paper: PaperRow, format: QuickCopyFormat) => void
  onExport: (paper: PaperRow) => void
  onAddToChat: (paper: PaperRow) => void
  onSelect: (paper: PaperRow, selected: boolean, shift: boolean) => void
}

type LibraryPaperRowProps = {
  paper: PaperRow
  ctx: CellCtx
  busy: boolean
  selected: boolean
  /** Remembered quick-copy format first. */
  copyFormats: QuickCopyFormat[]
  actions: RowActions
}

function ignoresRowOpen(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('button, input, a') !== null
}

const subContent = 'agentero-library agentero-surface z-50 min-w-36 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none'

/**
 * One catalog row. Memoized: the panel re-renders on every filter keystroke, and
 * without this each one rebuilt all rows and their tag inputs.
 */
export const LibraryPaperRow = memo(function LibraryPaperRow({
  paper,
  ctx,
  busy,
  selected,
  copyFormats,
  actions,
}: LibraryPaperRowProps) {
  const open = (): void => { actions.onOpen(paper.openId) }
  const t = ctx.t
  const quick = copyFormats[0] ?? 'bibtex'

  return (
    <tr
      data-selected={selected || undefined}
      className={cn(
        'group/row cursor-pointer border-b border-border/40 transition-colors duration-100 hover:bg-accent/70 focus-visible:bg-accent/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring active:bg-accent motion-reduce:transition-none',
        selected && 'bg-primary/8 hover:bg-primary/12',
      )}
      tabIndex={0}
      aria-selected={selected}
      onClick={(event: MouseEvent<HTMLTableRowElement>) => {
        if (ignoresRowOpen(event.target)) return
        // Modifier clicks select instead of opening, like a file list.
        if (event.metaKey || event.ctrlKey || event.shiftKey) {
          actions.onSelect(paper, !selected, event.shiftKey)
          return
        }
        open()
      }}
      onKeyDown={(event: KeyboardEvent<HTMLTableRowElement>) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter') {
          event.preventDefault()
          open()
        } else if (event.key === ' ') {
          event.preventDefault()
          actions.onSelect(paper, !selected, event.shiftKey)
        }
      }}
    >
      <td className='w-8 px-0 py-2 text-center'>
        <SelectBox
          checked={selected}
          label={`${t('selectRow')}: ${paper.title}`}
          disabled={paper.openId === ''}
          onChange={(checked, shift) => { actions.onSelect(paper, checked, shift) }}
        />
      </td>
      {COLUMN_ORDER.map(key => (
        <Fragment key={key}>
          {COLUMN_META[key].render(paper, ctx)}
        </Fragment>
      ))}
      <td className='w-16 min-w-16 px-2 py-2'>
        <div className='flex items-center justify-end gap-0.5'>
          <button
            type='button'
            className={cn(controlButtonClass(), 'opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:opacity-100')}
            aria-label={`${t('copyCitation')} (${formatLabel(quick)}): ${paper.title}`}
            title={`${t('copyCitation')} · ${formatLabel(quick)}`}
            disabled={paper.openId === ''}
            onClick={() => { actions.onCopyCitation(paper, quick) }}
          >
            <ClipboardCopy className='size-3.5' aria-hidden />
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type='button' className={cn(controlButtonClass(), 'opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100')} aria-label={`${t('moreActions')}: ${paper.title}`} title={t('moreActions')}>
                <MoreHorizontal className='size-3.5' aria-hidden />
              </button>
            </DropdownMenu.Trigger>
            <LibraryMenuContent align='end' onClick={(event) => { event.stopPropagation() }} onKeyDown={(event) => { event.stopPropagation() }}>
              <LibraryMenuItem onSelect={open}><BookOpen aria-hidden />{t('openPaper')}</LibraryMenuItem>
              <LibraryMenuItem disabled={paper.openId === ''} onSelect={() => { actions.onOpenNotes(paper) }}><NotebookPen aria-hidden />{t('openNotes')}</LibraryMenuItem>
              <LibraryMenuItem disabled={paper.openId === ''} onSelect={() => { actions.onAddToChat(paper) }}><MessageSquarePlus aria-hidden />{t('addToChat')}</LibraryMenuItem>
              <DropdownMenu.Separator className='my-1 h-px bg-border' />
              <DropdownMenu.Sub>
                <DropdownMenu.SubTrigger className='flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-highlighted:bg-accent data-[state=open]:bg-accent [&_svg]:size-3.5 [&_svg]:shrink-0' disabled={paper.openId === ''}>
                  <ClipboardCopy aria-hidden />{t('copyAs')}<ChevronRight className='ml-auto' aria-hidden />
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.SubContent className={subContent} sideOffset={4} collisionPadding={12} style={{ height: 'auto' }} onClick={(event) => { event.stopPropagation() }}>
                    {copyFormats.map((format, index) => (
                      <LibraryMenuItem key={format} onSelect={() => { actions.onCopyCitation(paper, format) }}>
                        {index === 0 ? <Check aria-hidden /> : <span className='size-3.5' aria-hidden />}{formatLabel(format)}
                      </LibraryMenuItem>
                    ))}
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>
              <LibraryMenuItem disabled={paper.openId === ''} onSelect={() => { actions.onExport(paper) }}><FileDown aria-hidden />{t('exportEllipsis')}</LibraryMenuItem>
              <DropdownMenu.Separator className='my-1 h-px bg-border' />
              <LibraryMenuItem disabled={busy || paper.openId === ''} onSelect={() => { actions.onSetRead(paper, paper.isRead !== true) }}>
                {paper.isRead === true ? <Circle aria-hidden /> : <Check aria-hidden />}{t(paper.isRead === true ? 'markUnread' : 'markRead')}
              </LibraryMenuItem>
              {paper.hasPdf === true ? null : (
                <LibraryMenuItem disabled={busy || paper.openId === ''} onSelect={() => { actions.onDownload(paper.openId) }}><Download aria-hidden />{t('download')}</LibraryMenuItem>
              )}
              <DropdownMenu.Separator className='my-1 h-px bg-border' />
              <LibraryMenuItem className='text-destructive' disabled={busy || paper.openId === ''} onSelect={() => {
                if (window.confirm(t('confirmDelete'))) actions.onDelete(paper.openId)
              }}><Trash2 aria-hidden />{t('deletePaper')}</LibraryMenuItem>
            </LibraryMenuContent>
          </DropdownMenu.Root>
        </div>
      </td>
    </tr>
  )
})
