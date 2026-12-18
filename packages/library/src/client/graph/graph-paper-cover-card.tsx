// Ported from motif (Copyright (c) 2026 poco-ai, MIT).

import {
  BookOpen,
  Download,
  FileText,
  Languages,
  Loader2,
  X,
} from 'lucide-react'
import { Tooltip } from 'radix-ui'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { LibraryT } from '../papers'
import { cn, controlReset } from '../utils'
import { formatAuthors } from './index'

export interface RelatedPaperItem {
  id: string
  title: string
  subtitle?: string
  onClick: () => void
  onOpen?: () => void
}

export interface GraphPaperCoverCardProps {
  t: LibraryT
  paperId?: string
  title: string
  authors: readonly string[]
  year?: number | null
  venue?: string | null
  abstract?: string | null
  citationCount: number | null
  paperPath?: string | null
  loadThumbnail?: (ref: string, signal?: AbortSignal) => Promise<Blob | null>
  translateText?: (text: string, signal?: AbortSignal) => Promise<string>
  onNotifyError?: (message: string) => void
  isExternal?: boolean
  statusLabel?: string
  extraStats?: ReactNode
  onOpenPdf?: () => void
  openPdfLabel?: string
  onOpenNotes?: () => void
  openNotesLabel?: string
  onImport?: () => void
  importLabel?: string
  importing?: boolean
  importDisabled?: boolean
  onClose: () => void
  closeLabel: string
  citedLabel: string
  relatedTitle: string
  relatedPapers: readonly RelatedPaperItem[]
}

function CoverTooltip({
  label,
  side = 'bottom',
  children,
}: {
  label: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  children: ReactNode
}): ReactNode {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side={side}
          sideOffset={4}
          className='agentero-library agentero-surface z-50 rounded-md bg-foreground px-2 py-1 text-[11px] font-medium text-background shadow-md select-none'
        >
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

function CoverActionButton({
  label,
  onClick,
  disabled,
  active,
  children,
}: {
  label: string
  onClick?: () => void
  disabled?: boolean
  active?: boolean
  children: ReactNode
}): ReactNode {
  return (
    <CoverTooltip label={label} side='bottom'>
      <button
        type='button'
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          controlReset,
          'flex size-7 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-black/55 text-white/95 backdrop-blur-md transition-colors hover:bg-black/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70 disabled:cursor-not-allowed disabled:opacity-50',
          active && 'border-white/40 bg-black/80',
        )}
      >
        {children}
      </button>
    </CoverTooltip>
  )
}

export function GraphPaperCoverCard({
  t,
  paperId,
  title,
  authors,
  year = null,
  venue,
  abstract,
  citationCount,
  paperPath,
  loadThumbnail,
  translateText,
  onNotifyError,
  isExternal = false,
  statusLabel,
  extraStats,
  onOpenPdf,
  openPdfLabel = 'Open',
  onOpenNotes,
  openNotesLabel = 'Notes',
  onImport,
  importLabel = 'Import',
  importing = false,
  importDisabled = false,
  onClose,
  closeLabel,
  citedLabel,
  relatedTitle,
  relatedPapers,
}: GraphPaperCoverCardProps): ReactNode {
  const [coverUrl, setCoverUrl] = useState<string | null>(null)
  const [translation, setTranslation] = useState<string | null>(null)
  const [showTranslation, setShowTranslation] = useState(false)
  const [translating, setTranslating] = useState(false)
  const translateSeqRef = useRef(0)
  const translateAbortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  const trimmedAbstract = abstract?.trim() ?? ''

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      translateAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    void paperId
    void trimmedAbstract
    translateSeqRef.current += 1
    translateAbortRef.current?.abort()
    translateAbortRef.current = null
    setTranslation(null)
    setShowTranslation(false)
    setTranslating(false)
  }, [paperId, trimmedAbstract])

  async function handleTranslateAbstract(): Promise<void> {
    if (!trimmedAbstract || translating || !translateText) return
    if (translation !== null) {
      setShowTranslation(prev => !prev)
      return
    }
    translateAbortRef.current?.abort()
    const controller = new AbortController()
    translateAbortRef.current = controller
    const seq = ++translateSeqRef.current
    setTranslating(true)
    try {
      const result = await translateText(trimmedAbstract, controller.signal)
      if (!mountedRef.current || controller.signal.aborted || translateSeqRef.current !== seq) return
      setTranslation(result)
      setShowTranslation(true)
    } catch (error) {
      if (mountedRef.current && !controller.signal.aborted && translateSeqRef.current === seq) {
        const msg = error instanceof Error && error.message.trim() !== ''
          ? error.message
          : t('actionFailed')
        onNotifyError?.(msg)
      }
    } finally {
      if (mountedRef.current && translateSeqRef.current === seq) {
        setTranslating(false)
      }
    }
  }

  const canLoadCover = !isExternal && Boolean(paperPath) && Boolean(loadThumbnail)

  useEffect(() => {
    setCoverUrl(null)
    if (!canLoadCover || !paperPath || !loadThumbnail) return undefined

    const controller = new AbortController()
    let objectUrl: string | null = null

    void loadThumbnail(paperPath, controller.signal)
      .then((cover) => {
        if (!cover || controller.signal.aborted) return
        objectUrl = URL.createObjectURL(cover)
        setCoverUrl(objectUrl)
      })
      .catch(() => {
        // Cover thumbnail is best effort; fallback texture remains visible.
      })

    return () => {
      controller.abort()
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }, [canLoadCover, paperPath, loadThumbnail])

  const authorsText = formatAuthors(authors)
  const venueYearText = [venue?.trim() || null, year !== null ? String(year) : null]
    .filter(Boolean)
    .join(' · ')
  const visibleRelated = relatedPapers.slice(0, 3)

  return (
    <div className='flex flex-col'>
      <div
        className={cn(
          'relative h-52 w-full shrink-0 overflow-hidden select-none',
          isExternal
            ? 'bg-gradient-to-br from-slate-800 via-slate-900 to-zinc-950'
            : 'bg-gradient-to-br from-slate-800 via-blue-950/85 to-slate-950',
        )}
      >
        {!coverUrl ? (
          <div
            aria-hidden
            className='pointer-events-none absolute inset-0 flex flex-col justify-between p-3.5'
            style={{
              backgroundImage:
                'radial-gradient(rgba(255,255,255,0.09) 1px, transparent 1px)',
              backgroundSize: '14px 14px',
            }}
          >
            <div className='mt-8 flex items-center gap-2 text-white/25'>
              <FileText className='size-8 stroke-[1.2]' />
              {venueYearText ? (
                <span className='truncate font-mono text-[11px] tracking-wider uppercase'>
                  {venueYearText}
                </span>
              ) : null}
            </div>
          </div>
        ) : (
          <img
            src={coverUrl}
            alt=''
            draggable={false}
            className='pointer-events-none absolute inset-0 h-full w-full bg-white object-cover object-top'
          />
        )}

        <div
          aria-hidden
          className='pointer-events-none absolute inset-0 bg-gradient-to-t from-black/88 via-black/42 to-black/15'
        />

        {citationCount !== null ? (
          <div className='absolute top-2.5 left-2.5 z-10 flex items-center gap-1.5 rounded-full border border-white/15 bg-black/55 px-2.5 py-0.5 text-[10.5px] font-medium text-white/95 tabular-nums backdrop-blur-md'>
            <span className='text-white/75'>{citedLabel}</span>
            <span>{citationCount.toLocaleString()}</span>
          </div>
        ) : isExternal && statusLabel ? (
          <div className='absolute top-2.5 left-2.5 z-10 flex max-w-[140px] items-center gap-1.5 rounded-full border border-white/15 bg-black/50 px-2 py-0.5 text-[10.5px] font-medium text-white/90 backdrop-blur-md'>
            <span
              aria-hidden
              className='size-1.5 shrink-0 rounded-full border border-dashed border-white/75'
            />
            <span className='truncate'>{statusLabel}</span>
          </div>
        ) : null}

        <Tooltip.Provider delayDuration={300}>
          <div className='absolute top-2.5 right-2.5 z-10 flex items-center gap-1'>
            {!isExternal ? (
              <>
                {onOpenPdf ? (
                  <CoverActionButton label={openPdfLabel} onClick={onOpenPdf}>
                    <BookOpen className='size-3.5' aria-hidden />
                  </CoverActionButton>
                ) : null}
                {onOpenNotes ? (
                  <CoverActionButton label={openNotesLabel} onClick={onOpenNotes}>
                    <FileText className='size-3.5' aria-hidden />
                  </CoverActionButton>
                ) : null}
              </>
            ) : onImport ? (
              <CoverActionButton
                label={importLabel}
                onClick={onImport}
                disabled={importing || importDisabled}
              >
                {importing ? (
                  <Loader2 className='size-3.5 animate-spin' aria-hidden />
                ) : (
                  <Download className='size-3.5' aria-hidden />
                )}
              </CoverActionButton>
            ) : null}

            {trimmedAbstract && translateText ? (
              <CoverActionButton
                label={
                  translating
                    ? t('graphTranslatingAbstract')
                    : showTranslation && translation !== null
                      ? t('graphShowOriginalAbstract')
                      : t('graphTranslateAbstract')
                }
                disabled={translating}
                active={showTranslation && translation !== null}
                onClick={() => void handleTranslateAbstract()}
              >
                {translating ? (
                  <Loader2 className='size-3.5 animate-spin' aria-hidden />
                ) : (
                  <Languages className='size-3.5' aria-hidden />
                )}
              </CoverActionButton>
            ) : null}

            <CoverActionButton label={closeLabel} onClick={onClose}>
              <X className='size-3.5' aria-hidden />
            </CoverActionButton>
          </div>
        </Tooltip.Provider>

        <div className='absolute inset-x-0 bottom-0 px-3.5 pt-7 pb-3'>
          <h3 className='m-0 line-clamp-3 text-[13.5px] leading-snug font-semibold tracking-tight text-white [overflow-wrap:anywhere] drop-shadow-sm'>
            {title}
          </h3>
        </div>
      </div>

      <div className='space-y-2.5 p-3.5 text-xs'>
        {authorsText ? (
          <p
            className='m-0 line-clamp-2 leading-relaxed text-muted-foreground'
            title={authorsText}
          >
            {authorsText}
          </p>
        ) : null}

        {venueYearText || extraStats ? (
          <div className='flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground tabular-nums'>
            {venueYearText ? <span className='truncate'>{venueYearText}</span> : null}
            {extraStats}
          </div>
        ) : null}

        {trimmedAbstract ? (
          <div className='space-y-1.5'>
            <div className='flex items-center justify-between gap-2'>
              <h4 className='m-0 text-[11px] font-semibold tracking-wide text-muted-foreground'>
                {t('graphAbstract')}
              </h4>
              {translateText ? (
                <button
                  type='button'
                  disabled={translating}
                  onClick={() => void handleTranslateAbstract()}
                  className={cn(
                    controlReset,
                    'inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60',
                    showTranslation &&
                      translation !== null &&
                      'bg-muted/70 text-foreground',
                  )}
                >
                  {translating ? (
                    <Loader2 className='size-3 animate-spin' aria-hidden />
                  ) : (
                    <Languages className='size-3' aria-hidden />
                  )}
                  <span>
                    {translating
                      ? t('graphTranslatingAbstract')
                      : showTranslation && translation !== null
                        ? t('graphShowOriginalAbstract')
                        : translation !== null
                          ? t('graphShowTranslatedAbstract')
                          : t('graphTranslateAbstract')}
                  </span>
                </button>
              ) : null}
            </div>
            <p className='m-0 text-[11.5px] leading-relaxed whitespace-pre-wrap text-muted-foreground'>
              {showTranslation && translation !== null
                ? translation
                : trimmedAbstract}
            </p>
          </div>
        ) : null}

        {visibleRelated.length > 0 ? (
          <div className='pt-1'>
            <h4 className='m-0 text-[11px] font-semibold tracking-wide text-muted-foreground'>
              {relatedTitle}
            </h4>
            <Tooltip.Provider delayDuration={300}>
              <div className='mt-1.5 space-y-1.5'>
                {visibleRelated.map(peer => (
                  <div
                    key={peer.id}
                    className='flex items-center gap-2 rounded-lg border border-border/60 bg-muted/25 px-2.5 py-1.5 transition-colors hover:border-border hover:bg-muted/65'
                  >
                    <button
                      type='button'
                      title={peer.title}
                      onClick={peer.onClick}
                      className={cn(
                        controlReset,
                        'min-w-0 flex-1 cursor-pointer text-left',
                      )}
                    >
                      <span className='line-clamp-2 block text-xs font-medium text-foreground'>
                        {peer.title}
                      </span>
                      {peer.subtitle ? (
                        <span className='block truncate text-[10.5px] text-muted-foreground'>
                          {peer.subtitle}
                        </span>
                      ) : null}
                    </button>
                    {peer.onOpen ? (
                      <CoverTooltip label={openPdfLabel} side='left'>
                        <button
                          type='button'
                          aria-label={openPdfLabel}
                          title={openPdfLabel}
                          onClick={peer.onOpen}
                          className={cn(
                            controlReset,
                            'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background/80 hover:text-foreground',
                          )}
                        >
                          <BookOpen className='size-3.5' aria-hidden />
                        </button>
                      </CoverTooltip>
                    ) : null}
                  </div>
                ))}
              </div>
            </Tooltip.Provider>
          </div>
        ) : null}
      </div>
    </div>
  )
}
