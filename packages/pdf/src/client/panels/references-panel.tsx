import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import {
  AlertTriangle,
  ArrowUpRight,
  BookCheck,
  BookMarked,
  Check,
  CheckCircle2,
  CircleSlash,
  Copy,
  Import,
  Loader2,
  MapPin,
  ShieldCheck,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '../button'
import {
  hasMatchedCitationMetadata,
  matchedRecordBibtex,
  type CitationVerdictStatus,
  type PdfCitationCheckResult,
  type PdfReferenceItem,
} from '../citations'
import { cn } from '../cn'

type PdfT = PropsLocale<'agentero.pdf'>['t']

type StatusFilter = 'all' | CitationVerdictStatus

/** Keyboard focus ring for bare controls: filter pills, inline links, copy/expand actions. */
const FOCUS_RING = 'rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-ring'

const LONG_MESSAGE_CHARS = 160

/**
 * Settled citation check verdicts always render static, color-coded icons and
 * readable labels (never a progress spinner).
 */
const VERDICT_LOOK: Record<CitationVerdictStatus, {
  icon: typeof CheckCircle2
  badgeClass: string
  cardEdgeClass: string
  labelKey: 'referencesFilterVerified' | 'referencesFilterSuspect' | 'referencesFilterNotFound' | 'referencesOffline' | 'referencesUnavailable'
}> = {
  verified: {
    icon: CheckCircle2,
    badgeClass: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
    cardEdgeClass: 'border-l-2 border-l-emerald-500/60',
    labelKey: 'referencesFilterVerified',
  },
  suspect: {
    icon: AlertTriangle,
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
    cardEdgeClass: 'border-l-2 border-l-amber-500',
    labelKey: 'referencesFilterSuspect',
  },
  offline: {
    icon: CircleSlash,
    badgeClass: 'bg-muted text-muted-foreground',
    cardEdgeClass: 'border-l-2 border-l-border',
    labelKey: 'referencesOffline',
  },
  unavailable: {
    icon: AlertTriangle,
    badgeClass: 'bg-muted text-muted-foreground',
    cardEdgeClass: 'border-l-2 border-l-border',
    labelKey: 'referencesUnavailable',
  },
  not_found: {
    icon: CircleSlash,
    badgeClass: 'bg-destructive/10 text-destructive',
    cardEdgeClass: 'border-l-2 border-l-destructive',
    labelKey: 'referencesFilterNotFound',
  },
}

async function copyText(
  text: string,
  onCopyText?: (value: string) => Promise<void> | void,
): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      if (onCopyText) {
        await onCopyText(text)
        return
      }
      throw new Error('Clipboard write failed')
    }
  }
  if (onCopyText) {
    await onCopyText(text)
    return
  }
  throw new Error('Clipboard unavailable')
}

function formatVerdictDetails(
  verdict: PdfCitationCheckResult,
  ref: PdfReferenceItem,
): string {
  const lines: string[] = []
  const title = verdict.matchedTitle ?? ref.title ?? ref.raw
  if (title) lines.push(title)
  if (verdict.issues && verdict.issues.length > 0) {
    for (const issue of verdict.issues) {
      lines.push(issue.field ? `[${issue.field}] ${issue.message}` : issue.message)
    }
  } else if (verdict.message) {
    lines.push(verdict.message)
  }
  const doi = verdict.doi ?? ref.doi
  const arxivId = verdict.arxivId ?? ref.arxivId
  const link = verdict.url ?? (doi ? `https://doi.org/${doi}` : arxivId ? `https://arxiv.org/abs/${arxivId}` : ref.url)
  if (link) lines.push(link)
  return lines.join('\n')
}

export function ReferencesPanel({
  references,
  loading,
  verdicts,
  checking,
  checkError,
  onRunCheck,
  onImportReference,
  onOpenPaper,
  onJumpToReference,
  onCopyText,
  t,
}: {
  references: readonly PdfReferenceItem[]
  loading: boolean
  verdicts: ReadonlyMap<string, PdfCitationCheckResult>
  checking: boolean
  checkError: string
  onRunCheck: (online: boolean) => void
  onImportReference: (item: PdfReferenceItem) => Promise<void>
  onOpenPaper: (paperPath: string) => void
  onJumpToReference: (item: PdfReferenceItem) => void
  onCopyText?: (text: string) => Promise<void> | void
  t: PdfT
}): ReactNode {
  const [online, setOnline] = useState(false)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [importingIds, setImportingIds] = useState<Set<string>>(() => new Set())
  const [importedIds, setImportedIds] = useState<Set<string>>(() => new Set())
  const [importError, setImportError] = useState('')
  const [copyError, setCopyError] = useState('')
  const [copiedBibtexId, setCopiedBibtexId] = useState<string | null>(null)
  const [copiedDetailsId, setCopiedDetailsId] = useState<string | null>(null)
  const [expandedIssueIds, setExpandedIssueIds] = useState<Set<string>>(() => new Set())
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => {
    if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
  }, [])

  const counts = useMemo(() => {
    let verified = 0
    let suspect = 0
    let notFound = 0
    let offline = 0
    let unavailable = 0
    for (const ref of references) {
      const v = verdicts.get(ref.id)
      if (!v) continue
      if (v.status === 'verified') verified += 1
      else if (v.status === 'suspect') suspect += 1
      else if (v.status === 'offline') offline += 1
      else if (v.status === 'unavailable') unavailable += 1
      else notFound += 1
    }
    return { total: references.length, verified, suspect, notFound, offline, unavailable, checked: verdicts.size > 0 }
  }, [references, verdicts])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return references.filter((ref) => {
      const verdict = verdicts.get(ref.id)
      if (statusFilter !== 'all') {
        if (!verdict || verdict.status !== statusFilter) return false
      }
      if (needle === '') return true
      const haystack = [
        ref.display,
        ref.title,
        ref.raw,
        ref.venue,
        ref.year,
        ref.doi,
        ref.arxivId,
        ...ref.authors,
        verdict?.matchedTitle,
        verdict?.venue,
        verdict?.message,
        ...(verdict?.issues?.map(i => i.message) ?? []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(needle)
    })
  }, [references, verdicts, statusFilter, query])

  const handleImport = async (ref: PdfReferenceItem): Promise<void> => {
    setImportError('')
    setImportingIds(prev => new Set(prev).add(ref.id))
    try {
      await onImportReference(ref)
      setImportedIds(prev => new Set(prev).add(ref.id))
    } catch (cause) {
      setImportError(cause instanceof Error && cause.message !== '' ? cause.message : t('referencesImportFailed'))
    } finally {
      setImportingIds((prev) => {
        const next = new Set(prev)
        next.delete(ref.id)
        return next
      })
    }
  }

  const handleCopy = async (kind: 'bibtex' | 'details', refId: string, text: string): Promise<void> => {
    setCopyError('')
    try {
      await copyText(text, onCopyText)
      if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
      if (kind === 'bibtex') {
        setCopiedBibtexId(refId)
        setCopiedDetailsId(null)
      } else {
        setCopiedDetailsId(refId)
        setCopiedBibtexId(null)
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedBibtexId(cur => (cur === refId ? null : cur))
        setCopiedDetailsId(cur => (cur === refId ? null : cur))
      }, 1500)
    } catch {
      setCopyError(t('referencesCopyFailed'))
    }
  }

  const toggleIssuesExpanded = (refId: string): void => {
    setExpandedIssueIds((prev) => {
      const next = new Set(prev)
      if (next.has(refId)) next.delete(refId)
      else next.add(refId)
      return next
    })
  }

  if (loading) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-3 py-8 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        <span>{t('referencesLoading')}</span>
      </div>
    )
  }

  if (references.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-3 py-8 text-center text-xs text-muted-foreground">
        <BookMarked className="size-5 opacity-50" aria-hidden />
        <span>{t('referencesEmpty')}</span>
      </div>
    )
  }

  const filterPills: { id: StatusFilter, label: string, count: number, tone?: string }[] = [
    { id: 'all', label: t('referencesFilterAll'), count: counts.total },
    { id: 'verified', label: t('referencesFilterVerified'), count: counts.verified, tone: 'text-emerald-600 dark:text-emerald-400' },
    { id: 'suspect', label: t('referencesFilterSuspect'), count: counts.suspect, tone: 'text-amber-600 dark:text-amber-400' },
    { id: 'not_found', label: t('referencesFilterNotFound'), count: counts.notFound, tone: 'text-destructive' },
  ]

  if (counts.offline) filterPills.push({ id: 'offline', label: t('referencesOffline'), count: counts.offline })
  if (counts.unavailable) filterPills.push({ id: 'unavailable', label: t('referencesUnavailable'), count: counts.unavailable })

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-1.5 border-b border-border/70 p-2">
        <div className="flex items-center gap-1.5">
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('referencesFilterPlaceholder')}
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
          <Button
            type="button"
            size="xs"
            variant="secondary"
            data-check-citations-btn
            disabled={checking}
            onClick={() => { setStatusFilter('all'); onRunCheck(online) }}
            className="shrink-0 gap-1 focus-visible:ring-1 focus-visible:ring-ring"
          >
            {checking ? (
              <Loader2 className="size-3 animate-spin" aria-hidden />
            ) : (
              <ShieldCheck className="size-3.5 text-primary" aria-hidden />
            )}
            <span>{checking ? t('referencesChecking') : t('referencesCheck')}</span>
          </Button>
        </div>

        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={online} disabled={checking} onChange={event => setOnline(event.target.checked)} />
          {t('referencesOnline')}
        </label>
        <div className="flex flex-wrap items-center gap-1" role="group">
          {filterPills.map(pill => (
            <button
              key={pill.id}
              type="button"
              data-ref-filter={pill.id}
              aria-pressed={statusFilter === pill.id}
              disabled={pill.id !== 'all' && !counts.checked}
              onClick={() => setStatusFilter(pill.id)}
              className={cn(
                FOCUS_RING,
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] leading-4 transition-colors disabled:opacity-45',
                statusFilter === pill.id
                  ? 'border-primary/40 bg-primary/10 font-medium text-foreground'
                  : 'border-border/70 text-muted-foreground hover:text-foreground',
              )}
            >
              <span className={pill.tone}>{pill.label}</span>
              <span className="tabular-nums opacity-75">{pill.count}</span>
            </button>
          ))}
          {statusFilter !== 'all' ? (
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={cn(
                FOCUS_RING,
                'rounded-full px-1.5 py-0.5 text-[11px] leading-4 text-muted-foreground hover:text-foreground',
              )}
            >
              {t('referencesShowAll')}
            </button>
          ) : null}
        </div>

        {checkError !== '' ? (
          <p className="m-0 text-[11px] text-destructive">{checkError}</p>
        ) : null}
        {importError !== '' ? (
          <p className="m-0 text-[11px] text-destructive">{importError}</p>
        ) : null}
        {copyError !== '' ? (
          <p className="m-0 text-[11px] text-destructive">{copyError}</p>
        ) : null}
      </div>

      <div className="agentero-scroll min-h-0 flex-1 overflow-y-auto p-2">
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {filtered.map((ref) => {
            const verdict = verdicts.get(ref.id)
            const verdictLook = verdict ? VERDICT_LOOK[verdict.status] : undefined
            const VerdictIcon = verdictLook?.icon
            const inVault = ref.inVault || Boolean(verdict?.inVault) || importedIds.has(ref.id)
            const vaultPath = ref.vaultPath ?? verdict?.vaultPath
            const venue = verdict?.venue ?? ref.venue
            const year = verdict?.year ?? ref.year
            const citationCount = verdict?.citationCount ?? ref.citationCount
            const title = ref.title ?? verdict?.matchedTitle ?? ref.raw
            const authors = ref.authors.length > 0 ? ref.authors : (verdict?.authors ?? [])
            const authorSummary = authors.length > 2 ? `${authors[0]} et al.` : authors.join(', ')
            const matchedUrl = verdict?.url
              ?? ((verdict?.doi ?? ref.doi)
                ? `https://doi.org/${verdict?.doi ?? ref.doi}`
                : (verdict?.arxivId ?? ref.arxivId)
                  ? `https://arxiv.org/abs/${verdict?.arxivId ?? ref.arxivId}`
                  : ref.url)
            const isImporting = importingIds.has(ref.id)
            const issues = verdict?.issues ?? []
            const issuesExpanded = expandedIssueIds.has(ref.id)
            const visibleIssues = issuesExpanded ? issues : issues.slice(0, 2)
            const hasDetails = issues.length > 0 || Boolean(verdict?.message)
            const hasMatchedBibtex = hasMatchedCitationMetadata(verdict)
            const bibtexCopied = copiedBibtexId === ref.id
            const detailsCopied = copiedDetailsId === ref.id

            return (
              <li
                key={ref.id}
                data-reference-card={ref.id}
                className={cn(
                  'flex flex-col gap-1 rounded-md border border-border/75 bg-background p-2 text-xs transition-colors hover:bg-muted/20',
                  verdictLook?.cardEdgeClass,
                )}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="shrink-0 font-semibold tabular-nums text-muted-foreground">
                      {ref.display}
                    </span>
                    {verdict && verdictLook && VerdictIcon ? (
                      <span
                        data-verdict-badge={verdict.status}
                        className={cn(
                          'inline-flex items-center gap-0.5 rounded px-1.5 py-px text-[10px] font-medium',
                          verdictLook.badgeClass,
                        )}
                      >
                        <VerdictIcon className="size-2.5 shrink-0" aria-hidden />
                        {t(verdictLook.labelKey)}
                      </span>
                    ) : null}
                    {venue ? (
                      <span className="max-w-36 truncate rounded bg-muted px-1.5 py-px text-[10px] font-medium text-muted-foreground" title={venue}>
                        {venue}
                      </span>
                    ) : null}
                    {citationCount !== undefined ? (
                      <span className="rounded bg-primary/10 px-1.5 py-px text-[10px] font-medium tabular-nums text-primary">
                        {t('referencesCitedCount').replace('{count}', String(citationCount))}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {ref.page !== undefined ? (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t('referencesJumpToEntry')}
                        title={t('referencesJumpToEntry')}
                        className="focus-visible:ring-1 focus-visible:ring-ring"
                        onClick={() => onJumpToReference(ref)}
                      >
                        <MapPin className="size-3" aria-hidden />
                      </Button>
                    ) : null}
                    {inVault ? (
                      <button
                        type="button"
                        disabled={!vaultPath}
                        onClick={() => { if (vaultPath) onOpenPaper(vaultPath) }}
                        className={cn(
                          FOCUS_RING,
                          'inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 hover:bg-emerald-500/10 disabled:pointer-events-none dark:text-emerald-400',
                        )}
                      >
                        <BookCheck className="size-3" aria-hidden />
                        <span>{t('referencesInVault')}</span>
                      </button>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        data-import-reference={ref.id}
                        disabled={isImporting}
                        onClick={() => { void handleImport(ref) }}
                        className="h-5 gap-0.5 px-1.5 text-[11px] focus-visible:ring-1 focus-visible:ring-ring"
                      >
                        {isImporting ? (
                          <Loader2 className="size-3 animate-spin" aria-hidden />
                        ) : (
                          <Import className="size-3" aria-hidden />
                        )}
                        <span>{isImporting ? t('referencesImporting') : t('referencesImport')}</span>
                      </Button>
                    )}
                    {matchedUrl ? (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t('referencesOpenExternal')}
                        title={t('referencesOpenExternal')}
                        className="focus-visible:ring-1 focus-visible:ring-ring"
                        onClick={() => window.open(matchedUrl, '_blank', 'noopener,noreferrer')}
                      >
                        <ArrowUpRight className="size-3" aria-hidden />
                      </Button>
                    ) : null}
                  </div>
                </div>

                <p className="m-0 line-clamp-2 text-xs font-medium leading-snug text-foreground">
                  {title}
                </p>
                {authorSummary || year ? (
                  <p className="m-0 truncate text-[11px] text-muted-foreground">
                    {[authorSummary, year].filter(Boolean).join(' · ')}
                  </p>
                ) : null}

                {issues.length > 0 ? (
                  <ul className="m-0 list-none space-y-0.5 p-0">
                    {visibleIssues.map((issue, idx) => (
                      <li
                        key={`${issue.field ?? 'issue'}-${idx}`}
                        className={cn(
                          'text-[11px] leading-4',
                          issuesExpanded ? 'whitespace-pre-wrap' : 'line-clamp-2',
                          verdict?.status === 'not_found'
                            ? 'text-destructive/90'
                            : 'text-amber-600 dark:text-amber-400',
                        )}
                      >
                        {issue.message}
                      </li>
                    ))}
                    {issues.length > 2 ? (
                      <li>
                        <button
                          type="button"
                          data-toggle-issues={ref.id}
                          aria-expanded={issuesExpanded}
                          aria-label={issuesExpanded ? t('referencesCollapseIssues') : t('referencesShowAllIssues')}
                          onClick={() => toggleIssuesExpanded(ref.id)}
                          className={cn(
                            FOCUS_RING,
                            'text-[11px] leading-4 text-muted-foreground hover:text-foreground hover:underline',
                          )}
                        >
                          {issuesExpanded ? t('referencesCollapseIssues') : `+${issues.length - 2}`}
                        </button>
                      </li>
                    ) : null}
                  </ul>
                ) : verdict?.message ? (
                  <div className="flex flex-col items-start gap-0.5">
                    <p
                      className={cn(
                        'm-0 text-[11px] leading-4',
                        issuesExpanded ? 'whitespace-pre-wrap' : 'line-clamp-2',
                        verdict.status === 'not_found'
                          ? 'text-destructive/90'
                          : 'text-amber-600 dark:text-amber-400',
                      )}
                    >
                      {verdict.message}
                    </p>
                    {verdict.message.length > LONG_MESSAGE_CHARS ? (
                      <button
                        type="button"
                        data-toggle-issues={ref.id}
                        aria-expanded={issuesExpanded}
                        onClick={() => toggleIssuesExpanded(ref.id)}
                        className={cn(
                          FOCUS_RING,
                          'text-[11px] leading-4 text-muted-foreground hover:text-foreground hover:underline',
                        )}
                      >
                        {issuesExpanded ? t('referencesCollapseIssues') : t('referencesShowAllIssues')}
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {(hasMatchedBibtex || hasDetails) && verdict ? (
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] leading-4">
                    {verdict.matchedTitle && (verdict.status !== 'verified' || verdict.matchedTitle !== ref.title) ? (
                      matchedUrl ? (
                        <button
                          type="button"
                          title={verdict.matchedTitle}
                          onClick={() => window.open(matchedUrl, '_blank', 'noopener,noreferrer')}
                          className={cn(
                            FOCUS_RING,
                            'min-w-0 flex-1 truncate text-left text-primary hover:underline',
                          )}
                        >
                          {t('referencesMatchedRecord')} · {verdict.matchedTitle}
                        </button>
                      ) : (
                        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={verdict.matchedTitle}>
                          {t('referencesMatchedRecord')} · {verdict.matchedTitle}
                        </span>
                      )
                    ) : null}
                    {hasMatchedBibtex ? (
                      <button
                        type="button"
                        data-copy-bibtex={ref.id}
                        onClick={() => { void handleCopy('bibtex', ref.id, matchedRecordBibtex(verdict, ref)) }}
                        className={cn(
                          FOCUS_RING,
                          'inline-flex shrink-0 items-center gap-1 text-primary hover:underline',
                        )}
                      >
                        {bibtexCopied ? (
                          <Check className="size-3 shrink-0" aria-hidden />
                        ) : (
                          <Copy className="size-3 shrink-0" aria-hidden />
                        )}
                        <span>{bibtexCopied ? t('copied') : t('referencesCopyBibtex')}</span>
                      </button>
                    ) : null}
                    {hasDetails ? (
                      <button
                        type="button"
                        data-copy-details={ref.id}
                        onClick={() => { void handleCopy('details', ref.id, formatVerdictDetails(verdict, ref)) }}
                        className={cn(
                          FOCUS_RING,
                          'inline-flex shrink-0 items-center gap-1 text-muted-foreground hover:text-foreground hover:underline',
                        )}
                      >
                        {detailsCopied ? (
                          <Check className="size-3 shrink-0" aria-hidden />
                        ) : (
                          <Copy className="size-3 shrink-0" aria-hidden />
                        )}
                        <span>{detailsCopied ? t('copied') : t('referencesCopyDetails')}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
