import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { NotebookPen } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from './button'
import { cn } from './cn'
import { PDF_CHROME_CHIP } from './pdf-chrome-surface'
import {
  PdfTranslateStaleButton,
  PdfViewModeSwitch,
  TranslateMenu,
  TranslateProgress,
  type PdfExportStatus,
} from './translate-controls'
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
  onRetranslateStale?: () => void
  onCancelRetranslate?: () => void
  config: TranslateConfig
  configError: string
  onPatchConfig: (patch: { targetLang?: string, provider?: string, presetId?: string }) => Promise<void>
  variants: readonly PdfVariant[]
  compareSource: CompareSource
  onCompareSource: (source: CompareSource) => void
  sourcePeekEnabled?: boolean
  onToggleSourcePeek?: (next: boolean) => void
  exportStatus?: PdfExportStatus
  onExportTranslatedPdf?: () => void
  onCancelExport?: () => void
  onDownloadExportedPdf?: () => void
}

/**
 * Top-right chrome mirroring Motif `pdf-toolbar.tsx`:
 * compact reading view switch, translation meter/settings, and paper notes toggle.
 * Outline / references / figures / annotations live in `PdfLeftToolbar`;
 * region crop lives in `PdfBottomBar`.
 */
export function PdfToolbar({
  notesOpen,
  onToggleNotes,
  translation,
  t,
}: {
  notesOpen: boolean
  onToggleNotes?: () => void
  comments?: readonly PdfComment[]
  onJumpToComment?: (id: string) => void
  translation: PdfToolbarTranslation
  t: PdfT
}): ReactNode {
  return (
    <div className="pointer-events-none absolute top-2 right-3 z-20 flex max-w-[calc(100%-1.5rem)] justify-end">
      <TooltipProvider delayDuration={200}>
        <div
          data-pdf-chrome
          className={cn(
            'pointer-events-auto flex h-7 min-w-0 items-center gap-0.5 rounded-lg p-0.5',
            PDF_CHROME_CHIP,
          )}
        >
          {translation.mode !== 'original' && translation.live ? (
            <TranslateProgress
              snapshot={translation.snapshot}
              onPause={translation.onPause}
              onRetry={translation.onRetry}
              onCancelRetranslate={translation.onCancelRetranslate}
              t={t}
            />
          ) : null}
          {translation.mode !== 'original'
            && translation.live
            && !translation.snapshot.running
            && !translation.snapshot.retranslating
            && translation.snapshot.staleProvider
            && translation.onRetranslateStale !== undefined ? (
              <PdfTranslateStaleButton
                mixed={translation.snapshot.mixedProvider}
                onClick={translation.onRetranslateStale}
                t={t}
              />
            ) : null}
          <PdfViewModeSwitch mode={translation.mode} onSelect={translation.onSelectMode} t={t} />
          <TranslateMenu
            config={translation.config}
            configError={translation.configError}
            onPatch={translation.onPatchConfig}
            variants={translation.variants}
            compareSource={translation.compareSource}
            onCompareSource={translation.onCompareSource}
            sourcePeekEnabled={translation.sourcePeekEnabled}
            onToggleSourcePeek={translation.onToggleSourcePeek}
            exportStatus={translation.exportStatus}
            onExportTranslatedPdf={translation.onExportTranslatedPdf}
            onCancelExport={translation.onCancelExport}
            onDownloadExportedPdf={translation.onDownloadExportedPdf}
            t={t}
          />
          {onToggleNotes === undefined ? null : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon-xs"
                  variant={notesOpen ? 'secondary' : 'ghost'}
                  aria-pressed={notesOpen}
                  aria-label={t('notes')}
                  onClick={onToggleNotes}
                >
                  <NotebookPen className="size-3.5" aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('notes')}</TooltipContent>
            </Tooltip>
          )}
        </div>
      </TooltipProvider>
    </div>
  )
}
