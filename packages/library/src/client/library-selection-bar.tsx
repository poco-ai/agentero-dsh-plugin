import { Check, Circle, ClipboardCopy, FileDown, MessageSquarePlus, Tag, Trash2, X } from 'lucide-react'
import { Popover } from 'radix-ui'
import type { ReactNode } from 'react'
import { LibraryPopoverContent } from './library-controls'
import type { LibraryT, PaperTag } from './papers'
import { TagPicker, type TagState } from './tag-composer'
import { cn, controlReset } from './utils'

type LibrarySelectionBarProps = {
  t: LibraryT
  count: number
  busy: boolean
  copyLabel: string
  vaultTags: PaperTag[]
  tagStateOf: (name: string) => TagState
  onToggleTag: (name: string, next: boolean) => Promise<boolean>
  onAddToChat: () => void
  onCopyCitations: () => void
  onExport: () => void
  onSetRead: (read: boolean) => void
  onDelete: () => void
  onClear: () => void
}

const action = cn(
  controlReset,
  'inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground',
  'hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
  'disabled:pointer-events-none disabled:opacity-50 data-[state=open]:bg-accent data-[state=open]:text-foreground',
)

/**
 * Floating batch-action pill (`be68d8953`). Stays mounted so it can fade out;
 * overlays the table bottom so selecting never shifts rows.
 */
export function LibrarySelectionBar(props: LibrarySelectionBarProps): ReactNode {
  const { t, count, busy } = props
  const show = count > 0
  const button = (label: string, icon: ReactNode, onClick: () => void, extra?: string): ReactNode => (
    <button type='button' className={cn(action, extra)} aria-label={label} title={label} disabled={busy || !show} onClick={onClick}>
      {icon}
    </button>
  )
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-3 z-[2] flex justify-center px-3 transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none',
        show ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0',
      )}
      aria-hidden={!show}
    >
      <div
        className='pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full border border-border bg-popover/95 py-0.5 pr-0.5 pl-3 text-popover-foreground shadow-lg backdrop-blur-xl'
        role='toolbar'
        aria-label={t('selectedCount', { count })}
      >
        <span className='mr-1 shrink-0 text-xs font-medium tabular-nums' aria-live='polite'>{t('selectedCount', { count })}</span>
        <span className='mx-0.5 h-4 w-px shrink-0 bg-border' aria-hidden />
        {button(t('addToChat'), <MessageSquarePlus className='size-3.5' aria-hidden />, props.onAddToChat)}
        {button(props.copyLabel, <ClipboardCopy className='size-3.5' aria-hidden />, props.onCopyCitations)}
        {button(t('exportEllipsis'), <FileDown className='size-3.5' aria-hidden />, props.onExport)}
        {button(t('markRead'), <Check className='size-3.5' aria-hidden />, () => { props.onSetRead(true) })}
        {button(t('markUnread'), <Circle className='size-3.5' aria-hidden />, () => { props.onSetRead(false) })}
        <Popover.Root>
          <Popover.Trigger asChild>
            <button type='button' className={action} aria-label={t('addTag')} title={t('addTag')} disabled={busy || !show}>
              <Tag className='size-3.5' aria-hidden />
            </button>
          </Popover.Trigger>
          <LibraryPopoverContent side='top' align='center' aria-label={t('addTag')} className='w-64'>
            <TagPicker t={t} tags={props.vaultTags} stateOf={props.tagStateOf} busy={busy} onToggle={props.onToggleTag} hint={t('tagApplyHint')} />
          </LibraryPopoverContent>
        </Popover.Root>
        {button(t('deletePaper'), <Trash2 className='size-3.5' aria-hidden />, props.onDelete, 'hover:text-destructive')}
        <span className='mx-0.5 h-4 w-px shrink-0 bg-border' aria-hidden />
        {button(t('clearSelection'), <X className='size-3.5' aria-hidden />, props.onClear)}
      </div>
    </div>
  )
}
