import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { BookMarked, Crop, ImageIcon, MessageSquareText, NotebookPen } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from './button'
import { cn } from './cn'
import type { ReaderDrawerTab } from './panels/reader-drawer'
import { PDF_CHROME_CHIP } from './pdf-chrome-surface'
import {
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

/** Top-right chrome: reading view, translation, region crop, side drawer tabs, and paper notes. */
export function PdfToolbar({
  notesOpen,
  onToggleNotes,
  regionSelectActive = false,
  onToggleRegionSelect,
  activeDrawerTab = null,
  onToggleDrawerTab,
  marksCount = 0,
  translation,
  t,
}: {
  notesOpen: boolean
  onToggleNotes?: () => void
  regionSelectActive?: boolean
  onToggleRegionSelect?: () => void
  activeDrawerTab?: ReaderDrawerTab | null
  onToggleDrawerTab?: (tab: ReaderDrawerTab) => void
  marksCount?: number
  comments?: readonly PdfComment[]
  onJumpToComment?: (id: string) => void
  translation: PdfToolbarTranslation
  t: PdfT
}): ReactNode {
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
            <TranslateProgress
              snapshot={translation.snapshot}
              onPause={translation.onPause}
              onRetry={translation.onRetry}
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
          {onToggleRegionSelect === undefined ? null : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon-xs"
                  data-region-select-toggle
                  variant={regionSelectActive ? 'secondary' : 'ghost'}
                  aria-pressed={regionSelectActive}
                  aria-label={t('regionSelect')}
                  onClick={onToggleRegionSelect}
                >
                  <Crop className={cn('size-3.5', regionSelectActive && 'text-primary')} aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('regionSelect')}</TooltipContent>
            </Tooltip>
          )}
          {onToggleDrawerTab === undefined ? null : (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="icon-xs"
                    data-drawer-toggle="figures"
                    variant={activeDrawerTab === 'figures' ? 'secondary' : 'ghost'}
                    aria-pressed={activeDrawerTab === 'figures'}
                    aria-label={t('drawerFigures')}
                    onClick={() => onToggleDrawerTab('figures')}
                  >
                    <ImageIcon className="size-3.5" aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{t('drawerFigures')}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="icon-xs"
                    data-drawer-toggle="references"
                    variant={activeDrawerTab === 'references' ? 'secondary' : 'ghost'}
                    aria-pressed={activeDrawerTab === 'references'}
                    aria-label={t('drawerReferences')}
                    onClick={() => onToggleDrawerTab('references')}
                  >
                    <BookMarked className="size-3.5" aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{t('drawerReferences')}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="icon-xs"
                    data-drawer-toggle="annotations"
                    variant={activeDrawerTab === 'annotations' ? 'secondary' : 'ghost'}
                    aria-pressed={activeDrawerTab === 'annotations'}
                    aria-label={t('drawerAnnotations')}
                    onClick={() => onToggleDrawerTab('annotations')}
                    className="relative"
                  >
                    <MessageSquareText className="size-3.5" aria-hidden />
                    {marksCount > 0 ? (
                      <span
                        aria-hidden
                        className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary"
                      />
                    ) : null}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{t('drawerAnnotations')}</TooltipContent>
              </Tooltip>
            </>
          )}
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
