import { FileDown, FileInput, Loader2, MoreHorizontal, Plus, RefreshCw, Search } from 'lucide-react'
import { DropdownMenu, Popover } from 'radix-ui'
import { useRef, useState } from 'react'
import { Button } from './button'
import { Input } from './input'
import { controlButtonClass } from './library-columns'
import { LibraryMenuContent, LibraryMenuItem, LibraryPopoverContent } from './library-controls'
import type { LibraryT } from './papers'

type LibraryActionsProps = {
  t: LibraryT
  busy: boolean
  onImport: (text: string) => Promise<boolean>
  onDiscover: (keyword: string) => Promise<boolean>
  onImportBib: (file: File) => Promise<boolean>
  onExport: () => void
  onReload: () => void
}

/** Import drafts stay outside the catalog, so typing never re-renders paper rows. */
export function LibraryActions({ t, busy, onImport, onDiscover, onImportBib, onExport, onReload }: LibraryActionsProps) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'import' | 'discover'>('import')
  const [text, setText] = useState('')
  const [keyword, setKeyword] = useState('')
  const [pending, setPending] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const importTrigger = useRef<HTMLButtonElement>(null)
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const openDiscovery = useRef(false)
  const discovering = mode === 'discover'
  const value = discovering ? keyword : text
  const disabled = busy || pending

  return (
    <div className='flex items-center justify-end gap-0.5'>
      <input
        ref={fileInput}
        type='file'
        accept='.bib,.bibtex,text/plain'
        hidden
        disabled={busy}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file !== undefined) void onImportBib(file)
        }}
      />
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            ref={importTrigger}
            type='button'
            className={controlButtonClass()}
            aria-label={t('importAction')}
            title={t('importAction')}
            disabled={busy}
            onClick={() => { setMode('import') }}
          >
            <Plus className='size-3.5' aria-hidden />
          </button>
        </Popover.Trigger>
        <LibraryPopoverContent align='end' aria-label={t(discovering ? 'discoverAction' : 'importAction')} onCloseAutoFocus={(event) => {
          event.preventDefault()
          importTrigger.current?.focus({ preventScroll: true })
        }}>
          <div className='flex items-center gap-1 px-1 pb-2' role='tablist'>
            {(['import', 'discover'] as const).map(value => (
              <button
                key={value}
                type='button'
                role='tab'
                aria-selected={mode === value}
                className={`m-0 cursor-pointer rounded border-0 bg-transparent px-1.5 py-0.5 text-xs ${mode === value ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                onClick={() => { setMode(value) }}
              >
                {t(value === 'import' ? 'importAction' : 'discoverAction')}
              </button>
            ))}
          </div>
          <form
            className='flex gap-1.5'
            onSubmit={(event) => {
              event.preventDefault()
              if (disabled || value.trim() === '') return
              setPending(true)
              void (discovering ? onDiscover(value.trim()) : onImport(value.trim())).then((saved) => {
                if (!saved) return
                if (discovering) setKeyword('')
                else setText('')
                setOpen(false)
              }).finally(() => { setPending(false) })
            }}
          >
            <Input
              autoFocus
              value={value}
              placeholder={t(discovering ? 'discoverPlaceholder' : 'importPlaceholder')}
              aria-label={t(discovering ? 'discoverPlaceholder' : 'importPlaceholder')}
              onChange={(event) => {
                if (discovering) setKeyword(event.target.value)
                else setText(event.target.value)
              }}
              disabled={disabled}
              className='h-7 text-xs'
            />
            <Button type='submit' size='sm' disabled={disabled || value.trim() === ''} aria-busy={pending}>
              {pending ? <Loader2 className='size-3.5 animate-spin' aria-hidden /> : discovering ? <Search className='size-3.5' aria-hidden /> : null}
              {t(discovering ? 'discoverAction' : 'importAction')}
            </Button>
          </form>
          {pending ? (
            <p className='m-0 px-1 pt-2 text-caption text-muted-foreground' role='status'>{t(discovering ? 'discovering' : 'importing')}</p>
          ) : null}
        </LibraryPopoverContent>
      </Popover.Root>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button ref={menuTrigger} type='button' className={controlButtonClass()} aria-label={t('moreActions')} title={t('moreActions')}>
            <MoreHorizontal className='size-3.5' aria-hidden />
          </button>
        </DropdownMenu.Trigger>
        <LibraryMenuContent align='end' onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (openDiscovery.current) {
            openDiscovery.current = false
            setOpen(true)
          } else {
            menuTrigger.current?.focus({ preventScroll: true })
          }
        }}>
          <LibraryMenuItem disabled={busy} onSelect={onReload}>
            <RefreshCw aria-hidden />{t('refresh')}
          </LibraryMenuItem>
          <LibraryMenuItem disabled={busy} onSelect={() => {
            setMode('discover')
            // Transfer focus after the menu has released its modal layer.
            openDiscovery.current = true
          }}>
            <Search aria-hidden />{t('discoverAction')}
          </LibraryMenuItem>
          <DropdownMenu.Separator className='my-1 h-px bg-border' />
          <LibraryMenuItem disabled={busy} onSelect={() => { fileInput.current?.click() }}>
            <FileInput aria-hidden />{t('importBib')}
          </LibraryMenuItem>
          <LibraryMenuItem disabled={busy} onSelect={onExport}>
            <FileDown aria-hidden />{t('exportLibrary')}
          </LibraryMenuItem>
        </LibraryMenuContent>
      </DropdownMenu.Root>
    </div>
  )
}
