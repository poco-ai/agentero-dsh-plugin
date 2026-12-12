import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'

export type LibraryT = PropsLocale<'agentero.library'>['t']

export type Request = (url: string, init?: RequestInit) => Promise<Response>

export interface VaultInfo {
  path: string
  name: string
  scope: string
  recentVaults: { path: string, name: string }[]
  canPick: boolean
}

export interface LibraryFace {
  notifyError(message: string): void
  /** Short success feedback, shown through the same toast as errors. */
  notify(message: string): void
  loadVault(): Promise<VaultInfo>
  loadPapers(): Promise<unknown>
  openPaper(id: string): boolean
  /** Open a vault-relative Markdown note; false when no notes opener is loaded. */
  openNote(path: string): boolean
  importId(text: string): Promise<void>
  importBib(text: string): Promise<void>
  /** Scoped bibliography / citation export through `POST /agentero/api/export`. */
  exportPapers(request: ExportRequest): Promise<ExportResult>
  discover(keyword: string): Promise<DiscoverItem[]>
  addTag(ref: string, tag: string): Promise<void>
  removeTag(ref: string, tag: string): Promise<void>
  deletePaper(ref: string): Promise<void>
  download(ref: string): Promise<void>
  /** Change the reading state of a row listed at `revision`. */
  setRead(ref: string, read: boolean, revision: string): Promise<void>
  /** Queue text as context on this tab's session without sending a turn. */
  addToChat(text: string): Promise<void>
  copyText(text: string): Promise<void>
}

export interface DiscoverItem {
  id: string
  title: string
  authors: string
  year: string
}

export interface PaperTag {
  name: string
  color?: string | null
  count?: number
}

export interface PaperRow {
  key: string
  openId: string
  title: string
  authors: string
  year: string
  tags: PaperTag[]
  /** null means the Host could not tell the reading state. */
  isRead: boolean | null
  /** Catalog revision the row was listed at; changing its reading state requires it. */
  revision: string
  /** Vault-relative parent folder, `papers` at the library root. */
  folder: string
  venue: string
  doi: string
  arxivId: string
  /** null when the catalog has no count. */
  citationCount: number | null
  /** null when the Host did not say. */
  hasPdf: boolean | null
  abstract: string
  /** Vault-relative default note path, empty when unknown. */
  notesPath: string
  addedAt: string
}

export interface LibraryMeta {
  folders: string[]
  allTags: PaperTag[]
}

export function errorText(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object' || !('error' in body)) return undefined
  const error = body.error
  if (typeof error === 'string' && error.trim() !== '') return error
  if (error !== null && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return undefined
}

function recordOf(body: unknown): Record<string, unknown> | undefined {
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : undefined
}

/** Some Host routes answer `{ ok, data }`; the rest answer the document itself. */
function unwrap(body: unknown): Record<string, unknown> | undefined {
  const record = recordOf(body)
  if (record === undefined) return undefined
  const data = recordOf(record.data)
  return data !== undefined && !('items' in record) && !('content' in record) ? data : record
}

/**
 * Rows from the Host's list document. `paper list` is paged and carries only
 * identity, state, tags, and a revision, so the Host completes every row with
 * `paper get` before answering `{ items: [...] }`.
 */
function paperItems(body: unknown): unknown[] | undefined {
  const items = unwrap(body)?.items
  return Array.isArray(items) ? items : undefined
}

function text(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

function authorsText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (!Array.isArray(value)) return ''
  const names: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim() !== '') names.push(item.trim())
    else {
      const record = recordOf(item)
      const name = record === undefined ? '' : text(record, 'name', 'literal') || [text(record, 'given'), text(record, 'family')].filter(Boolean).join(' ')
      if (name !== '') names.push(name)
    }
  }
  return names.join(', ')
}

function tagFrom(value: unknown): PaperTag | undefined {
  if (typeof value === 'string') {
    const name = value.trim()
    return name === '' ? undefined : { name }
  }
  const record = recordOf(value)
  if (record === undefined || typeof record.name !== 'string') return undefined
  const name = record.name.trim()
  if (name === '') return undefined
  const tag: PaperTag = { name }
  if (typeof record.color === 'string' && record.color.trim() !== '') tag.color = record.color.trim()
  if (typeof record.count === 'number' && Number.isFinite(record.count)) tag.count = record.count
  return tag
}

function tagsFrom(value: unknown): PaperTag[] {
  if (typeof value === 'string') {
    return value.split(',').map(name => name.trim()).filter(name => name !== '').map(name => ({ name }))
  }
  if (!Array.isArray(value)) return []
  const tags: PaperTag[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const tag = tagFrom(item)
    if (tag === undefined || seen.has(tag.name.toLowerCase())) continue
    seen.add(tag.name.toLowerCase())
    tags.push(tag)
  }
  return tags
}

/** Vault-relative path without leading/trailing slashes and with forward slashes. */
export function normalizeFolder(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\.?\/+|\/+$/g, '')
}

/** Parent folder of a paper path; rows that are bare ids live at the root. */
export function folderOf(path: string): string {
  const normalized = normalizeFolder(path)
  const slash = normalized.lastIndexOf('/')
  return slash <= 0 ? 'papers' : normalized.slice(0, slash)
}

function readState(record: Record<string, unknown>): boolean | null {
  if (record.state === 'read') return true
  if (record.state === 'unread') return false
  for (const key of ['read', 'isRead', 'is_read']) {
    if (typeof record[key] === 'boolean') return record[key] as boolean
  }
  return null
}

function countOf(record: Record<string, unknown>): number | null {
  for (const key of ['citationCount', 'citation_count', 'citations']) {
    const value = record[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.round(value)
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim())
  }
  return null
}

function hasPdfOf(record: Record<string, unknown>): boolean | null {
  for (const key of ['hasPdf', 'has_pdf']) {
    if (typeof record[key] === 'boolean') return record[key] as boolean
  }
  if (typeof record.pdfPath === 'string') return record.pdfPath.trim() !== ''
  if (record.pdfPath === null) return false
  return null
}

function yearOf(record: Record<string, unknown>): string {
  const year = text(record, 'year')
  if (year !== '') return year
  const date = text(record, 'date', 'published', 'publicationDate')
  const match = /^(\d{4})/.exec(date)
  return match === null ? '' : match[1]
}

function toRow(item: unknown, index: number): PaperRow | undefined {
  const record = recordOf(item)
  if (record === undefined) return undefined
  const path = typeof record.path === 'string' ? normalizeFolder(record.path) : ''
  const id = typeof record.id === 'string' ? record.id : ''
  const openId = path !== '' ? path : id
  const folder = text(record, 'folder')
  return {
    key: openId !== '' ? `${openId}:${index}` : String(index),
    openId,
    title: typeof record.title === 'string' ? record.title : '',
    authors: authorsText(record.authors),
    year: yearOf(record),
    tags: tagsFrom(record.tags),
    isRead: readState(record),
    revision: typeof record.revision === 'string' ? record.revision : '',
    folder: folder !== '' ? normalizeFolder(folder) : path !== '' ? folderOf(path) : 'papers',
    venue: text(record, 'venue', 'publication', 'journal', 'container_title', 'containerTitle'),
    doi: text(record, 'doi', 'DOI'),
    arxivId: text(record, 'arxivId', 'arxiv_id', 'arxiv'),
    citationCount: countOf(record),
    hasPdf: hasPdfOf(record),
    abstract: text(record, 'abstract'),
    notesPath: typeof record.notesPath === 'string' ? normalizeFolder(record.notesPath) : '',
    addedAt: text(record, 'addedAt', 'added_at', 'createdAt'),
  }
}

export function papersFrom(body: unknown): PaperRow[] {
  const items = paperItems(body)
  if (items === undefined) throw new Error('invalid papers response')
  const rows: PaperRow[] = []
  for (let index = 0; index < items.length; index += 1) {
    const row = toRow(items[index], index)
    if (row !== undefined) rows.push(row)
  }
  return rows
}

/** Optional `folders` and `allTags` next to `items`; older Hosts omit both. */
export function libraryMetaFrom(body: unknown): LibraryMeta {
  const record = unwrap(body)
  const folders = Array.isArray(record?.folders)
    ? record.folders.filter((value): value is string => typeof value === 'string' && value.trim() !== '').map(normalizeFolder)
    : []
  return { folders, allTags: tagsFrom(record?.allTags) }
}

export function shown(message: string, t: LibraryT): string {
  if (message === 'vault is not configured') return t('vaultMissing')
  if (message === 'invalid vault') return t('invalidVault')
  if (message === 'directory picker unavailable') return t('pickerUnavailable')
  if (message === 'invalid papers response') return t('invalid')
  if (message === '') return t('actionFailed')
  return message
}

export async function readJson(response: Response): Promise<unknown> {
  const body = await response.text()
  if (body.trim() === '') return undefined
  try {
    return JSON.parse(body) as unknown
  } catch {
    return undefined
  }
}

/** POST JSON; HTTP failures and `{ ok: false, error }` envelopes both reject. */
export async function postJson(url: string, body: unknown, request: Request = fetch): Promise<unknown> {
  const response = await request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  })
  const parsed = await readJson(response)
  if (!response.ok) throw new Error(errorText(parsed) ?? '')
  const record = recordOf(parsed)
  if (record?.ok === false) throw new Error(errorText(parsed) ?? '')
  return parsed
}

/** Candidates from `paper discover`: each item has an `identifier`, such as an arXiv id. */
export function discoverItems(body: unknown): DiscoverItem[] {
  const items = unwrap(body)?.items
  if (!Array.isArray(items)) return []
  const rows: DiscoverItem[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const record = recordOf(item)
    if (record === undefined) continue
    const id = text(record, 'identifier', 'arxivId', 'id')
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    const title = text(record, 'title') || id
    rows.push({ id, title, authors: authorsText(record.authors), year: yearOf(record) })
  }
  return rows
}

/** BibTeX from `paper export`, which keeps the document in `content`. */
export function bibText(body: unknown): string {
  const content = unwrap(body)?.content
  return typeof content === 'string' ? content : ''
}

export type ReadFilter = 'all' | 'unread' | 'read'

export interface LibraryFilter {
  query: string
  read: ReadFilter
  /** null shows every folder. */
  folder: string | null
  /** Include subfolders of `folder`. */
  recursive: boolean
  /** Every listed tag must be on the paper (ASCII case-insensitive). */
  tags: string[]
}

export const EMPTY_FILTER: LibraryFilter = { query: '', read: 'all', folder: null, recursive: true, tags: [] }

export function filterActive(filter: LibraryFilter): boolean {
  return filter.query.trim() !== '' || filter.read !== 'all' || filter.folder !== null || filter.tags.length !== 0
}

export function inFolder(paper: PaperRow, folder: string | null, recursive = true): boolean {
  if (folder === null) return true
  const scope = normalizeFolder(folder).toLowerCase()
  const own = paper.folder.toLowerCase()
  if (own === scope) return true
  return recursive && own.startsWith(`${scope}/`)
}

/**
 * Compose reading-state, folder, tag, and text filters. Unknown reading states
 * never count as unread or read.
 */
export function filterPapers(papers: PaperRow[], filter: Partial<LibraryFilter>): PaperRow[] {
  const { query = '', read = 'all', folder = null, recursive = true, tags = [] } = filter
  const needle = query.trim().toLowerCase()
  const wanted = tags.map(tag => tag.toLowerCase())
  return papers.filter((paper) => {
    if (read === 'unread' && paper.isRead !== false) return false
    if (read === 'read' && paper.isRead !== true) return false
    if (!inFolder(paper, folder, recursive)) return false
    if (wanted.length !== 0) {
      const own = new Set(paper.tags.map(tag => tag.name.toLowerCase()))
      if (!wanted.every(tag => own.has(tag))) return false
    }
    if (needle === '') return true
    return paper.title.toLowerCase().includes(needle)
      || paper.authors.toLowerCase().includes(needle)
      || paper.venue.toLowerCase().includes(needle)
      || paper.doi.toLowerCase().includes(needle)
      || paper.arxivId.toLowerCase().includes(needle)
      || paper.tags.some(tag => tag.name.toLowerCase().includes(needle))
  })
}

export interface LibraryFolder {
  path: string
  name: string
  depth: number
  /** Papers in this folder and its subfolders. */
  count: number
}

/**
 * Every folder below `papers/` that holds papers, plus the Host's folder list
 * (which can name empty folders). Ancestors are included so the tree has no holes.
 */
export function libraryFolders(papers: PaperRow[], extra: string[] = []): LibraryFolder[] {
  const counts = new Map<string, { path: string, count: number }>()
  const touch = (path: string, add: number): void => {
    const key = path.toLowerCase()
    const current = counts.get(key)
    if (current === undefined) counts.set(key, { path, count: add })
    else current.count += add
  }
  const ancestors = (folder: string): string[] => {
    const segments = normalizeFolder(folder).split('/').filter(Boolean)
    const out: string[] = []
    for (let index = 2; index <= segments.length; index += 1) out.push(segments.slice(0, index).join('/'))
    return out
  }
  for (const folder of extra) for (const path of ancestors(folder)) touch(path, 0)
  for (const paper of papers) for (const path of ancestors(paper.folder)) touch(path, 1)
  return [...counts.values()]
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }))
    .map(({ path, count }) => {
      const segments = path.split('/')
      return { path, name: segments[segments.length - 1], depth: segments.length - 2, count }
    })
}

/** Breadcrumb segments below the library root, e.g. `papers/a/b` → a, a/b. */
export function folderCrumbs(folder: string | null): { name: string, path: string }[] {
  if (folder === null) return []
  const segments = normalizeFolder(folder).split('/').filter(Boolean)
  return segments.slice(1).map((name, index) => ({ name, path: segments.slice(0, index + 2).join('/') }))
}

/**
 * Tags known to the vault: the Host's `allTags` (with colors) merged with tags
 * seen on rows, each with how many listed papers carry it.
 */
export function vaultTags(papers: PaperRow[], allTags: PaperTag[] = []): PaperTag[] {
  const byName = new Map<string, PaperTag>()
  for (const tag of allTags) byName.set(tag.name.toLowerCase(), { ...tag, count: 0 })
  for (const paper of papers) {
    for (const tag of paper.tags) {
      const key = tag.name.toLowerCase()
      const current = byName.get(key)
      if (current === undefined) byName.set(key, { ...tag, count: 1 })
      else {
        current.count = (current.count ?? 0) + 1
        if ((current.color === undefined || current.color === null) && tag.color) current.color = tag.color
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
}

// ---------------------------------------------------------------------------
// Export

export type ExportFormat = 'bibtex' | 'biblatex' | 'ris' | 'csl-json' | 'text'
export type CitationStyle = 'apa' | 'mla' | 'ieee' | 'gbt7714' | 'chicago'
export type QuickCopyFormat = 'bibtex' | CitationStyle

export const EXPORT_FORMATS: readonly ExportFormat[] = ['bibtex', 'biblatex', 'ris', 'csl-json', 'text']
export const CITATION_STYLES: readonly CitationStyle[] = ['apa', 'mla', 'ieee', 'gbt7714', 'chicago']
export const QUICK_COPY_FORMATS: readonly QuickCopyFormat[] = ['bibtex', ...CITATION_STYLES]

export type ExportScope =
  | { kind: 'all' }
  | { kind: 'folder', path: string, recursive: boolean }
  | { kind: 'paths', paths: string[] }

export interface ExportRequest {
  format: ExportFormat
  style?: CitationStyle
  scope: ExportScope
}

export interface ExportIssue {
  path: string
  title: string
  code: string
  message: string
  fields: string[]
}

export interface ExportResult {
  content: string
  count: number
  filename: string
  ext: string
  warnings: ExportIssue[]
  skipped: { path: string, title: string }[]
}

/** Body for `POST /agentero/api/export`, with both `scope` and the CLI-style shorthands. */
export function exportRequestBody(request: ExportRequest): Record<string, unknown> {
  const body: Record<string, unknown> = { format: request.format, scope: request.scope }
  if (request.format === 'text') body.style = request.style ?? 'apa'
  if (request.scope.kind === 'paths') body.refs = request.scope.paths
  if (request.scope.kind === 'folder') {
    body.folder = request.scope.path
    if (!request.scope.recursive) body.flat = true
  }
  return body
}

export function exportExtension(format: ExportFormat): string {
  if (format === 'bibtex' || format === 'biblatex') return 'bib'
  if (format === 'ris') return 'ris'
  if (format === 'csl-json') return 'json'
  return 'txt'
}

export function exportMime(ext: string): string {
  if (ext === 'bib') return 'application/x-bibtex'
  if (ext === 'ris') return 'application/x-research-info-systems'
  if (ext === 'json') return 'application/json'
  return 'text/plain'
}

function issues(value: unknown): ExportIssue[] {
  if (!Array.isArray(value)) return []
  const out: ExportIssue[] = []
  for (const item of value) {
    const record = recordOf(item)
    if (record === undefined) continue
    out.push({
      path: text(record, 'path'),
      title: text(record, 'title'),
      code: text(record, 'code'),
      message: text(record, 'message'),
      fields: Array.isArray(record.fields) ? record.fields.filter((field): field is string => typeof field === 'string') : [],
    })
  }
  return out
}

export function exportResultFrom(body: unknown, request: ExportRequest): ExportResult {
  const record = unwrap(body)
  const content = typeof record?.content === 'string' ? record.content : ''
  const report = recordOf(record?.report)
  const ext = typeof record?.ext === 'string' && /^[a-z]{2,5}$/.test(record.ext) ? record.ext : exportExtension(request.format)
  const filename = typeof record?.filename === 'string' && record.filename.trim() !== '' && !/[\\/]/.test(record.filename)
    ? record.filename.trim()
    : `library.${ext}`
  const count = typeof record?.count === 'number' && Number.isFinite(record.count) ? record.count : -1
  return {
    content,
    count,
    filename,
    ext,
    warnings: issues(report?.warnings),
    skipped: issues(report?.skipped).map(({ path, title }) => ({ path, title })),
  }
}

/** Export a scope; Hosts without `POST /export` still serve whole-library BibTeX. */
export async function requestExport(request: ExportRequest, call: Request): Promise<ExportResult> {
  const response = await call('/agentero/api/export', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(exportRequestBody(request)),
    cache: 'no-store',
  })
  if ((response.status === 404 || response.status === 405) && request.format === 'bibtex' && request.scope.kind === 'all') {
    const legacy = await call('/agentero/api/export/bib', { cache: 'no-store' })
    const body = await readJson(legacy)
    if (!legacy.ok) throw new Error(errorText(body) ?? '')
    return exportResultFrom(body, request)
  }
  const body = await readJson(response)
  if (!response.ok || recordOf(body)?.ok === false) throw new Error(errorText(body) ?? '')
  return exportResultFrom(body, request)
}

export function quickCopyRequest(format: QuickCopyFormat, paths: string[]): ExportRequest {
  return format === 'bibtex'
    ? { format: 'bibtex', scope: { kind: 'paths', paths } }
    : { format: 'text', style: format, scope: { kind: 'paths', paths } }
}

/** Display name of a format or style; only `text` needs translated copy. */
export function formatLabel(format: ExportFormat | QuickCopyFormat): string {
  switch (format) {
    case 'bibtex': return 'BibTeX'
    case 'biblatex': return 'BibLaTeX'
    case 'ris': return 'RIS'
    case 'csl-json': return 'CSL-JSON'
    case 'apa': return 'APA 7'
    case 'mla': return 'MLA 9'
    case 'ieee': return 'IEEE'
    case 'gbt7714': return 'GB/T 7714'
    case 'chicago': return 'Chicago'
    default: return format
  }
}

// ---------------------------------------------------------------------------
// Preferences (`3f75a9316`)

export interface ExportPrefs {
  panelFormat: ExportFormat
  panelStyle: CitationStyle
  quickCopy: QuickCopyFormat
}

export const DEFAULT_EXPORT_PREFS: ExportPrefs = { panelFormat: 'bibtex', panelStyle: 'apa', quickCopy: 'bibtex' }

const PREFS_KEY = 'agentero-dsh-library.export-prefs.v1'

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback
}

export function loadExportPrefs(storage: StorageLike | undefined = defaultStorage()): ExportPrefs {
  let raw: Record<string, unknown> = {}
  try {
    raw = recordOf(JSON.parse(storage?.getItem(PREFS_KEY) ?? '{}')) ?? {}
  } catch {
    raw = {}
  }
  return {
    panelFormat: oneOf(raw.panelFormat, EXPORT_FORMATS, DEFAULT_EXPORT_PREFS.panelFormat),
    panelStyle: oneOf(raw.panelStyle, CITATION_STYLES, DEFAULT_EXPORT_PREFS.panelStyle),
    quickCopy: oneOf(raw.quickCopy, QUICK_COPY_FORMATS, DEFAULT_EXPORT_PREFS.quickCopy),
  }
}

export function saveExportPrefs(patch: Partial<ExportPrefs>, storage: StorageLike | undefined = defaultStorage()): ExportPrefs {
  const next = { ...loadExportPrefs(storage), ...patch }
  try {
    storage?.setItem(PREFS_KEY, JSON.stringify(next))
  } catch {
    // Private mode or a full quota: preferences are best effort.
  }
  return next
}

/** Quick-copy formats in menu order: the remembered one first. */
export function quickCopyOrder(prefs: ExportPrefs): QuickCopyFormat[] {
  return [prefs.quickCopy, ...QUICK_COPY_FORMATS.filter(format => format !== prefs.quickCopy)]
}

// ---------------------------------------------------------------------------
// Chat context and batches

/** Structured paper references for the conversation, one block per paper. */
export function chatContextText(papers: PaperRow[]): string {
  const lines = papers.map((paper, index) => {
    const head = `${index + 1}. ${paper.title || paper.openId}`
    const meta = [
      paper.authors,
      paper.year,
      paper.venue,
      paper.doi === '' ? '' : `DOI: ${paper.doi}`,
      paper.arxivId === '' ? '' : `arXiv: ${paper.arxivId}`,
    ].filter(Boolean).join(' · ')
    return [head, meta === '' ? '' : `   ${meta}`, `   ref: ${paper.openId}`].filter(Boolean).join('\n')
  })
  return [`Agentero papers (${papers.length}):`, ...lines].join('\n')
}

export interface BatchOutcome<T> {
  done: T[]
  failed: { item: T, error: string }[]
}

/** Run `task` over `items`, at most `limit` at a time, collecting failures instead of stopping. */
export async function runBatch<T>(items: readonly T[], task: (item: T) => Promise<void>, limit = 4): Promise<BatchOutcome<T>> {
  const done: T[] = []
  const failed: { item: T, error: string }[] = []
  let next = 0
  const worker = async (): Promise<void> => {
    for (let index = next++; index < items.length; index = next++) {
      const item = items[index]
      try {
        await task(item)
        done.push(item)
      } catch (error) {
        failed.push({ item, error: error instanceof Error ? error.message : String(error) })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return { done, failed }
}

export async function setPaperRead(
  ref: string,
  read: boolean,
  revision: string,
  request: Request,
): Promise<void> {
  await postJson('/agentero/api/papers/read', { ref, read, revision }, request)
}
