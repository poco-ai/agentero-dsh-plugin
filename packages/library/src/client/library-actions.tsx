import { Compass, FileDown, FileInput, FileUp, Loader2, MoreHorizontal, Plus, RefreshCw, Search, Trash2 } from 'lucide-react'
import { DropdownMenu, Popover } from 'radix-ui'
import { useImperativeHandle, useRef, useState, type Ref } from 'react'
import { Button } from './button'
import { controlButtonClass } from './library-columns'
import { LibraryMenuContent, LibraryMenuItem, LibraryPopoverContent } from './library-controls'
import { readImportableFiles } from './library-pdf-drop-surface'
import { ONLINE_SEARCH_SCOPES, type LibraryT, type OnlineSearchScope, type PdfImportFile } from './papers'
import { cn, controlReset } from './utils'

export type LibraryCommands = {
  importPdf(): void
  open(mode: 'import' | 'discover', query?: string): void
}

type LibraryActionsProps = {
  commands: Ref<LibraryCommands>
  hasVault: boolean
  t: LibraryT
  busy: boolean
  onImport: (text: string) => Promise<boolean>
  onDiscover: (keyword: string) => Promise<boolean>
  onSearchOnline?: (query: string, scope: OnlineSearchScope) => Promise<boolean>
  onImportBib: (file: File) => Promise<boolean>
  onImportPdfs: (files: PdfImportFile[]) => Promise<boolean>
  onExport: () => void
  onOpenTrash: () => void
  onReload: () => void
}

const SCOPE_LABEL_KEYS: Record<OnlineSearchScope, 'searchScopeAll' | 'searchScopeScholarly' | 'searchScopeOpenAccess' | 'searchScopeBiomedical'> = {
  all: 'searchScopeAll',
  scholarly: 'searchScopeScholarly',
  'open-access': 'searchScopeOpenAccess',
  biomedical: 'searchScopeBiomedical',
}

/** Import drafts stay outside the catalog, so typing never re-renders paper rows. */
export function LibraryActions({
  t,
  commands,
  hasVault,
  busy,
  onImport,
  onDiscover,
  onSearchOnline,
  onImportBib,
  onImportPdfs,
  onExport,
  onOpenTrash,
  onReload,
}: LibraryActionsProps) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'import' | 'discover'>('import')
  const [searchEngine, setSearchEngine] = useState<'multi' | 'arxiv'>(() => (onSearchOnline ? 'multi' : 'arxiv'))
  const [searchScope, setSearchScope] = useState<OnlineSearchScope>('all')
  const [text, setText] = useState('')
  const [keyword, setKeyword] = useState('')
  const [pending, setPending] = useState(false)
  const bibInput = useRef<HTMLInputElement>(null)
  const pdfInput = useRef<HTMLInputElement>(null)
  const importTrigger = useRef<HTMLButtonElement>(null)
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const discoveryTrigger = useRef<HTMLButtonElement>(null)
  const discovering = mode === 'discover'
  const usingMultiSearch = discovering && searchEngine === 'multi' && onSearchOnline !== undefined
  const value = discovering ? keyword : text
  const [progress, setProgress] = useState('')
  const cancel = useRef(false)
  const disabled = !hasVault || busy || pending || progress !== ''
  useImperativeHandle(commands, () => ({
    importPdf() { pdfInput.current?.click() },
    open(nextMode, query) {
      setMode(nextMode)
      if (query !== undefined) setKeyword(query)
      setOpen(true)
    },
  }), [])

  return (
    <div className='desk-actions'>
      <input
        ref={bibInput}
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
      <input
        ref={pdfInput}
        data-library-pdf-input
        type='file'
        accept='.pdf,application/pdf'
        multiple
        hidden
        disabled={busy}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          if (files.length === 0) return
          cancel.current = false
          void (async () => {
            try {
              for (const [i, file] of files.entries()) {
                if (cancel.current) break
                setProgress(`${i + 1}/${files.length} · ${file.name}`)
                const { pdfs } = await readImportableFiles([file])
                if (cancel.current || !pdfs.length || !await onImportPdfs(pdfs)) break
              }
            } finally { setProgress('') }
          })()
        }}
      />
      {progress && <button className="max-w-32 truncate" type="button" onClick={() => { cancel.current = true }} title={t('cancel')}>
        {progress} ×
      </button>}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Anchor asChild>
          <div className="flex items-center gap-1.5">
            <button type="button" ref={discoveryTrigger} className="desk-discover"
              title={t('discoverAction')} aria-label={t('discoverAction')} disabled={disabled}
              aria-expanded={open && discovering} onClick={() => { setMode('discover'); setOpen(!open || !discovering) }}>
              <Compass /><span>{t('discoverAction')}</span>
            </button>
            <button type="button" ref={importTrigger} className="desk-import"
              title={t('importAction')} aria-label={t('importAction')} disabled={disabled}
              aria-expanded={open && !discovering} onClick={() => { setMode('import'); setOpen(!open || discovering) }}>
              <Plus /><span>{t('importAction')}</span>
            </button>
          </div>
        </Popover.Anchor>
        <LibraryPopoverContent align='end' className='w-96 p-3' onInteractOutside={event => {
          const target = event.target
          if (target instanceof Node && (importTrigger.current?.contains(target) || discoveryTrigger.current?.contains(target))) event.preventDefault()
        }} aria-label={t(discovering ? 'discoverAction' : 'importAction')} onCloseAutoFocus={(event) => {
          event.preventDefault()
          const trigger = discovering ? discoveryTrigger : importTrigger
          trigger.current?.focus({ preventScroll: true })
        }}>
          <div className='flex items-center justify-between gap-1 px-1 pb-2' role='tablist'>
            <div className='flex items-center gap-1'>
              {(['import', 'discover'] as const).map(tab => (
                <button
                  key={tab}
                  type='button'
                  role='tab'
                  aria-selected={mode === tab}
                  className={`m-0 cursor-pointer rounded border-0 bg-transparent px-1.5 py-0.5 text-xs ${mode === tab ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                  onClick={() => { setMode(tab) }}
                >
                  {t(tab === 'import' ? 'importAction' : 'discoverAction')}
                </button>
              ))}
            </div>
          </div>
          {!discovering && (
            <div className="desk-files">
              <button type="button" disabled={disabled} onClick={() => { setOpen(false); pdfInput.current?.click() }}>
                <FileUp />{t('importPdf')}
              </button>
              <button type="button" disabled={disabled} onClick={() => { setOpen(false); bibInput.current?.click() }}>
                <FileInput />{t('importBib')}
              </button>
            </div>
          )}
          {discovering && onSearchOnline !== undefined ? (
            <div className='flex flex-wrap items-center justify-between gap-1 px-1 pb-2 text-[11px]'>
              <div className='inline-flex items-center rounded border border-border/60 bg-muted/40 p-0.5'>
                {(['multi', 'arxiv'] as const).map(engine => (
                  <button
                    key={engine}
                    type='button'
                    disabled={disabled}
                    aria-pressed={searchEngine === engine}
                    onClick={() => { setSearchEngine(engine) }}
                    className={cn(
                      controlReset,
                      'cursor-pointer rounded px-1.5 py-0.5 text-[11px]',
                      searchEngine === engine ? 'bg-background font-medium text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {t(engine === 'multi' ? 'searchModeMulti' : 'searchModeArxiv')}
                  </button>
                ))}
              </div>
              {usingMultiSearch ? (
                <select
                  aria-label={t('searchScopeLabel')}
                  disabled={disabled}
                  value={searchScope}
                  onChange={(event) => { setSearchScope(event.target.value as OnlineSearchScope) }}
                  className='h-6 rounded border border-border bg-background px-1.5 text-[11px] text-foreground'
                >
                  {ONLINE_SEARCH_SCOPES.map(scope => (
                    <option key={scope} value={scope}>{t(SCOPE_LABEL_KEYS[scope])}</option>
                  ))}
                </select>
              ) : null}
            </div>
          ) : null}
          <form
            className='flex gap-1.5'
            onSubmit={(event) => {
              event.preventDefault()
              if (disabled || value.trim() === '') return
              setPending(true)
              const action = usingMultiSearch
                ? onSearchOnline(value.trim(), searchScope)
                : discovering
                  ? onDiscover(value.trim())
                  : onImport(value.trim())
              void action.then((saved) => {
                if (!saved) return
                if (discovering) setKeyword('')
                else setText('')
                setOpen(false)
              }).finally(() => { setPending(false) })
            }}
          >
            <textarea rows={discovering ? 1 : 3}
              autoFocus
              onKeyDown={event => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
                event.preventDefault()
                event.currentTarget.form?.requestSubmit()
              }}
              value={value}
              placeholder={t(usingMultiSearch ? 'searchOnlinePlaceholder' : discovering ? 'discoverPlaceholder' : 'importPlaceholder')}
              aria-label={t(usingMultiSearch ? 'searchOnlinePlaceholder' : discovering ? 'discoverPlaceholder' : 'importPlaceholder')}
              onChange={(event) => {
                if (discovering) setKeyword(event.target.value)
                else setText(event.target.value)
              }}
              disabled={disabled}
              className='min-w-0 flex-1 resize-none rounded-md border border-border bg-background px-2 py-1.5 text-sm'
            />
            <Button type='submit' size='sm' disabled={disabled || value.trim() === ''} aria-busy={pending}>
              {pending ? <Loader2 className='size-3.5 animate-spin' aria-hidden /> : discovering ? <Search className='size-3.5' aria-hidden /> : null}
              {t(discovering ? 'discoverAction' : 'importAction')}
            </Button>
          </form>
          {pending ? (
            <p className='m-0 px-1 pt-2 text-caption text-muted-foreground' role='status'>{t(usingMultiSearch ? 'searchingOnline' : discovering ? 'discovering' : 'importing')}</p>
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
          menuTrigger.current?.focus({ preventScroll: true })
        }}>
          <LibraryMenuItem disabled={busy} onSelect={onReload}>
            <RefreshCw aria-hidden />{t('refresh')}
          </LibraryMenuItem>
          <DropdownMenu.Separator className='my-1 h-px bg-border' />
          <LibraryMenuItem disabled={disabled} onSelect={() => { pdfInput.current?.click() }}>
            <FileUp aria-hidden />{t('importPdf')}
          </LibraryMenuItem>
          <LibraryMenuItem disabled={disabled} onSelect={() => { bibInput.current?.click() }}>
            <FileInput aria-hidden />{t('importBib')}
          </LibraryMenuItem>
          <LibraryMenuItem disabled={disabled} onSelect={onExport}>
            <FileDown aria-hidden />{t('exportLibrary')}
          </LibraryMenuItem>
          <DropdownMenu.Separator className='my-1 h-px bg-border' />
          <LibraryMenuItem disabled={disabled} onSelect={onOpenTrash}>
            <Trash2 aria-hidden />{t('trashTitle')}
          </LibraryMenuItem>
        </LibraryMenuContent>
      </DropdownMenu.Root>
    </div>
  )
}
