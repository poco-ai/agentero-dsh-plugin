import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { NotebookPen } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from './button'
import { cn } from './cn'
import { PDF_CHROME_CHIP, PDF_FLOAT_CARD } from './pdf-chrome-surface'
import { PdfViewModeSwitch, TranslateMenu, TranslateProgress } from './translate-controls'
import type { PdfVariant, TranslateConfig } from './translate-config'
import type { TranslationSnapshot } from './translation/use-page-translation'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip'
import type { CompareSource, PdfViewMode } from './view-mode'

type PdfT = PropsLocale<'agentero.pdf'>['t']

export interface PdfComment {
  id: string
  page: number
  note: string
}

export interface PdfToolbarTranslation {
  mode: PdfViewMode
  onSelectMode: (mode: PdfViewMode) => void
  snapshot: TranslationSnapshot
  /** The live run is idle while 对照 shows a translated PDF sidecar. */
  live: boolean
  onPause: () => void
  onRetry: () => void
  config: TranslateConfig
  configError: string
  onPatchConfig: (patch: { targetLang?: string, provider?: string, presetId?: string }) => Promise<void>
  variants: readonly PdfVariant[]
  compareSource: CompareSource
  onCompareSource: (source: CompareSource) => void
}

/** Top-right chrome: reading view, translation, notes and comments. */
export function PdfToolbar({
  notesOpen,
  onToggleNotes,
  comments,
  onJumpToComment,
  translation,
  t,
}: {
  notesOpen: boolean
  onToggleNotes?: () => void
  comments: readonly PdfComment[]
  /** Scroll to the comment's mark on its page. */
  onJumpToComment?: (id: string) => void
  translation: PdfToolbarTranslation
  t: PdfT
}): ReactNode {
  const [commentsOpen, setCommentsOpen] = useState(false)
  useEffect(() => {
    if (!commentsOpen) return undefined
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setCommentsOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [commentsOpen])

  return (
    <div className="pointer-events-none absolute top-2 right-3 z-30 flex max-w-[calc(100%-1.5rem)] justify-end">
      <TooltipProvider>
        <div
          data-pdf-chrome
          className={cn(
            'pointer-events-auto flex h-7 min-w-0 items-center gap-0.5 rounded-lg p-0.5',
            PDF_CHROME_CHIP,
          )}
        >
          {translation.mode !== 'original' && translation.live ? (
            <TranslateProgress snapshot={translation.snapshot} onPause={translation.onPause} onRetry={translation.onRetry} t={t} />
          ) : null}
          <PdfViewModeSwitch mode={translation.mode} onSelect={translation.onSelectMode} t={t} />
          <TranslateMenu
            config={translation.config}
            configError={translation.configError}
            onPatch={translation.onPatchConfig}
            variants={translation.variants}
            compareSource={translation.compareSource}
            onCompareSource={translation.onCompareSource}
            t={t}
          />
          {onToggleNotes === undefined ? null : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" size="icon-xs" variant={notesOpen ? 'secondary' : 'ghost'}
                  aria-pressed={notesOpen} aria-label={t('notes')} onClick={onToggleNotes}>
                  <NotebookPen className="size-3.5" aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('notes')}</TooltipContent>
            </Tooltip>
          )}
          {comments.length === 0 ? null : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon-xs"
                  variant={commentsOpen ? 'secondary' : 'ghost'}
                  aria-expanded={commentsOpen}
                  aria-haspopup="dialog"
                  aria-label={t('comments')}
                  onClick={() => { setCommentsOpen(open => !open) }}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    setCommentsOpen(true)
                  }}
                >
                  <span className="size-2.5 rounded-full bg-red-500 shadow-[0_0_0_2px_rgba(255,255,255,0.85)]" aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('comments')}</TooltipContent>
            </Tooltip>
          )}
        </div>
      </TooltipProvider>
      {comments.length === 0 || !commentsOpen ? null : (
        <div
          role="dialog"
          aria-label={t('comments')}
          data-pdf-chrome
          className={cn('pointer-events-auto absolute top-full right-0 mt-1 max-h-72 w-64 overflow-y-auto p-2', PDF_FLOAT_CARD)}
          onContextMenu={(event) => { event.preventDefault() }}
        >
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {comments.map(comment => (
              <li key={comment.id} className="text-sm leading-relaxed">
                <button
                  type="button"
                  className="flex w-full flex-col items-start rounded-md px-1 py-0.5 text-left outline-none hover:bg-accent focus-visible:bg-accent"
                  onClick={() => { onJumpToComment?.(comment.id) }}
                >
                  <span className="text-xs text-muted-foreground">{t('commentPage').replace('{page}', String(comment.page))}</span>
                  <span className="m-0 whitespace-pre-wrap break-words text-foreground/90">{comment.note}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
