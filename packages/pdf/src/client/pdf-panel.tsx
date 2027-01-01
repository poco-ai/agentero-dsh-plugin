import type { AppendExcerpt, RegisterExcerpt } from '../../../workspace-slots'
import { Download, FileQuestion, RefreshCw } from 'lucide-react'
import { NotesDivider, useNotesWidth } from './notes-divider'
import type { InjectFace, PropsLocale, PropsRuntime, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { EditableBookmark } from './bookmark'
import {
  extractBibliographyFromPages,
  mergeReferencesWithPdfLocations,
  type PdfCitationCheckRequestItem,
  type PdfCitationCheckResult,
  type PdfReferenceItem,
} from './citations'
import { cn } from './cn'
import { createCompareSync } from './compare-sync'
import { EmbedReader, type MarkJump, type SelectionHit } from './embed-reader'
import { loadPdfEngine } from './engine'
import { overlappingHighlightId } from './mark-overlap'
import { type PdfPaperTone } from './page-theme'
import { DEFAULT_HIGHLIGHT_COLOR, type HighlightColor } from './palette'
import { AnnotationsPanel } from './panels/annotations-panel'
import { FiguresPanel, type PdfFigureRegionItem } from './panels/figures-panel'
import { ReaderSideDrawer } from './panels/reader-drawer'
import { ReferencesPanel } from './panels/references-panel'
import { PDF_FLOAT_CARD } from './pdf-chrome-surface'
import { PdfLeftToolbar, type PdfLeftPanel } from './pdf-left-toolbar'
import { PdfToolbar } from './pdf-toolbar'
import type { CapturedRegionImage, NormalizedRegion } from './region-crop'
import { RegionActionPopover, type RegionCropDraft } from './region-select-layer'
import { lastSegment, notesPaperPath, paperAddress, parsePaperAddress, parsePaperTarget, resourceName } from './resource-path'
import { SelectionMenu } from './selection-menu'
import { TranslateCard } from './translate-card'
import {
  FALLBACK_TRANSLATE_CONFIG,
  targetLangLabel,
  translationLanguageIdentity,
  type PdfVariant,
  type TranslateConfig,
  type TranslateConfigPatch,
  type TranslateResponseMeta,
} from './translate-config'
import { IDLE_EXPORT_STATUS, type PdfExportStatus } from './translate-controls'
import {
  buildStandaloneTranslatedPdf,
  translatedPdfFilename,
  triggerPdfDownload,
  uint8ToBase64,
} from './translation/pdf-export'
import {
  createSentenceHoverBus,
  readSourcePeekEnabled,
  writeSourcePeekEnabled,
} from './translation/sentence-pairing'
import { SourcePeekCard } from './translation/source-peek-card'
import {
  ensureAllPagesTranslated,
  useTranslationSnapshot,
} from './translation/use-page-translation'
import {
  compareOrientation,
  readCompareSource,
  readPdfViewMode,
  writeCompareSource,
  writePdfViewMode,
  type CompareSource,
  type PdfViewMode,
} from './view-mode'

export interface PaintRect {
  x: number
  y: number
  w: number
  h: number
}

export interface PaintMark {
  revision?: string
  id: string
  kind: string
  page: number
  rects: PaintRect[]
  space: 'norm' | 'pt'
  note: string
  /**Quoted source text when stored with the highlight/ask mark. */
  quote?: string
  /** Highlight palette key, when the store carries one. */
  color?: HighlightColor
  /** Host image URL tied to the source knowledge base. */
  asset?: string
}

/** Page rectangle in PDF points, the shape the selection plugin reports. */
export interface PdfRect {
  origin: { x: number, y: number }
  size: { width: number, height: number }
}

export interface PdfPageSize {
  width: number
  height: number
}

export interface MarkAdd {
  ref: string
  kind: 'highlight' | 'ask' | 'translate' | 'region'
  quote: string
  page: number
  /** Page-point selection rectangles; lets the host write without the CLI. */
  rects?: PdfRect[]
  pageSize?: PdfPageSize
  color?: HighlightColor
  comment?: string
  question?: string
  imageBase64?: string
}

export interface AddMarkResult {
  translation?: string
  id?: string
  path?: string
}

export interface ExternalPaperJump {
  ref: string
  page?: number
  markId?: string
  nonce: number
}

export interface TranslateOptions {
  /** Target language; the host's configured target when omitted. */
  to?: string
}

export interface PdfInjected {
  workspace: { getSnapshot: () => string, subscribe: (listener: () => void) => () => void }
  externalJump: { getSnapshot: () => ExternalPaperJump | undefined, subscribe: (listener: () => void) => () => void }
  openPaper: (targetId: string) => void
  notesAvailable: { getSnapshot: () => boolean, subscribe: (listener: () => void) => () => void }
  /** PDF bytes; `variant` names a translated sidecar from {@link PdfInjected.loadVariants}. */
  loadPdf: (ref: string, variant?: string) => Promise<ArrayBuffer>
  loadMarks: (ref: string) => Promise<PaintMark[]>
  addMark: (body: MarkAdd) => Promise<AddMarkResult>
  updateMark: (body: { ref: string, id: string, revision?: string, comment?: string, color?: HighlightColor }) => Promise<void>
  removeMark: (ref: string, id: string, revision?: string) => Promise<void>
  /** Vault-relative ref for a file-resource address, or an empty string outside the vault. */
  resolveAddress: (address: string) => string
  /** Send a question and citation as a new conversation turn. */
  ask: (text: string) => Promise<void>
  /** Write the PDF outline back to the file; resolves after the host saved it. */
  saveBookmarks: (ref: string, nodes: EditableBookmark[]) => Promise<void>
  loadLayout: (ref: string, signal?: AbortSignal) => Promise<unknown>
  loadOcrLayout?: (ref: string, signal?: AbortSignal) => Promise<unknown>
  loadRegions: (ref: string, signal?: AbortSignal) => Promise<unknown>
  loadReferences: (ref: string, signal?: AbortSignal) => Promise<PdfReferenceItem[]>
  checkCitations: (items: PdfCitationCheckRequestItem[], signal?: AbortSignal, online?: boolean) => Promise<PdfCitationCheckResult[]>
  importReference: (item: PdfReferenceItem) => Promise<{ vaultPath?: string } | void>
  loadCjkFont: (signal?: AbortSignal) => Promise<Uint8Array | undefined>
  saveTranslatedPdf: (
    body: { ref: string, lang: string, kind?: 'translated' | 'bilingual', filename?: string, dataBase64: string },
    signal?: AbortSignal,
  ) => Promise<{ path: string }>
  /** Translate one passage; rejects with the host error message. */
  translate: (text: string, signal?: AbortSignal, options?: TranslateOptions) => Promise<string>
  /** Optional rich translate endpoint returning cache provenance metadata. */
  translateRich?: (
    text: string,
    options: { to?: string, signal?: AbortSignal, noCache?: boolean, stageId?: string, reuseAcrossProviders?: boolean },
  ) => Promise<TranslateResponseMeta>
  commitTranslateStage?: (stageId: string) => Promise<void>
  discardTranslateStage?: (stageId: string) => Promise<void>
  /** Active engine, target language and the engines the reader may switch to. */
  loadTranslateConfig: () => Promise<TranslateConfig>
  saveTranslateConfig: (patch: TranslateConfigPatch) => Promise<TranslateConfig>
  /** Translated PDF sidecars stored beside the paper (e.g. `*.zh.pdf`). */
  loadVariants: (ref: string) => Promise<PdfVariant[]>
}

type PdfPanelProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & InjectFace<PdfInjected>
  & PropsLocale<'agentero.pdf'>
  & PropsRenderSlots<'agentero.pdf.notes'>

interface MenuState {
  quote: string
  page: number
  rects: PdfRect[]
  pageSize: PdfPageSize
  color: HighlightColor
  screenX: number
  screenY: number
  mode: 'actions' | 'comment' | 'ask'
}

interface TranslateCardState {
  anchor: { x: number, y: number }
  page: number
  rects: PdfRect[]
  pageSize: PdfPageSize
  pinned: boolean
  visible: boolean
  loading: boolean
  result: string
  error: string
}

export function PdfTitle({ useTabInfo, t }: PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<'agentero.pdf'>): ReactNode {
  const { address } = useTabInfo().tab.navigation
  const paper = parsePaperAddress(address)
  const name = paper === undefined ? resourceName(address) : lastSegment(paper)
  return <span>{name === undefined || name === '' ? t('title') : name}</span>
}

/** Track a container's width so 对照 can follow the pane, not the window. */
function useElementWidth(): [(element: HTMLDivElement | null) => void, number] {
  const [width, setWidth] = useState(0)
  const observer = useRef<ResizeObserver | undefined>(undefined)
  const ref = useCallback((element: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = undefined
    if (element === null) return
    setWidth(element.getBoundingClientRect().width)
    observer.current = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width
      if (next !== undefined) setWidth(next)
    })
    observer.current.observe(element)
  }, [])
  useEffect(() => () => { observer.current?.disconnect() }, [])
  return [ref, width]
}

export function PdfPanel(props: PdfPanelProps): ReactNode {
  const { address } = props.useTabInfo().tab.navigation
  return <PdfReader {...props} address={address} renderNotes={(paperPath, registerExcerpt) => props.renderSlot('agentero.pdf.notes', { paperPath, registerExcerpt })} />
}

type WorkspaceReaderProps = PropsRuntime<'agentero.workspace.reader'> & PropsLocale<'agentero.pdf'>
  & PropsRenderSlots<'agentero.workspace.paper-notes'> & { workspaceFace(id: string): PdfInjected }

export function WorkspaceReader(props: WorkspaceReaderProps): ReactNode {
  const { workspaceFace, activeSession, openTarget, target, notePath } = props
  const face = useMemo(() => workspaceFace(activeSession), [workspaceFace, activeSession])
  return (
    <PdfReader
      {...face}
      address={paperAddress(target)}
      onJumpHandled={props.onJumpHandled}
      downloadPdf={props.downloadPdf}
      sessionId={activeSession || undefined}
      openPaper={id => { openTarget('paper', id) }}
      notesOpen={props.notesOpen}
      onNotesOpen={props.onNotesOpen}
      renderNotes={(paperPath, registerExcerpt) => props.renderSlot('agentero.workspace.paper-notes', {
        activeSession, openTarget, paperPath, notePath, registerExcerpt,
      })}
      t={props.t}
    />
  )
}

function PdfReader(props: PdfInjected & PropsLocale<'agentero.pdf'> & {
  sessionId?: string
  address: string
  onJumpHandled?(): void
  downloadPdf?(): Promise<void>
  notesOpen?: boolean
  onNotesOpen?(open: boolean): void
  renderNotes(paperPath: string, registerExcerpt: RegisterExcerpt): ReactNode
}): ReactNode {
  const {
    t,
    sessionId,
    address,
    openPaper,
    loadPdf,
    loadMarks,
    addMark,
    updateMark,
    removeMark,
    ask,
    saveBookmarks,
    translate,
    translateRich,
    commitTranslateStage,
    discardTranslateStage,
    loadLayout,
    loadOcrLayout,
    loadRegions,
    loadReferences,
    checkCitations,
    importReference,
    loadCjkFont,
    saveTranslatedPdf,
    resolveAddress,
    loadTranslateConfig,
    saveTranslateConfig,
    loadVariants,
  } = props
  const workspaceCwd = useSyncExternalStore(props.workspace.subscribe, props.workspace.getSnapshot)
  const liveExternalJump = useSyncExternalStore(props.externalJump.subscribe, props.externalJump.getSnapshot)
  const paperPath = parsePaperAddress(address) ?? resolveAddress(address)
  const addressJumpTarget = useMemo(() => parsePaperTarget(address), [address])
  const notesPath = notesPaperPath(paperPath)
  const hasNotes = useSyncExternalStore(props.notesAvailable.subscribe, props.notesAvailable.getSnapshot)

  const notesWidth = useNotesWidth()
  const appendExcerpt = useRef<AppendExcerpt | undefined>(undefined)
  const registerExcerpt = useCallback<RegisterExcerpt>(append => {
    appendExcerpt.current = append
    return () => { if (appendExcerpt.current === append) appendExcerpt.current = undefined }
  }, [])
  const [localNotesOpen, setLocalNotesOpen] = useState(false)
  const notesOpen = props.notesOpen ?? localNotesOpen
  const setNotesOpen = props.onNotesOpen ?? setLocalNotesOpen
  const [activeLeftPanel, setActiveLeftPanel] = useState<PdfLeftPanel | null>(null)
  const [reload, setReload] = useState(0)
  const [downloading, setDownloading] = useState(false)
  const [status, setStatus] = useState<'empty' | 'loading' | 'missing' | 'error' | 'ready'>('empty')
  const [message, setMessage] = useState('')
  const [bytes, setBytes] = useState<ArrayBuffer | undefined>(undefined)
  const [marks, setMarks] = useState<PaintMark[]>([])
  const [marksLoaded, setMarksLoaded] = useState(false)
  const [menu, setMenu] = useState<MenuState | undefined>(undefined)
  const [draft, setDraft] = useState('')
  const [banner, setBanner] = useState('')
  const [busy, setBusy] = useState(false)
  const [selectionClearVersion, setSelectionClearVersion] = useState(0)
  const [pdfTone, setPdfTone] = useState<PdfPaperTone>('white')
  const [translateCard, setTranslateCard] = useState<TranslateCardState | undefined>(undefined)
  const [mode, setMode] = useState<PdfViewMode>(() => readPdfViewMode(paperPath))
  const [compareSource, setCompareSource] = useState<CompareSource>(() => readCompareSource(paperPath))
  const [config, setConfig] = useState<TranslateConfig>(FALLBACK_TRANSLATE_CONFIG)
  const [configError, setConfigError] = useState('')
  const [configReady, setConfigReady] = useState(false)
  const [variants, setVariants] = useState<PdfVariant[]>([])
  const [variantBytes, setVariantBytes] = useState<{ id: string, bytes?: ArrayBuffer, error?: string } | undefined>(undefined)
  const [jump, setJump] = useState<MarkJump | undefined>(undefined)
  const [areaRef, areaWidth] = useElementWidth()

  // Wave 2: Source Peek + Sentence Pairing
  const [sourcePeekEnabled, setSourcePeekEnabled] = useState<boolean>(() => readSourcePeekEnabled())
  const sentenceHoverBus = useMemo(() => createSentenceHoverBus(), [paperPath, workspaceCwd])

  // Wave 2: Standalone Translated PDF Export
  const [exportStatus, setExportStatus] = useState<PdfExportStatus>(IDLE_EXPORT_STATUS)
  const exportAbortRef = useRef<AbortController | null>(null)
  const exportedPdfRef = useRef<{ bytes: Uint8Array, filename: string } | null>(null)

  // Wave 2: Region Crop Selection
  const [regionSelectActive, setRegionSelectActive] = useState(false)
  const [regionDraft, setRegionDraft] = useState<RegionCropDraft | undefined>(undefined)

  // Wave 2: References & Citation Check
  const [references, setReferences] = useState<PdfReferenceItem[]>([])
  const [refsLoading, setRefsLoading] = useState(false)
  const [verdicts, setVerdicts] = useState<Map<string, PdfCitationCheckResult>>(() => new Map())
  const [checkingCitations, setCheckingCitations] = useState(false)
  const [citationCheckError, setCitationCheckError] = useState('')

  const translateRun = useRef(0)
  const marksReqSeqRef = useRef(0)
  const appliedAddressJumpRef = useRef('')
  const appliedLiveJumpNonceRef = useRef(0)

  useEffect(() => () => {
    translateRun.current += 1
    exportAbortRef.current?.abort()
  }, [])

  // Escape exits Region Select mode cleanly.
  useEffect(() => {
    if (!regionSelectActive && regionDraft === undefined) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setRegionSelectActive(false)
        setRegionDraft(undefined)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [regionSelectActive, regionDraft])

  useEffect(() => {
    setMode(readPdfViewMode(paperPath))
    setCompareSource(readCompareSource(paperPath))
    setExportStatus(IDLE_EXPORT_STATUS)
    exportedPdfRef.current = null
    exportAbortRef.current?.abort()
    exportAbortRef.current = null
    setRegionSelectActive(false)
    setRegionDraft(undefined)
  }, [paperPath, workspaceCwd])

  useEffect(() => {
    let cancelled = false
    void loadTranslateConfig().then((next) => {
      if (!cancelled) setConfig(next)
    }).catch(() => {}).finally(() => {
      if (!cancelled) setConfigReady(true)
    })
    return () => { cancelled = true }
  }, [loadTranslateConfig, workspaceCwd])

  const reloadVariants = useCallback(() => {
    if (paperPath === '') {
      setVariants([])
      return
    }
    void loadVariants(paperPath).then(setVariants).catch(() => { setVariants([]) })
  }, [paperPath, loadVariants])

  useEffect(() => {
    let cancelled = false
    setVariants([])
    if (paperPath === '') return () => { cancelled = true }
    void loadVariants(paperPath).then((next) => {
      if (!cancelled) setVariants(next)
    }).catch(() => {
      if (!cancelled) setVariants([])
    })
    return () => { cancelled = true }
  }, [paperPath, workspaceCwd, loadVariants])

  const activeVariant = compareSource.kind === 'variant'
    ? variants.find(variant => variant.id === compareSource.id)
    : undefined
  const liveCompare = activeVariant === undefined

  useEffect(() => {
    if (mode !== 'compare' || activeVariant === undefined) return undefined
    if (variantBytes?.id === activeVariant.id && variantBytes.error === undefined) return undefined
    let cancelled = false
    setVariantBytes({ id: activeVariant.id })
    void loadPdf(paperPath, activeVariant.id).then((next) => {
      if (!cancelled) setVariantBytes({ id: activeVariant.id, bytes: next })
    }).catch((error: unknown) => {
      if (cancelled) return
      const text = error instanceof Error ? error.message : ''
      setVariantBytes({ id: activeVariant.id, error: text === '' ? t('loadFailed') : text })
    })
    return () => { cancelled = true }
  }, [mode, activeVariant?.id, paperPath, workspaceCwd, loadPdf, t])

  const [fingerprint, setFingerprint] = useState('')
  const docScope = JSON.stringify([workspaceCwd, paperPath, fingerprint])
  const targetLang = config.targetLang
  const translateText = useCallback(
    (text: string, signal?: AbortSignal) => translate(text, signal, { to: targetLang }),
    [translate, targetLang],
  )
  const translatePassageRich = useMemo(() => {
    if (translateRich === undefined) return undefined
    return (
      text: string,
      options: { signal?: AbortSignal, noCache?: boolean, stageId?: string, reuseAcrossProviders?: boolean },
    ) => translateRich(text, { ...options, to: targetLang })
  }, [translateRich, targetLang])
  const identity = paperPath === '' || !configReady || !fingerprint ? '' : translationLanguageIdentity(docScope, targetLang)
  const snapshot = useTranslationSnapshot(identity)
  const sync = useMemo(() => createCompareSync(), [docScope, mode === 'compare'])
  const orientation = compareOrientation(areaWidth)

  const selectMode = useCallback((next: PdfViewMode) => {
    setMenu(undefined)
    setDraft('')
    sentenceHoverBus.setHover(null)
    setSelectionClearVersion(version => version + 1)
    setMode(next)
    writePdfViewMode(paperPath, next)
  }, [paperPath, sentenceHoverBus])

  const selectCompareSource = useCallback((next: CompareSource) => {
    setCompareSource(next)
    writeCompareSource(paperPath, next)
    if (mode !== 'compare') {
      setMode('compare')
      writePdfViewMode(paperPath, 'compare')
    }
  }, [paperPath, mode])

  const handleToggleSourcePeek = useCallback((next: boolean) => {
    setSourcePeekEnabled(next)
    writeSourcePeekEnabled(next)
    if (!next) sentenceHoverBus.setHover(null)
  }, [sentenceHoverBus])

  const patchConfig = useCallback(async (patch: TranslateConfigPatch) => {
    setConfigError('')
    try {
      setConfig(await saveTranslateConfig(patch))
    } catch (error) {
      const text = error instanceof Error ? error.message : ''
      setConfigError(text === '' ? t('translateConfigFailed') : text)
      throw error
    }
  }, [saveTranslateConfig, t])

  const onSelect = useCallback((hit: SelectionHit) => {
    if (regionSelectActive) return
    setDraft('')
    setMenu({
      quote: hit.quote,
      page: hit.page,
      rects: hit.rects,
      pageSize: { width: hit.pageWidth, height: hit.pageHeight },
      color: DEFAULT_HIGHLIGHT_COLOR,
      screenX: hit.screenX,
      screenY: hit.screenY,
      mode: 'actions',
    })
  }, [regionSelectActive])

  const onDeselect = useCallback(() => {
    setMenu(undefined)
    setDraft('')
  }, [])

  // Load main PDF + marks whenever `paperPath` or active `workspaceCwd` changes.
  useEffect(() => {
    let cancelled = false
    marksReqSeqRef.current += 1
    setFingerprint('')
    setBytes(undefined)
    setMarks([])
    setMarksLoaded(false)
    setMenu(undefined)
    setBanner('')
    setTranslateCard(undefined)
    setVariantBytes(undefined)
    setJump(undefined)
    translateRun.current += 1
    if (paperPath === '') {
      setStatus('empty')
      return () => { cancelled = true }
    }
    setStatus('loading')
    void loadPdf(paperPath).then(async (next) => {
      if (cancelled) return
      const hash = globalThis.crypto?.subtle
        ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', next)), n => n.toString(16).padStart(2, '0')).join('')
        : String(Date.now())
      if (cancelled) return
      setFingerprint(hash)
      setBytes(next)
      setStatus('ready')
      const reqSeq = ++marksReqSeqRef.current
      try {
        const painted = await loadMarks(paperPath)
        if (!cancelled && reqSeq === marksReqSeqRef.current) {
          setMarks(painted)
          setMarksLoaded(true)
        }
      } catch {
        if (!cancelled && reqSeq === marksReqSeqRef.current) {
          setMarks([])
          setMarksLoaded(true)
        }
      }
    }).catch((error: unknown) => {
      if (cancelled) return
      const text = error instanceof Error ? error.message : ''
      if (text === 'vault is not configured') {
        setStatus('error')
        setMessage(t('vaultMissing'))
        return
      }
      if (text === 'not found') {
        setStatus('missing')
        return
      }
      setStatus('error')
      setMessage(text === '' ? t('loadFailed') : text)
    })
    return () => { cancelled = true }
  }, [paperPath, workspaceCwd, loadPdf, loadMarks, reload, t])

  // Load bibliography references (host API + PDFium page text-run location enrichment).
  useEffect(() => {
    if (paperPath === '' || bytes === undefined) {
      setReferences([])
      setRefsLoading(false)
      setVerdicts(new Map())
      setCitationCheckError('')
      return undefined
    }
    const controller = new AbortController()
    const { signal } = controller
    setRefsLoading(true)
    setVerdicts(new Map())
    setCitationCheckError('')

    void (async () => {
      let hostRefs: PdfReferenceItem[] = []
      try {
        hostRefs = await loadReferences(paperPath, signal)
      } catch {
        hostRefs = []
      }
      if (signal.aborted) return
      if (hostRefs.length > 0) {
        setReferences(hostRefs)
        setRefsLoading(false)
      }

      // Extract PDF bibliography coordinates so "Jump to references" & PDF-only papers work seamlessly.
      try {
        const engine = await loadPdfEngine()
        signal.throwIfAborted()
        const doc = await engine.openDocumentBuffer({
          id: `bib-${crypto.randomUUID()}`,
          content: bytes.slice(0),
        }).toPromise()
        try {
          const pageCount = doc.pages.length
          const startPage = Math.max(0, pageCount - 12)
          const pageInputs: { pageIndex: number, pageWidth: number, pageHeight: number, runs: { text: string, rect: { x: number, y: number, w: number, h: number } }[] }[] = []
          for (let pIdx = startPage; pIdx < pageCount; pIdx += 1) {
            signal.throwIfAborted()
            const pObj = doc.pages[pIdx]
            if (!pObj) continue
            const { runs } = await engine.getPageTextRuns(doc, pObj).toPromise()
            pageInputs.push({
              pageIndex: pIdx,
              pageWidth: pObj.size.width,
              pageHeight: pObj.size.height,
              runs: (runs ?? []).map(r => ({
                text: r.text,
                rect: {
                  x: r.rect.origin.x,
                  y: r.rect.origin.y,
                  w: r.rect.size.width,
                  h: r.rect.size.height,
                },
              })),
            })
          }
          const pdfRefs = extractBibliographyFromPages(pageInputs)
          if (!signal.aborted) {
            setReferences(mergeReferencesWithPdfLocations(hostRefs, pdfRefs))
          }
        } finally {
          await engine.closeDocument(doc).toPromise().catch(() => undefined)
        }
      } catch {
        // Host references still remain available if PDFium extraction is skipped.
      } finally {
        if (!signal.aborted) setRefsLoading(false)
      }
    })()

    return () => { controller.abort() }
  }, [paperPath, workspaceCwd, bytes, loadReferences])

  // Apply `#page=N` / `#mark=<markId>` jump targets from navigation address or cross-panel opener.
  const applyJumpTarget = useCallback((target: { page?: number, markId?: string }, recordBack: boolean): boolean => {
    if (target.markId !== undefined) {
      const mark = marks.find(item => item.id === target.markId)
      if (mark !== undefined) {
        setJump(prev => ({
          page: mark.page,
          rect: mark.rects[0],
          space: mark.space,
          nonce: (prev?.nonce ?? 0) + 1,
          recordBack,
        }))
        return true
      }
      if (!marksLoaded) return false
    }
    if (target.page !== undefined && target.page >= 1) {
      setJump(prev => ({
        page: target.page!,
        space: 'norm',
        nonce: (prev?.nonce ?? 0) + 1,
        recordBack,
      }))
      return true
    }
    return target.markId === undefined
  }, [marks, marksLoaded])

  useEffect(() => {
    if (status !== 'ready' || addressJumpTarget === undefined) return
    if (addressJumpTarget.page === undefined && addressJumpTarget.markId === undefined) {
      appliedAddressJumpRef.current = ''
      return
    }
    const key = `${workspaceCwd}::${address}`
    if (appliedAddressJumpRef.current === key) return
    if (applyJumpTarget(addressJumpTarget, false)) {
      appliedAddressJumpRef.current = key
      props.onJumpHandled?.()
    }
  }, [status, addressJumpTarget, address, workspaceCwd, applyJumpTarget, props.onJumpHandled])

  useEffect(() => {
    if (status !== 'ready' || liveExternalJump === undefined) return
    if (liveExternalJump.ref !== paperPath) return
    if (appliedLiveJumpNonceRef.current === liveExternalJump.nonce) return
    if (applyJumpTarget(liveExternalJump, false)) {
      appliedLiveJumpNonceRef.current = liveExternalJump.nonce
    }
  }, [status, liveExternalJump, paperPath, applyJumpTarget])

  const refreshMarks = useCallback(async (): Promise<void> => {
    if (paperPath === '') return
    const reqSeq = ++marksReqSeqRef.current
    try {
      const latest = await loadMarks(paperPath)
      if (reqSeq === marksReqSeqRef.current) setMarks(latest)
    } catch {
      if (reqSeq === marksReqSeqRef.current) setBanner(t('markFailed'))
    }
  }, [paperPath, loadMarks, t])

  const runMark = (body: MarkAdd): void => {
    setBusy(true)
    setMenu(undefined)
    void addMark(body).then(async (res) => {
      if (res.translation !== undefined) setBanner(res.translation)
      setSelectionClearVersion(version => version + 1)
      await refreshMarks()
    }).catch((error: unknown) => {
      const text = error instanceof Error ? error.message : ''
      setBanner(text === '' ? t('markFailed') : text)
    }).finally(() => { setBusy(false) })
  }

  const submitDraft = (): void => {
    if (menu === undefined || busy) return
    const quote = menu.quote
    const pageNumber = menu.page
    const geometry = { rects: menu.rects, pageSize: menu.pageSize }
    if (menu.mode === 'ask') {
      const question = draft.trim()
      if (question === '') return
      if (sessionId === undefined) {
        setBanner(t('noSession'))
        return
      }
      setBusy(true)
      setBanner('')
      void ask([`${paperPath} p.${pageNumber}`, quote, question].join('\n')).then(async () => {
        setMenu(undefined)
        setDraft('')
        setBanner(t('asked'))
        try {
          await addMark({ ref: paperPath, kind: 'ask', quote, page: pageNumber, ...geometry, question })
          await refreshMarks()
        } catch {
          setBanner(t('askedMarkFailed'))
        }
      }).catch((error: unknown) => {
        const text = error instanceof Error ? error.message : ''
        setBanner(text === '' ? t('askFailed') : text)
      }).finally(() => { setBusy(false) })
      return
    }
    if (draft.trim() === '') return
    runMark({
      ref: paperPath,
      kind: 'highlight',
      quote,
      page: pageNumber,
      ...geometry,
      color: menu.color,
      comment: draft,
    })
  }

  // Standalone Translated PDF Export & Sidecar Save
  const handleExportTranslatedPdf = useCallback(() => {
    if (bytes === undefined || paperPath === '') return
    exportAbortRef.current?.abort()
    const controller = new AbortController()
    exportAbortRef.current = controller
    const { signal } = controller
    const exportId = identity !== '' ? identity : translationLanguageIdentity(docScope, targetLang)
    const filename = translatedPdfFilename(paperPath, targetLang)

    setExportStatus({
      phase: 'translating',
      donePages: 0,
      totalPages: Math.max(1, snapshot.total),
      savedPath: '',
      error: '',
      hasBytes: false,
    })

    void (async () => {
      const engine = await loadPdfEngine()
      signal.throwIfAborted()
      const [{ ir, translations }, cjkFontBytes] = await Promise.all([
        ensureAllPagesTranslated({
          identity: exportId,
          engine,
          bytes,
          loadLayout: s => loadLayout(paperPath, s),
          translate: translateText,
          signal,
          onProgress: (donePages, totalPages) => {
            if (!signal.aborted) {
              setExportStatus(prev => ({
                ...prev,
                phase: 'translating',
                donePages,
                totalPages,
              }))
            }
          },
        }),
        loadCjkFont(signal),
      ])
      signal.throwIfAborted()
      setExportStatus(prev => ({ ...prev, phase: 'writing' }))

      const built = await buildStandaloneTranslatedPdf({
        sourcePdfBytes: bytes,
        ir,
        translations,
        cjkFontBytes,
        signal,
      })
      signal.throwIfAborted()
      exportedPdfRef.current = { bytes: built.bytes, filename }

      setExportStatus(prev => ({ ...prev, phase: 'saving', hasBytes: true }))
      const saved = await saveTranslatedPdf(
        {
          ref: paperPath,
          lang: targetLang,
          kind: 'translated',
          filename,
          dataBase64: uint8ToBase64(built.bytes),
        },
        signal,
      )
      signal.throwIfAborted()
      reloadVariants()
      triggerPdfDownload(built.bytes, filename)
      setExportStatus({
        phase: 'done',
        donePages: built.pages.length,
        totalPages: built.pages.length,
        savedPath: saved.path !== '' ? saved.path : filename,
        error: '',
        hasBytes: true,
      })
    })().catch((cause: unknown) => {
      if (signal.aborted || (cause instanceof Error && cause.name === 'AbortError')) {
        setExportStatus(IDLE_EXPORT_STATUS)
        return
      }
      const errText = cause instanceof Error && cause.message !== '' ? cause.message : t('exportTranslatedPdfFailed')
      setExportStatus(prev => ({
        ...prev,
        phase: 'error',
        error: errText,
      }))
    })
  }, [
    bytes,
    paperPath,
    identity,
    docScope,
    config,
    targetLang,
    snapshot.total,
    loadLayout,
    translateText,
    loadCjkFont,
    saveTranslatedPdf,
    reloadVariants,
    t,
  ])

  const handleCancelExport = useCallback(() => {
    exportAbortRef.current?.abort()
    exportAbortRef.current = null
    setExportStatus(IDLE_EXPORT_STATUS)
  }, [])

  const handleDownloadExportedPdf = useCallback(() => {
    const held = exportedPdfRef.current
    if (!held) return
    triggerPdfDownload(held.bytes, held.filename)
  }, [])

  // Region Crop Actions
  const handleRegionAsk = useCallback(async (captured: CapturedRegionImage, pageNumber: number, question: string) => {
    if (sessionId === undefined) {
      setBanner(t('noSession'))
      return
    }
    setBusy(true)
    setBanner('')
    try {
      let markId: string | undefined
      try {
        const saved = await addMark({
          ref: paperPath,
          kind: 'ask',
          quote: question,
          page: pageNumber,
          rects: [captured.pdfRect],
          pageSize: { width: captured.widthPt, height: captured.heightPt },
          question,
          imageBase64: captured.base64,
        })
        markId = saved.id
        await refreshMarks()
      } catch {
        // Proceed with chat send even if mark write fails
      }
      const embedLine = markId ? `![[${paperPath}#mark=${markId}]]` : `[Region p.${pageNumber}]`
      await ask([`${paperPath} p.${pageNumber}`, embedLine, question].join('\n'))
      setRegionDraft(undefined)
      setRegionSelectActive(false)
      setBanner(t('asked'))
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : ''
      setBanner(text === '' ? t('askFailed') : text)
    } finally {
      setBusy(false)
    }
  }, [sessionId, addMark, paperPath, refreshMarks, ask, t])

  const handleRegionSaveAnnotation = useCallback(async (captured: CapturedRegionImage, pageNumber: number, comment: string) => {
    setBusy(true)
    setBanner('')
    try {
      await addMark({
        ref: paperPath,
        kind: 'region',
        quote: comment !== '' ? comment : `[p.${pageNumber}]`,
        page: pageNumber,
        rects: [captured.pdfRect],
        pageSize: { width: captured.widthPt, height: captured.heightPt },
        ...(comment !== '' ? { comment } : {}),
        imageBase64: captured.base64,
      })
      await refreshMarks()
      setRegionDraft(undefined)
      setRegionSelectActive(false)
      setBanner(t('regionSaved'))
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : ''
      setBanner(text === '' ? t('markFailed') : text)
    } finally {
      setBusy(false)
    }
  }, [addMark, paperPath, refreshMarks, t])

  // Citation Check & Reference Import
  const handleRunCitationCheck = useCallback((online: boolean) => {
    if (references.length === 0 || checkingCitations) return
    setCheckingCitations(true)
    setCitationCheckError('')
    const items: PdfCitationCheckRequestItem[] = references.map(ref => ({
      id: ref.id,
      raw: ref.raw,
      ...(ref.title === undefined ? {} : { title: ref.title }),
      ...(ref.doi === undefined ? {} : { doi: ref.doi }),
      ...(ref.arxivId === undefined ? {} : { arxivId: ref.arxivId }),
      ...(ref.year === undefined ? {} : { year: ref.year }),
    }))
    void checkCitations(items, undefined, online).then((results) => {
      const map = new Map<string, PdfCitationCheckResult>()
      for (const r of results) map.set(r.id, r)
      setVerdicts(map)
    }).catch((cause: unknown) => {
      const text = cause instanceof Error && cause.message !== '' ? cause.message : t('referencesCheckFailed')
      setCitationCheckError(text)
    }).finally(() => {
      setCheckingCitations(false)
    })
  }, [references, checkingCitations, checkCitations, t])

  const handleImportReference = useCallback(async (item: PdfReferenceItem) => {
    const imported = await importReference(item)
    let vaultPath = imported && typeof imported === 'object' ? imported.vaultPath : undefined
    if (vaultPath === undefined && paperPath !== '') {
      try {
        const refreshed = await loadReferences(paperPath)
        const matched = refreshed.find(r => r.id === item.id)
          ?? refreshed.find(r =>
            (item.doi !== undefined && r.doi === item.doi)
            || (item.arxivId !== undefined && r.arxivId === item.arxivId)
            || (item.title !== undefined && r.title !== undefined && r.title.toLowerCase() === item.title.toLowerCase()))
        vaultPath = matched?.vaultPath
      } catch {
        // Ignore refresh error; still reflect imported status below.
      }
    }
    setReferences(prev => prev.map(r => (
      r.id === item.id
        ? { ...r, inVault: true, ...(vaultPath !== undefined ? { vaultPath } : {}) }
        : r
    )))
    if (vaultPath !== undefined) {
      setVerdicts((prev) => {
        const cur = prev.get(item.id)
        if (cur === undefined) return prev
        const next = new Map(prev)
        next.set(item.id, { ...cur, inVault: true, vaultPath })
        return next
      })
    }
  }, [importReference, loadReferences, paperPath])

  // Selection translation card
  const openTranslate = (target: MenuState): void => {
    const token = translateRun.current + 1
    translateRun.current = token
    setMenu(undefined)
    setDraft('')
    setTranslateCard({
      anchor: { x: target.screenX, y: target.screenY },
      page: target.page,
      rects: target.rects,
      pageSize: target.pageSize,
      pinned: false,
      visible: true,
      loading: true,
      result: '',
      error: '',
    })
    void translateText(target.quote).then((text) => {
      if (token !== translateRun.current) return
      setTranslateCard(prev => prev === undefined ? prev : { ...prev, loading: false, result: text })
    }).catch((error: unknown) => {
      if (token !== translateRun.current) return
      const text = error instanceof Error ? error.message : ''
      setTranslateCard(prev => prev === undefined
        ? prev
        : { ...prev, loading: false, error: text === '' ? t('translateFailed') : text })
    })
  }

  const toggleTranslatePin = (): void => {
    setTranslateCard(prev => prev === undefined
      ? prev
      : { ...prev, pinned: !prev.pinned, visible: true })
  }

  const closeTranslateCard = (): void => {
    setTranslateCard((prev) => {
      if (prev === undefined) return prev
      return prev.pinned ? { ...prev, visible: false } : undefined
    })
  }

  const clearHighlightId = menu === undefined
    ? undefined
    : overlappingHighlightId(
      marks,
      menu.page,
      menu.rects.map(rect => ({ x: rect.origin.x, y: rect.origin.y, w: rect.size.width, h: rect.size.height })),
    )

  const selectionMenu = menu === undefined ? null : (
    <SelectionMenu
      screen={{ x: menu.screenX, y: menu.screenY }}
      mode={menu.mode}
      draft={draft}
      busy={busy}
      t={t}
      onCopy={async () => {
        try {
          await navigator.clipboard.writeText(menu.quote)
          return true
        } catch {
          return false
        }
      }}
      onExcerpt={!hasNotes || !notesPath || !appendExcerpt.current ? undefined : () => {
        appendExcerpt.current?.(menu.quote, notesPath, menu.page)
        setNotesOpen(true)
        setMenu(undefined)
        setSelectionClearVersion(version => version + 1)
      }}
      onHighlight={(color) => {
        setMenu({ ...menu, color })
        runMark({
          ref: paperPath,
          kind: 'highlight',
          quote: menu.quote,
          page: menu.page,
          rects: menu.rects,
          pageSize: menu.pageSize,
          color,
        })
      }}
      onClearHighlight={clearHighlightId === undefined ? undefined : () => {
        const id = clearHighlightId
        setBusy(true)
        setMenu(undefined)
        void removeMark(paperPath, id, marks.find(item => item.id === id)?.revision).then(async () => {
          setSelectionClearVersion(version => version + 1)
          await refreshMarks()
        }).catch((error: unknown) => {
          const text = error instanceof Error ? error.message : ''
          setBanner(text === '' ? t('markFailed') : text)
        }).finally(() => { setBusy(false) })
      }}
      onComment={() => { setMenu({ ...menu, mode: 'comment' }) }}
      onTranslate={() => { openTranslate(menu) }}
      onAsk={() => { setMenu({ ...menu, mode: 'ask' }) }}
      onDraftChange={setDraft}
      onSubmitDraft={submitDraft}
    />
  )

  const jumpToMark = useCallback((id: string) => {
    const mark = marks.find(item => item.id === id)
    if (mark === undefined) return
    setJump(prev => ({
      page: mark.page,
      rect: mark.rects[0],
      space: mark.space,
      nonce: (prev?.nonce ?? 0) + 1,
      recordBack: true,
    }))
  }, [marks])

  const jumpToNormalizedRegion = useCallback((pageNumber: number, bbox: NormalizedRegion) => {
    setJump(prev => ({
      page: pageNumber,
      rect: bbox,
      space: 'norm',
      nonce: (prev?.nonce ?? 0) + 1,
      recordBack: true,
    }))
  }, [])

  const jumpToReference = useCallback((ref: PdfReferenceItem) => {
    if (ref.page === undefined) return
    setJump(prev => ({
      page: ref.page!,
      rect: ref.rect ? { x: ref.rect.x, y: ref.rect.y, w: ref.rect.w, h: ref.rect.h } : undefined,
      space: ref.rect?.space ?? 'pt',
      nonce: (prev?.nonce ?? 0) + 1,
      recordBack: true,
    }))
  }, [])

  const handleAskFigureRegion = useCallback((item: PdfFigureRegionItem, captured: CapturedRegionImage | undefined) => {
    if (sessionId === undefined) {
      setBanner(t('noSession'))
      return
    }
    const pageNumber = item.pageIndex + 1
    const caption = item.title ?? `${item.category} (p.${pageNumber})`
    void (async () => {
      let markId: string | undefined
      if (captured) {
        try {
          const saved = await addMark({
            ref: paperPath,
            kind: 'ask',
            quote: caption,
            page: pageNumber,
            rects: [captured.pdfRect],
            pageSize: { width: captured.widthPt, height: captured.heightPt },
            question: caption,
            imageBase64: captured.base64,
          })
          markId = saved.id
          await refreshMarks()
        } catch {
          // Non-fatal
        }
      }
      await ask([
        `${paperPath} p.${pageNumber}`,
        markId ? `![[${paperPath}#mark=${markId}]]` : caption,
      ].join('\n'))
      setBanner(t('asked'))
    })().catch((cause: unknown) => {
      const text = cause instanceof Error ? cause.message : ''
      setBanner(text === '' ? t('askFailed') : text)
    })
  }, [sessionId, addMark, paperPath, refreshMarks, ask, t])

  const handleUpdateMark = useCallback(async (id: string, patch: { comment?: string, color?: HighlightColor }) => {
    await updateMark({ ref: paperPath, id, revision: marks.find(item => item.id === id)?.revision, ...patch })
    await refreshMarks()
  }, [updateMark, paperPath, refreshMarks, marks])

  const handleDeleteMark = useCallback(async (id: string) => {
    await removeMark(paperPath, id, marks.find(item => item.id === id)?.revision)
    await refreshMarks()
  }, [removeMark, paperPath, refreshMarks, marks])

  const handleToggleLeftPanel = useCallback((panel: PdfLeftPanel) => {
    setActiveLeftPanel(cur => (cur === panel ? null : panel))
  }, [])

  const handleToggleNotes = useCallback(() => {
    setNotesOpen(!notesOpen)
  }, [notesOpen, setNotesOpen])

  const handleToggleRegionSelect = useCallback(() => {
    setMenu(undefined)
    setRegionDraft(undefined)
    setRegionSelectActive(v => !v)
  }, [])

  const comparePane = (): ReactNode => {
    if (bytes === undefined) return null
    if (!liveCompare && activeVariant !== undefined) {
      const loaded = variantBytes?.id === activeVariant.id ? variantBytes : undefined
      if (loaded?.bytes === undefined) {
        return (
          <p className="m-0 flex h-full items-center justify-center px-3 text-sm font-medium text-muted-foreground">
            {loaded?.error ?? t('loading')}
          </p>
        )
      }
      return (
        <EmbedReader
          key={`${docScope}#variant:${activeVariant.id}`}
          role="translation"
          bytes={loaded.bytes}
          docId={`${docScope}#variant:${activeVariant.id}`}
          paperRef={activeVariant.path}
          marks={[]}
          pdfTone={pdfTone}
          onSetPdfTone={setPdfTone}
          translate={translateText}
          loadLayout={loadLayout}
          translationIdentity=""
          runTranslation={false}
          showTranslation={false}
          sync={sync}
          paneLabel={activeVariant.filename}
          selectionClearVersion={0}
          t={t}
        />
      )
    }
    return (
      <EmbedReader
        key={`${docScope}#compare`}
        role="translation"
        bytes={bytes}
        docId={`${docScope}#compare`}
        paperRef={paperPath}
        marks={[]}
        pdfTone={pdfTone}
        onSetPdfTone={setPdfTone}
        translate={translateText}
        loadLayout={loadLayout}
        translationIdentity={identity}
        runTranslation={false}
        showTranslation
        sentenceHoverBus={sentenceHoverBus}
        sync={sync}
        paneLabel={`${t('viewTranslated')} · ${targetLangLabel(targetLang)}`}
        selectionClearVersion={0}
        t={t}
      />
    )
  }

  let body: ReactNode
  if (status === 'empty') body = <p className="m-0 flex flex-1 items-center px-3 text-sm font-medium text-muted-foreground">{t('empty')}</p>
  else if (status === 'loading') body = <p className="m-0 flex flex-1 items-center px-3 text-sm font-medium text-muted-foreground">{t('loading')}</p>
  else if (status === 'missing' || status === 'error') {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto px-5 py-4 text-center text-sm">
        <FileQuestion className="size-7 shrink-0 text-muted-foreground" />
        <strong>{status === 'missing' ? t('missing') : t('loadFailed')}</strong>
        <span className="max-w-full break-words text-muted-foreground" role="status">
          {status === 'missing' ? banner || lastSegment(paperPath) : message}
        </span>
        <div className="flex flex-wrap justify-center gap-2">
          {status === 'missing' && props.downloadPdf && (
            <button type="button" className="reader-recover" disabled={downloading} onClick={async () => {
              setDownloading(true)
              setBanner('')
              try {
                await props.downloadPdf?.()
                setReload(n => n + 1)
              } catch (error) {
                setBanner(error instanceof Error && error.message || t('loadFailed'))
              } finally {
                setDownloading(false)
              }
            }}><Download />{t(downloading ? 'loading' : 'downloadPdf')}</button>
          )}
          <button type="button" className="reader-recover" disabled={downloading} onClick={() => setReload(n => n + 1)}>
            <RefreshCw />{t('translationRetry')}
          </button>
          {hasNotes && notesPath && (
            <button type="button" className="reader-recover" aria-pressed={notesOpen} onClick={handleToggleNotes}>{t('notes')}</button>
          )}
        </div>
      </div>
    )
  } else {
    const compare = mode === 'compare'
    body = bytes === undefined ? null : (
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {banner === '' ? null : (
          <p className={cn('m-3 whitespace-pre-wrap px-3 py-2 text-sm', PDF_FLOAT_CARD)}>{banner}</p>
        )}
        <div ref={areaRef} className="relative min-h-0 flex-1">
          <div className={cn('flex h-full min-h-0 min-w-0', compare && orientation === 'vertical' ? 'flex-col' : 'flex-row')}>
            <div className="relative min-h-0 min-w-0 flex-1">
              <EmbedReader
                key={docScope}
                role="source"
                bytes={bytes}
                docId={docScope}
                paperRef={paperPath}
                marks={marks}
                pdfTone={pdfTone}
                onSetPdfTone={setPdfTone}
                onSelect={onSelect}
                onDeselect={onDeselect}
                selectionClearVersion={selectionClearVersion}
                saveBookmarks={(nodes) => saveBookmarks(paperPath, nodes)}
                outlineOpen={activeLeftPanel === 'outline'}
                translate={translateText}
                translateRich={translatePassageRich}
                activeProvider={config.provider}
                activeModel={config.model}
                onCommitStage={commitTranslateStage}
                onDiscardStage={discardTranslateStage}
                loadLayout={loadLayout}
                loadOcrLayout={loadOcrLayout}
                translationIdentity={identity}
                runTranslation={mode === 'translated' || (compare && liveCompare)}
                showTranslation={mode === 'translated'}
                sentenceHoverBus={mode === 'translated' || (compare && liveCompare) ? sentenceHoverBus : undefined}
                sync={compare ? sync : undefined}
                paneLabel={compare ? t('viewOriginal') : undefined}
                jump={jump}
                regionSelectActive={regionSelectActive}
                onToggleRegionSelect={handleToggleRegionSelect}
                onExitRegionSelect={() => {
                  setRegionSelectActive(false)
                  setRegionDraft(undefined)
                }}
                regionDraft={regionDraft}
                onRegionDraftChange={setRegionDraft}
                references={references}
                verdicts={verdicts}
                onImportReference={handleImportReference}
                onOpenPaper={openPaper}
                onUpdateMark={handleUpdateMark}
                onDeleteMark={handleDeleteMark}
                translatePin={translateCard === undefined || !translateCard.pinned
                  ? undefined
                  : {
                      page: translateCard.page,
                      rects: translateCard.rects,
                      pageSize: translateCard.pageSize,
                      onOpen: (screen) => {
                        setTranslateCard(prev => prev === undefined ? prev : { ...prev, anchor: screen, visible: true })
                      },
                    }}
                menu={selectionMenu}
                t={t}
              />
            </div>
            {compare ? (
              <div
                data-pdf-compare-pane
                className={cn('relative min-h-0 min-w-0 flex-1 border-border', orientation === 'vertical' ? 'border-t' : 'border-l')}
              >
                {comparePane()}
              </div>
            ) : null}
          </div>
          <PdfLeftToolbar
            activePanel={activeLeftPanel}
            onTogglePanel={handleToggleLeftPanel}
            showOutline
            showPaperPanels={paperPath !== ''}
            marksCount={marks.length}
            t={t}
          />
          {activeLeftPanel === 'figures' || activeLeftPanel === 'references' || activeLeftPanel === 'annotations' ? (
            <ReaderSideDrawer
              activeTab={activeLeftPanel}
              onClose={() => setActiveLeftPanel(null)}
              marksCount={marks.length}
              referencesCount={references.length}
              t={t}
            >
              {activeLeftPanel === 'figures' ? (
                <FiguresPanel
                  paperPath={paperPath}
                  bytes={bytes}
                  loadRegions={loadRegions}
                  loadLayout={loadLayout}
                  onJumpToRegion={jumpToNormalizedRegion}
                  onAskRegion={handleAskFigureRegion}
                  t={t}
                />
              ) : activeLeftPanel === 'references' ? (
                <ReferencesPanel
                  references={references}
                  loading={refsLoading}
                  verdicts={verdicts}
                  checking={checkingCitations}
                  checkError={citationCheckError}
                  onRunCheck={handleRunCitationCheck}
                  onImportReference={handleImportReference}
                  onOpenPaper={openPaper}
                  onJumpToReference={jumpToReference}
                  t={t}
                />
              ) : (
                <AnnotationsPanel
                  key={docScope}
                  paperPath={paperPath}
                  marks={marks}
                  onJumpToMark={jumpToMark}
                  onUpdateMark={handleUpdateMark}
                  onDeleteMark={handleDeleteMark}
                  t={t}
                />
              )}
            </ReaderSideDrawer>
          ) : null}
          <PdfToolbar
            notesOpen={notesOpen}
            onToggleNotes={hasNotes && notesPath !== undefined ? handleToggleNotes : undefined}
            translation={{
              mode,
              onSelectMode: selectMode,
              snapshot,
              live: mode === 'translated' || liveCompare,
              onPause: () => { snapshot.run?.pause() },
              onRetry: () => { snapshot.run?.retry() },
              onRetranslateStale: () => { snapshot.run?.startRetranslate() },
              onCancelRetranslate: () => { snapshot.run?.cancelRetranslate() },
              config,
              configError,
              onPatchConfig: patchConfig,
              variants,
              compareSource,
              onCompareSource: selectCompareSource,
              sourcePeekEnabled,
              onToggleSourcePeek: handleToggleSourcePeek,
              exportStatus,
              onExportTranslatedPdf: handleExportTranslatedPdf,
              onCancelExport: handleCancelExport,
              onDownloadExportedPdf: handleDownloadExportedPdf,
            }}
            t={t}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="@container/pdf agentero-pdf agentero-surface flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col @min-[700px]/pdf:flex-row">
        {body}

        {hasNotes && notesPath && notesOpen && <NotesDivider {...notesWidth} label={t('resizeNotes')} />}
        {hasNotes && notesPath !== undefined ? (
          <aside
            key={`${workspaceCwd}::${notesPath}`}
            hidden={!notesOpen}
            aria-label={t('notes')}
            style={notesOpen ? { width: `clamp(285px, ${notesWidth.width}%, 55%)` } : { display: 'none' }}
            className="reader-notes flex h-1/2 min-h-0 min-w-0 flex-col border-t border-border @min-[700px]/pdf:h-auto @min-[700px]/pdf:border-t-0"
          >
            {props.renderNotes(notesPath, registerExcerpt)}
          </aside>
        ) : null}
      </div>
      <SourcePeekCard
        bus={sentenceHoverBus}
        enabled={status === 'ready' && mode === 'translated' && sourcePeekEnabled}
        t={t}
      />
      {regionDraft === undefined ? null : (
        <RegionActionPopover
          draft={regionDraft}
          busy={busy}
          onAsk={handleRegionAsk}
          onSaveAnnotation={handleRegionSaveAnnotation}
          onClose={() => setRegionDraft(undefined)}
          t={t}
        />
      )}
      {translateCard === undefined || !translateCard.visible ? null : (
        <TranslateCard
          anchor={translateCard.anchor}
          result={translateCard.result}
          error={translateCard.error}
          loading={translateCard.loading}
          pinned={translateCard.pinned}
          onTogglePin={toggleTranslatePin}
          onClose={closeTranslateCard}
          t={t}
        />
      )}
    </div>
  )
}
