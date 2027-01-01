import type { ChildProcess } from 'node:child_process'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  buildVaultPaperMatcher,
  normalizeArxivKey,
  normalizeDoiKey,
  normalizeTitleKey,
  type CatalogSettings,
} from './catalog.js'
import { isPaperAssetManifestPath, sanitizePaperMarkdownText, within } from './notes-files.js'
import { listEnrichedPapers, type EnrichedPaperRow } from './paper-list.js'
import { pickMainPdfFilename } from './pdf-file.js'
import { parsePaperFrontmatter } from './venue-metrics.js'
import { parseWikiReference } from './wiki-notes.js'

const DEFAULT_MIN_GHOST_CO_CITATIONS = 2
const DEFAULT_MAX_GHOST_NODES = 80
const MAX_GHOST_NODES_CAP = 500
const MAX_NOTE_TAGS = 12
const NOTE_EXCERPT_CHARS = 180
const PAPER_EXCERPT_CHARS = 200
const MIN_GHOST_TITLE_KEY_LEN = 12

const PAPER_INTERNAL_DIRS = new Set([
  'source',
  'assets',
  'marks',
  'attachments',
  'translations',
  'images',
])

const PAPER_MARKER_FILES = new Set([
  'paper.md',
  'notes.md',
  'metadata.json',
])

const ARXIV_CATEGORY_PREFIXES = [
  'computer science - ',
  'economics - ',
  'electrical engineering and systems science - ',
  'mathematics - ',
  'nonlinear sciences - ',
  'physics - ',
  'quantitative finance - ',
  'statistics - ',
  'astrophysics - ',
  'condensed matter - ',
  'quantitative biology - ',
  'high energy physics - ',
]

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'])

export interface VaultGraphSnapshotOptions {
  minGhostCoCitations?: number
  maxGhostNodes?: number
}

export interface VaultGraphNoteNode {
  kind: 'note'
  id: string
  path: string
  title: string
  tags: string[]
  excerpt: string | null
}

export interface VaultGraphPaperNode {
  kind: 'paper'
  id: string
  path: string
  title: string
  authors: string[]
  year: number | null
  venue: string | null
  citationCount: number | null
  paperNotesCount: number
  mainNotePath: string | null
  pdfPath: string | null
  tags: string[]
  doi: string | null
  arxivId: string | null
  excerpt: string | null
}

export interface VaultGraphPaperNoteNode {
  kind: 'paper_note'
  id: string
  path: string
  parentPaperId: string
  title: string
  isMainNote: boolean
  tags: string[]
  excerpt: string | null
}

export interface VaultGraphGhostNode {
  kind: 'ghost'
  id: string
  title: string
  authors: string[]
  year: number | null
  venue: string | null
  doi: string | null
  arxivId: string | null
  url: string | null
  identifier: string
  coCitedBy: string[]
}

export type VaultGraphNode =
  | VaultGraphNoteNode
  | VaultGraphPaperNode
  | VaultGraphPaperNoteNode
  | VaultGraphGhostNode

export type VaultGraphEdgeKind = 'wikilink' | 'citation' | 'bridge' | 'paper_note_link'

export interface VaultGraphEdge {
  source: string
  target: string
  kind: VaultGraphEdgeKind
  label: string | null
  viaPaperNote: string | null
  weight: number
}

export interface VaultGraphSnapshot {
  nodes: VaultGraphNode[]
  edges: VaultGraphEdge[]
  totalGhostCandidates: number
}

interface InternalPaperRecord {
  id: string
  path: string
  title: string
  authors: string[]
  year: number | null
  venue: string | null
  citationCount: number | null
  pdfPath: string | null
  tags: string[]
  doi: string | null
  arxivId: string | null
  excerpt: string | null
  summary: string | null
  abstract: string | null
}

interface ScannedMarkdownDoc {
  path: string
  body: string
  title: string
  tags: string[]
  aliases: string[]
  excerpt: string | null
  isPaperNote: boolean
  parentPaperId?: string
  isMainNote: boolean
}

type LinkEndpoint =
  | { kind: 'note', notePath: string }
  | { kind: 'paper', paperId: string }
  | { kind: 'paper_note', notePath: string, paperId: string }

interface RawCitationEntry {
  display: string | null
  title: string | null
  authors: string[]
  year: number | null
  venue: string | null
  doi: string | null
  arxivId: string | null
  url: string | null
  localMatchPath: string | null
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function nonEmptyTrimmed(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed === '' ? null : trimmed
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return null
}

function normalizeRelLexical(relPath: string): string {
  const posix = relPath.replaceAll('\\', '/').trim()
  const parts: string[] = []
  for (const seg of posix.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      parts.pop()
      continue
    }
    parts.push(seg)
  }
  return parts.join('/')
}

function stemOf(relPath: string): string {
  const base = path.posix.basename(relPath)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

function isMarkdownFilename(name: string): boolean {
  return /\.(?:md|mdx|markdown)$/i.test(name)
}

function isDerivedPaperMarkdown(name: string): boolean {
  const lower = name.toLowerCase()
  return lower === 'paper.md'
    || lower === 'translated.md'
    || /\.translated\.(?:md|mdx|markdown)$/i.test(lower)
    || /^translated\..*\.(?:md|mdx|markdown)$/i.test(lower)
}

function isInternalTagName(name: string): boolean {
  const trimmed = name.trim()
  if (trimmed === '') return true
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('state:') || lower.startsWith('@zotero:') || lower.startsWith('@arxiv:')) {
    return true
  }
  return ARXIV_CATEGORY_PREFIXES.some(prefix => lower.startsWith(prefix))
}

function filterPaperTags(rawTags: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of rawTags) {
    const clean = raw.trim().replace(/^#/, '').trim()
    if (clean === '' || isInternalTagName(clean)) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

function cleanDoi(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const stripped = raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)\]]+$/, '')
    .trim()
  return stripped === '' ? null : stripped
}

function cleanArxivId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = normalizeArxivKey(raw)
  return cleaned === '' ? null : cleaned
}

function parseYearNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const yr = Math.trunc(value)
    return yr >= 1000 && yr <= 9999 ? yr : null
  }
  if (typeof value === 'string') {
    const match = /\b(1[0-9]{3}|20[0-9]{2}|21[0-9]{2})\b/.exec(value.trim())
    if (match !== null) {
      const yr = Number.parseInt(match[1]!, 10)
      return Number.isFinite(yr) ? yr : null
    }
  }
  return null
}

function parseIntNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value)
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function extractDoiFromText(raw: string): string | null {
  const m = /\b10\.\d{4,9}\/[^\s<>)\]]+/i.exec(raw)
  return m ? cleanDoi(m[0]) : null
}

function extractArxivFromText(raw: string): string | null {
  const m = /(?:arxiv(?:\.org\/(?:abs|pdf)\/|:)\s*|CoRR,\s*abs\/)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+\/\d{7}(?:v\d+)?)/i.exec(raw)
  return m?.[1] ? cleanArxivId(m[1]) : null
}

function cleanExcerpt(raw: string | null | undefined, maxChars: number): string | null {
  if (typeof raw !== 'string') return null
  const collapsed = raw.trim().split(/\s+/).filter(Boolean).join(' ')
  if (collapsed === '') return null
  const chars = Array.from(collapsed)
  if (chars.length <= maxChars) return collapsed
  const sliced = chars.slice(0, Math.max(0, maxChars - 1)).join('').trimEnd()
  return `${sliced}…`
}

function stripLightweightMarkdown(input: string): string {
  let out = ''
  let rest = input
  while (rest.length > 0) {
    if (rest.startsWith('[[')) {
      const close = rest.indexOf(']]', 2)
      if (close >= 0) {
        const inner = rest.slice(2, close)
        const pipe = inner.indexOf('|')
        const display = pipe >= 0 ? inner.slice(pipe + 1) : inner
        out += display.trim()
        rest = rest.slice(close + 2)
        continue
      }
    }
    if (rest.startsWith('[')) {
      const closeBracket = rest.indexOf('](', 1)
      if (closeBracket >= 0) {
        const closeParen = rest.indexOf(')', closeBracket + 2)
        if (closeParen >= 0) {
          out += rest.slice(1, closeBracket)
          rest = rest.slice(closeParen + 1)
          continue
        }
      }
    }
    const ch = rest[0]!
    if (ch !== '*' && ch !== '`' && ch !== '~') {
      out += ch
    }
    rest = rest.slice(1)
  }
  return out
}

function opensFence(line: string): { char: string, len: number } | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
  if (match === null) return undefined
  const marker = match[1] ?? ''
  const info = match[2] ?? ''
  if (marker.startsWith('`') && info.includes('`')) return undefined
  const char = marker[0]
  if (char !== '`' && char !== '~') return undefined
  return { char, len: marker.length }
}

function closesFence(line: string, open: { char: string, len: number }): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
  if (match === null) return false
  const marker = match[1] ?? ''
  return marker[0] === open.char && marker.length >= open.len
}

function extractFirstH1(body: string): string | null {
  let fence: { char: string, len: number } | undefined
  for (const line of body.split(/\r?\n/)) {
    if (fence !== undefined) {
      if (closesFence(line, fence)) fence = undefined
      continue
    }
    const opened = opensFence(line)
    if (opened !== undefined) {
      fence = opened
      continue
    }
    const m = /^ {0,3}#[ \t]+(.*)$/.exec(line)
    if (m !== null) {
      const text = (m[1] ?? '').replace(/[ \t]+#+\s*$/, '').trim()
      if (text !== '') return text
    }
  }
  return null
}

function extractInlineTags(body: string): string[] {
  const tags: string[] = []
  let fence: { char: string, len: number } | undefined
  for (const line of body.split(/\r?\n/)) {
    if (fence !== undefined) {
      if (closesFence(line, fence)) fence = undefined
      continue
    }
    const opened = opensFence(line)
    if (opened !== undefined) {
      fence = opened
      continue
    }
    const trimmed = line.trimStart()
    if (/^#{1,6}[ \t]/.test(trimmed)) continue

    let inCode = false
    let inWikilink = false
    let idx = 0
    while (idx < line.length) {
      const ch = line[idx]!
      if (ch === '`') {
        inCode = !inCode
        idx += 1
        continue
      }
      if (!inCode) {
        if (ch === '[' && line[idx + 1] === '[') {
          inWikilink = true
          idx += 2
          continue
        }
        if (inWikilink && ch === ']' && line[idx + 1] === ']') {
          inWikilink = false
          idx += 2
          continue
        }
        if (!inWikilink && ch === '#') {
          const prev = idx === 0 ? '' : line[idx - 1]!
          const prevOk = idx === 0 || /\s/.test(prev) || '([,;，、'.includes(prev)
          const next = line[idx + 1] ?? ''
          if (prevOk && next !== '' && /[\p{L}]/u.test(next)) {
            let end = idx + 1
            while (end < line.length && /[\p{L}\p{N}_/-]/u.test(line[end]!)) {
              end += 1
            }
            const candidate = line.slice(idx + 1, end).replace(/\/+$/, '')
            if (candidate !== '') tags.push(candidate)
            idx = end
            continue
          }
        }
      }
      idx += 1
    }
  }
  return tags
}

function extractMarkdownExcerpt(body: string, maxChars: number): string | null {
  let fence: { char: string, len: number } | undefined
  const paragraphLines: string[] = []

  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (fence !== undefined) {
      if (closesFence(line, fence)) fence = undefined
      continue
    }
    const opened = opensFence(line)
    if (opened !== undefined) {
      fence = opened
      if (paragraphLines.length > 0) break
      continue
    }
    if (trimmed === '') {
      if (paragraphLines.length > 0) break
      continue
    }
    if (
      trimmed.startsWith('#')
      || trimmed === '---'
      || trimmed === '***'
      || trimmed === '___'
      || trimmed.startsWith('<!--')
      || trimmed.startsWith('![[')
      || trimmed.startsWith('![')
    ) {
      if (paragraphLines.length > 0) break
      continue
    }
    const cleanedLine = trimmed
      .replace(/^>\s?/, '')
      .replace(/^[-*]\s+/, '')
      .trim()
    if (cleanedLine === '') continue
    paragraphLines.push(cleanedLine)
    if (paragraphLines.length >= 3) break
  }

  if (paragraphLines.length === 0) return null
  const joined = paragraphLines.join(' ')
  return cleanExcerpt(stripLightweightMarkdown(joined), maxChars)
}

function stringListFromFrontmatter(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map(item => (typeof item === 'string' ? item.trim() : typeof item === 'number' ? String(item) : ''))
      .filter(Boolean)
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return value.split(',').map(s => s.trim()).filter(Boolean)
  }
  return []
}

function parseNoteMetadata(markdown: string, relPath: string): {
  body: string
  title: string
  tags: string[]
  aliases: string[]
  excerpt: string | null
} {
  const fm = parsePaperFrontmatter(markdown)
  const fmTitle = nonEmptyTrimmed(fm.fields.title)
  const firstH1 = extractFirstH1(fm.body)
  const title = fmTitle ?? firstH1 ?? stemOf(relPath)

  const fmTags = [
    ...stringListFromFrontmatter(fm.fields.tags),
    ...stringListFromFrontmatter(fm.fields.tag),
  ]
  const inlineTags = extractInlineTags(fm.body)
  const tags: string[] = []
  const seen = new Set<string>()
  for (const raw of [...fmTags, ...inlineTags]) {
    if (tags.length >= MAX_NOTE_TAGS) break
    const clean = raw.trim().replace(/^#/, '').trim()
    if (clean === '') continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(clean)
  }

  const aliases = stringListFromFrontmatter(fm.fields.aliases ?? fm.fields.alias)
  const excerpt = extractMarkdownExcerpt(fm.body, NOTE_EXCERPT_CHARS)
  return { body: fm.body, title, tags, aliases, excerpt }
}

interface SqlitePaperSupplement {
  path: string
  id?: string
  title?: string
  authors?: string[]
  year?: number | null
  date?: string
  venue?: string
  doi?: string
  arxivId?: string
  citationCount?: number | null
  summary?: string
  abstract?: string
  tags?: string[]
}

function parseTagsValue(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => {
        if (typeof item === 'string') return item.trim()
        const rec = recordOf(item)
        return rec ? (nonEmptyTrimmed(rec.name) ?? '') : ''
      })
      .filter(Boolean)
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      return parseTagsValue(JSON.parse(raw))
    } catch {
      return raw.split(',').map(s => s.trim()).filter(Boolean)
    }
  }
  return []
}

function parseAuthorsValue(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => {
        if (typeof item === 'string') return item.trim()
        const rec = recordOf(item)
        return rec ? (nonEmptyTrimmed(rec.name) ?? '') : ''
      })
      .filter(Boolean)
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      return parseAuthorsValue(JSON.parse(raw))
    } catch {
      return raw.split(/,\s*/).map(s => s.trim()).filter(Boolean)
    }
  }
  return []
}

function readCatalogSqlitePapers(vaultRoot: string): Map<string, SqlitePaperSupplement> {
  const result = new Map<string, SqlitePaperSupplement>()
  const dbPath = path.join(vaultRoot, '.agentero', 'catalog.sqlite')
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const tableCols = new Set<string>()
    try {
      const cols = db.prepare('PRAGMA table_info(papers)').all() as Record<string, unknown>[]
      for (const col of cols) {
        if (typeof col.name === 'string') tableCols.add(col.name)
      }
    } catch {
      return result
    }
    if (!tableCols.has('path')) return result

    const wanted = [
      'path',
      'id',
      'title',
      'authors_json',
      'year',
      'date',
      'publication',
      'venue',
      'abstract',
      'summary',
      'tags_json',
      'arxiv_id',
      'doi',
      'citation_count',
    ].filter(c => tableCols.has(c))

    const rows = db.prepare(`SELECT ${wanted.join(', ')} FROM papers`).all() as Record<string, unknown>[]
    for (const r of rows) {
      const rawPath = nonEmptyTrimmed(r.path)
      if (rawPath === null) continue
      const normPath = normalizeRelLexical(rawPath)
      if (normPath === '') continue
      const authors = tableCols.has('authors_json') ? parseAuthorsValue(r.authors_json) : undefined
      const tags = tableCols.has('tags_json') ? parseTagsValue(r.tags_json) : undefined
      const citationCount = parseIntNumber(r.citation_count)
      const year = parseYearNumber(r.year) ?? parseYearNumber(r.date)
      const venue = nonEmptyTrimmed(r.publication) ?? nonEmptyTrimmed(r.venue) ?? undefined
      const summary = nonEmptyTrimmed(r.summary) ?? undefined
      const abstract = nonEmptyTrimmed(r.abstract) ?? undefined
      const doi = cleanDoi(nonEmptyTrimmed(r.doi)) ?? undefined
      const arxivId = cleanArxivId(nonEmptyTrimmed(r.arxiv_id)) ?? undefined
      const title = nonEmptyTrimmed(r.title) ?? undefined
      const id = nonEmptyTrimmed(r.id) ?? undefined

      result.set(normPath, {
        path: normPath,
        ...(id !== undefined ? { id } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(authors !== undefined ? { authors } : {}),
        ...(year !== null ? { year } : {}),
        ...(venue !== undefined ? { venue } : {}),
        ...(doi !== undefined ? { doi } : {}),
        ...(arxivId !== undefined ? { arxivId } : {}),
        ...(citationCount !== null ? { citationCount } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(abstract !== undefined ? { abstract } : {}),
        ...(tags !== undefined ? { tags } : {}),
      })
    }
  } catch {
    // Missing or unreadable catalog.sqlite is handled gracefully.
  } finally {
    try { db?.close() } catch { /* ignore */ }
  }
  return result
}

async function findPrimaryPdfInDir(dirReal: string, paperRelPath: string): Promise<string | null> {
  let entries
  try {
    entries = await readdir(dirReal, { withFileTypes: true })
  } catch {
    return null
  }
  const pdfNames = entries
    .filter(e => e.isFile() && !e.isSymbolicLink() && e.name.toLowerCase().endsWith('.pdf'))
    .map(e => e.name)
  const chosen = pickMainPdfFilename(path.posix.basename(paperRelPath), pdfNames)
  return chosen !== undefined ? `${paperRelPath}/${chosen}` : null
}

async function readMetadataJson(paperReal: string): Promise<Record<string, unknown> | undefined> {
  try {
    const raw = await readFile(path.join(paperReal, 'metadata.json'), 'utf8')
    return recordOf(JSON.parse(raw))
  } catch {
    return undefined
  }
}

async function readPaperMdFrontmatter(paperReal: string): Promise<Record<string, unknown> | undefined> {
  try {
    const raw = await readFile(path.join(paperReal, 'PAPER.md'), 'utf8')
    const parsed = parsePaperFrontmatter(sanitizePaperMarkdownText(raw))
    return parsed.hasFrontmatter ? parsed.fields : undefined
  } catch {
    return undefined
  }
}

async function discoverDiskPaperPaths(vaultReal: string): Promise<string[]> {
  const papersLex = path.join(vaultReal, 'papers')
  let papersReal: string
  try {
    papersReal = await realpath(papersLex)
    const st = await lstat(papersReal)
    if (!st.isDirectory() || !within(vaultReal, papersReal, false)) return []
  } catch {
    return []
  }

  const found: string[] = []
  const walk = async (dirReal: string, relPosix: string, depth: number): Promise<void> => {
    if (depth > 8) return
    let entries
    try {
      entries = await readdir(dirReal, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))

    if (depth > 0) {
      const hasPaperMarker = entries.some((e) => {
        if (e.isSymbolicLink()) return false
        const lower = e.name.toLowerCase()
        if (e.isFile()) {
          return PAPER_MARKER_FILES.has(lower) || lower.endsWith('.pdf')
        }
        if (e.isDirectory()) {
          return PAPER_INTERNAL_DIRS.has(lower)
        }
        return false
      })
      if (hasPaperMarker) {
        found.push(relPosix)
        return
      }
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue
      if (depth > 0 && PAPER_INTERNAL_DIRS.has(entry.name.toLowerCase())) continue
      const childReal = path.join(dirReal, entry.name)
      try {
        const real = await realpath(childReal)
        if (!within(vaultReal, real, false)) continue
        await walk(real, `${relPosix}/${entry.name}`, depth + 1)
      } catch {
        // Ignore unreadable child dir
      }
    }
  }

  await walk(papersReal, 'papers', 0)
  return found
}

async function isExistingVaultSubdir(vaultReal: string, relPath: string): Promise<string | null> {
  const norm = normalizeRelLexical(relPath)
  if (norm === '' || norm.includes('..')) return null
  try {
    const targetReal = await realpath(path.join(vaultReal, ...norm.split('/')))
    if (!within(vaultReal, targetReal, false)) return null
    const st = await lstat(targetReal)
    return st.isDirectory() ? targetReal : null
  } catch {
    return null
  }
}

async function loadPapers(
  vaultReal: string,
  settings: CatalogSettings,
  children: Set<ChildProcess>,
): Promise<Map<string, InternalPaperRecord>> {
  const sqliteSupps = readCatalogSqlitePapers(vaultReal)
  let cliRows: EnrichedPaperRow[] = []
  try {
    const listed = await listEnrichedPapers({ ...settings, vault: vaultReal }, children)
    if (listed.ok) {
      cliRows = listed.rows
    }
  } catch {
    // Fall back to SQLite + disk scan
  }

  const candidatePaths = new Set<string>()
  const byPathCli = new Map<string, EnrichedPaperRow>()

  for (const row of cliRows) {
    const norm = normalizeRelLexical(row.path)
    if (norm === '') continue
    byPathCli.set(norm, row)
    candidatePaths.add(norm)
  }

  if (cliRows.length === 0) {
    for (const p of sqliteSupps.keys()) candidatePaths.add(p)
    const diskPaths = await discoverDiskPaperPaths(vaultReal)
    for (const p of diskPaths) candidatePaths.add(p)
  }

  const records = new Map<string, InternalPaperRecord>()
  const sortedPaths = [...candidatePaths].sort((a, b) => a.localeCompare(b))

  for (const paperPath of sortedPaths) {
    const dirReal = await isExistingVaultSubdir(vaultReal, paperPath)
    if (dirReal === null) continue

    const cli = byPathCli.get(paperPath)
    const sqlite = sqliteSupps.get(paperPath)
    const needsDiskMeta = cli === undefined || (cli.abstract === '' && sqlite?.summary === undefined && sqlite?.abstract === undefined)
    const metaJson = needsDiskMeta ? await readMetadataJson(dirReal) : undefined
    const fmFields = needsDiskMeta ? await readPaperMdFrontmatter(dirReal) : undefined

    const rawTitle = nonEmptyTrimmed(cli?.title)
      ?? sqlite?.title
      ?? nonEmptyTrimmed(metaJson?.title)
      ?? nonEmptyTrimmed(fmFields?.title)
      ?? stemOf(paperPath)

    const authors = cli && cli.authors.length > 0
      ? cli.authors
      : sqlite?.authors && sqlite.authors.length > 0
        ? sqlite.authors
        : parseAuthorsValue(metaJson?.authors ?? fmFields?.authors ?? fmFields?.author)

    const year = parseYearNumber(cli?.year)
      ?? parseYearNumber(cli?.date)
      ?? sqlite?.year
      ?? parseYearNumber(metaJson?.year ?? metaJson?.date)
      ?? parseYearNumber(fmFields?.year ?? fmFields?.date)

    const venue = nonEmptyTrimmed(cli?.venue)
      ?? sqlite?.venue
      ?? nonEmptyTrimmed(metaJson?.venue ?? metaJson?.publication ?? metaJson?.journal)
      ?? nonEmptyTrimmed(fmFields?.venue ?? fmFields?.publication ?? fmFields?.journal)

    const citationCount = cli?.citationCount !== undefined
      ? Math.round(cli.citationCount)
      : sqlite?.citationCount
        ?? parseIntNumber(metaJson?.citationCount ?? metaJson?.citation_count)
        ?? parseIntNumber(fmFields?.citationCount ?? fmFields?.citation_count)

    const rawTags = cli
      ? cli.tags.map(t => t.name)
      : sqlite?.tags && sqlite.tags.length > 0
        ? sqlite.tags
        : parseTagsValue(metaJson?.tags ?? fmFields?.tags)
    const tags = filterPaperTags(rawTags)

    const doi = cleanDoi(cli?.doi)
      ?? sqlite?.doi
      ?? cleanDoi(nonEmptyTrimmed(metaJson?.doi ?? fmFields?.doi))

    const arxivId = cleanArxivId(cli?.arxivId)
      ?? sqlite?.arxivId
      ?? cleanArxivId(nonEmptyTrimmed(metaJson?.arxivId ?? metaJson?.arxiv_id ?? metaJson?.arxiv ?? fmFields?.arxivId ?? fmFields?.arxiv_id ?? fmFields?.arxiv))

    const summary = sqlite?.summary
      ?? nonEmptyTrimmed(metaJson?.summary)
      ?? nonEmptyTrimmed(fmFields?.summary)
    const abstract = nonEmptyTrimmed(cli?.abstract)
      ?? sqlite?.abstract
      ?? nonEmptyTrimmed(metaJson?.abstract)
      ?? nonEmptyTrimmed(fmFields?.abstract)

    const excerpt = cleanExcerpt(summary ?? abstract, PAPER_EXCERPT_CHARS)
    const pdfPath = cli?.pdfPath ?? await findPrimaryPdfInDir(dirReal, paperPath)
    const id = nonEmptyTrimmed(cli?.id) ?? sqlite?.id ?? nonEmptyTrimmed(metaJson?.id) ?? paperPath

    records.set(paperPath, {
      id,
      path: paperPath,
      title: rawTitle,
      authors,
      year,
      venue,
      citationCount,
      pdfPath,
      tags,
      doi,
      arxivId,
      excerpt,
      summary,
      abstract,
    })
  }

  return records
}

async function scanStandaloneNotes(vaultReal: string): Promise<ScannedMarkdownDoc[]> {
  const docs: ScannedMarkdownDoc[] = []
  let notesDirName: string | null = null
  for (const cand of ['notes', 'Notes']) {
    try {
      const real = await realpath(path.join(vaultReal, cand))
      const st = await lstat(real)
      if (st.isDirectory() && within(vaultReal, real, false)) {
        notesDirName = path.relative(vaultReal, real).split(path.sep).join('/')
        break
      }
    } catch {
      // Try next
    }
  }
  if (notesDirName === null) return docs

  const walk = async (dirReal: string, relPrefix: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dirReal, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || isPaperAssetManifestPath(entry.name)) continue
      const fullLex = path.join(dirReal, entry.name)
      let real: string
      try {
        real = await realpath(fullLex)
        if (!within(vaultReal, real, false)) continue
      } catch {
        continue
      }
      const rel = `${relPrefix}/${entry.name}`
      if (entry.isDirectory()) {
        await walk(real, rel)
      } else if (entry.isFile() && isMarkdownFilename(entry.name)) {
        try {
          const text = await readFile(real, 'utf8')
          const meta = parseNoteMetadata(text, rel)
          docs.push({
            path: rel,
            body: meta.body,
            title: meta.title,
            tags: meta.tags,
            aliases: meta.aliases,
            excerpt: meta.excerpt,
            isPaperNote: false,
            isMainNote: false,
          })
        } catch {
          // Ignore unreadable file
        }
      }
    }
  }

  const notesReal = await realpath(path.join(vaultReal, ...notesDirName.split('/')))
  await walk(notesReal, notesDirName)
  return docs
}

async function scanPaperNotes(
  vaultReal: string,
  paperPath: string,
): Promise<ScannedMarkdownDoc[]> {
  const docs: ScannedMarkdownDoc[] = []
  const paperReal = await isExistingVaultSubdir(vaultReal, paperPath)
  if (paperReal === null) return docs

  const walk = async (dirReal: string, withinPaperPrefix: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dirReal, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || isPaperAssetManifestPath(entry.name)) continue
      const fullLex = path.join(dirReal, entry.name)
      let real: string
      try {
        real = await realpath(fullLex)
        if (!within(vaultReal, real, false)) continue
      } catch {
        continue
      }
      const withinRel = withinPaperPrefix === '' ? entry.name : `${withinPaperPrefix}/${entry.name}`
      if (entry.isDirectory()) {
        if (PAPER_INTERNAL_DIRS.has(entry.name.toLowerCase())) continue
        await walk(real, withinRel)
      } else if (entry.isFile() && isMarkdownFilename(entry.name)) {
        if (isDerivedPaperMarkdown(entry.name)) continue
        const fullRel = `${paperPath}/${withinRel}`
        const isMainNote = withinRel.toLowerCase() === 'notes.md'
        try {
          const text = await readFile(real, 'utf8')
          const meta = parseNoteMetadata(text, fullRel)
          docs.push({
            path: fullRel,
            body: meta.body,
            title: meta.title,
            tags: meta.tags,
            aliases: meta.aliases,
            excerpt: meta.excerpt,
            isPaperNote: true,
            parentPaperId: paperPath,
            isMainNote,
          })
        } catch {
          // Ignore unreadable file
        }
      }
    }
  }

  await walk(paperReal, '')
  return docs
}

interface ExtractedLink {
  baseTarget: string
  label: string | null
}

function formatWikiEdgeLabel(parsed: ReturnType<typeof parseWikiReference>): string | null {
  if (parsed.markId !== undefined) {
    return parsed.alias !== undefined ? `@${parsed.markId} · ${parsed.alias}` : `@${parsed.markId}`
  }
  if (parsed.heading !== undefined && parsed.heading !== '') {
    return parsed.alias ?? `#${parsed.heading}`
  }
  if (parsed.page !== undefined) {
    return parsed.alias ?? `p.${parsed.page}`
  }
  return parsed.alias ?? null
}

function stripInlineCodeSegments(line: string): string {
  let out = ''
  let i = 0
  while (i < line.length) {
    if (line[i] === '`') {
      let ticks = 0
      while (i + ticks < line.length && line[i + ticks] === '`') ticks += 1
      const closer = line.indexOf('`'.repeat(ticks), i + ticks)
      if (closer >= 0) {
        i = closer + ticks
        continue
      }
    }
    out += line[i]
    i += 1
  }
  return out
}

function extractMarkdownLinksFromBody(body: string): ExtractedLink[] {
  const out: ExtractedLink[] = []
  let fence: { char: string, len: number } | undefined

  for (const rawLine of body.split(/\r?\n/)) {
    if (fence !== undefined) {
      if (closesFence(rawLine, fence)) fence = undefined
      continue
    }
    const opened = opensFence(rawLine)
    if (opened !== undefined) {
      fence = opened
      continue
    }

    const line = stripInlineCodeSegments(rawLine)

    // 1. Wikilinks `[[...]]` and embeds `![[...]]`
    const wikiRe = /!?\[\[([^\]\r\n]+)\]\]/g
    let match: RegExpExecArray | null
    while ((match = wikiRe.exec(line)) !== null) {
      const parsed = parseWikiReference(match[0])
      if (parsed.baseTarget !== '') {
        out.push({
          baseTarget: parsed.baseTarget,
          label: formatWikiEdgeLabel(parsed),
        })
      }
    }

    // 2. Standard Markdown links `[label](href)` (excluding image embeds `![...]` and external URLs)
    const mdRe = /(?<!!)\[([^\]\r\n]+)\]\(([^)\r\n]+)\)/g
    while ((match = mdRe.exec(line)) !== null) {
      const rawLabel = (match[1] ?? '').trim()
      let rawHref = (match[2] ?? '').trim()
      if (rawHref === '' || rawHref.startsWith('#')) continue
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawHref)) continue
      // Strip optional title `"..."` after href
      rawHref = rawHref.replace(/\s+["'][^"']*["']\s*$/, '').trim()
      if (rawHref.startsWith('<') && rawHref.endsWith('>')) {
        rawHref = rawHref.slice(1, -1).trim()
      }
      const hashIdx = rawHref.indexOf('#')
      const pathPart = hashIdx >= 0 ? rawHref.slice(0, hashIdx) : rawHref
      let decoded = pathPart
      try {
        decoded = decodeURIComponent(pathPart)
      } catch {
        decoded = pathPart
      }
      if (decoded !== '') {
        out.push({
          baseTarget: decoded,
          label: rawLabel !== '' ? rawLabel : null,
        })
      }
    }
  }

  return out
}

interface LinkResolver {
  resolve(sourcePath: string, rawTarget: string): LinkEndpoint | null
}

function buildLinkResolver(
  paperRecords: ReadonlyMap<string, InternalPaperRecord>,
  noteDocs: readonly ScannedMarkdownDoc[],
  paperNoteDocs: readonly ScannedMarkdownDoc[],
): LinkResolver {
  const noteByLower = new Map<string, string>()
  const noteByStem = new Map<string, string>()
  const noteByTitle = new Map<string, string>()
  const noteByAlias = new Map<string, string>()

  for (const doc of noteDocs) {
    noteByLower.set(doc.path.toLowerCase(), doc.path)
    const stemKey = stemOf(doc.path).toLowerCase()
    if (!noteByStem.has(stemKey)) noteByStem.set(stemKey, doc.path)
    const titleKey = doc.title.trim().toLowerCase()
    if (titleKey !== '' && !noteByTitle.has(titleKey)) noteByTitle.set(titleKey, doc.path)
    for (const alias of doc.aliases) {
      const aliasKey = alias.trim().toLowerCase()
      if (aliasKey !== '' && !noteByAlias.has(aliasKey)) noteByAlias.set(aliasKey, doc.path)
    }
  }

  const paperNoteByLower = new Map<string, { notePath: string, paperId: string }>()
  for (const doc of paperNoteDocs) {
    if (doc.parentPaperId === undefined) continue
    paperNoteByLower.set(doc.path.toLowerCase(), {
      notePath: doc.path,
      paperId: doc.parentPaperId,
    })
  }

  const paperByLowerPath = new Map<string, string>()
  const paperById = new Map<string, string>()
  const paperByBasename = new Map<string, string>()
  const paperByDoi = new Map<string, string>()
  const paperByArxiv = new Map<string, string>()
  const paperByTitle = new Map<string, string>()
  const paperByPdfLower = new Map<string, string>()

  const sortedPaperPaths = [...paperRecords.keys()].sort((a, b) => a.localeCompare(b))
  for (const paperPath of sortedPaperPaths) {
    const rec = paperRecords.get(paperPath)!
    paperByLowerPath.set(paperPath.toLowerCase(), paperPath)
    if (rec.id !== '' && !paperById.has(rec.id.toLowerCase())) {
      paperById.set(rec.id.toLowerCase(), paperPath)
    }
    const base = path.posix.basename(paperPath).toLowerCase()
    if (base !== '' && !paperByBasename.has(base)) {
      paperByBasename.set(base, paperPath)
    }
    if (rec.doi !== null) {
      const dk = normalizeDoiKey(rec.doi)
      if (dk !== '' && !paperByDoi.has(dk)) paperByDoi.set(dk, paperPath)
    }
    if (rec.arxivId !== null) {
      const ak = normalizeArxivKey(rec.arxivId)
      if (ak !== '' && !paperByArxiv.has(ak)) paperByArxiv.set(ak, paperPath)
    }
    const tk = normalizeTitleKey(rec.title)
    if (tk !== '' && !paperByTitle.has(tk)) paperByTitle.set(tk, paperPath)
    if (rec.pdfPath !== null) {
      paperByPdfLower.set(rec.pdfPath.toLowerCase(), paperPath)
    }
  }

  const owningPaperOf = (relPath: string): string | null => {
    let cur = path.posix.dirname(relPath)
    while (cur !== '.' && cur !== '' && cur !== '/') {
      const hit = paperByLowerPath.get(cur.toLowerCase())
      if (hit !== undefined) return hit
      cur = path.posix.dirname(cur)
    }
    return null
  }

  const isPaperAssetWithin = (withinPaper: string): boolean => {
    const lower = withinPaper.toLowerCase()
    const firstSeg = lower.split('/')[0] ?? ''
    return lower === 'paper'
      || lower === 'paper.md'
      || lower.endsWith('.pdf')
      || PAPER_INTERNAL_DIRS.has(firstSeg)
  }

  const matchExactDocOrPaperPath = (cand: string, allowPaperAssetFallback: boolean): LinkEndpoint | null => {
    const norm = normalizeRelLexical(cand)
    if (norm === '') return null
    const lower = norm.toLowerCase()
    const withMd = lower.endsWith('.md') || lower.endsWith('.mdx') || lower.endsWith('.markdown')
      ? lower
      : `${lower}.md`

    const pnHit = paperNoteByLower.get(lower) ?? paperNoteByLower.get(withMd)
    if (pnHit !== undefined) {
      return { kind: 'paper_note', notePath: pnHit.notePath, paperId: pnHit.paperId }
    }

    const noteHit = noteByLower.get(lower) ?? noteByLower.get(withMd)
    if (noteHit !== undefined) {
      return { kind: 'note', notePath: noteHit }
    }

    const paperDirect = paperByLowerPath.get(lower) ?? paperByPdfLower.get(lower)
    if (paperDirect !== undefined) {
      return { kind: 'paper', paperId: paperDirect }
    }

    if (allowPaperAssetFallback) {
      const owning = owningPaperOf(norm)
      if (owning !== null) {
        const withinPaper = norm.slice(owning.length + 1)
        if (isPaperAssetWithin(withinPaper)) {
          return { kind: 'paper', paperId: owning }
        }
      }
    }

    return null
  }

  return {
    resolve(sourcePath: string, rawTarget: string): LinkEndpoint | null {
      const cleaned = rawTarget
        .trim()
        .replaceAll('\\', '/')
        .replace(/^\.\//, '')
        .replace(/^\/+|\/+$/g, '')
      if (cleaned === '') return null

      const ext = path.posix.extname(cleaned).toLowerCase()
      if (IMAGE_EXTENSIONS.has(ext)) return null

      // 1. Relative to source document directory (crucial for `./repro`, `../KV.md`, or sibling `[[repro]]`)
      const sourceDir = path.posix.dirname(sourcePath)
      if (sourceDir !== '.' && sourceDir !== '') {
        const relJoined = normalizeRelLexical(`${sourceDir}/${cleaned}`)
        if (relJoined !== '') {
          const relHit = matchExactDocOrPaperPath(relJoined, false)
          if (relHit !== null) return relHit
        }
      }

      // 2. Direct vault-relative paths (`notes/...`, `papers/...`)
      const directHit = matchExactDocOrPaperPath(cleaned, true)
      if (directHit !== null) return directHit

      if (!cleaned.toLowerCase().startsWith('notes/')) {
        const underNotes = matchExactDocOrPaperPath(`notes/${cleaned}`, false)
        if (underNotes !== null) return underNotes
      }
      if (!cleaned.toLowerCase().startsWith('papers/')) {
        const underPapers = matchExactDocOrPaperPath(`papers/${cleaned}`, true)
        if (underPapers !== null) return underPapers
      }

      // 3. Standalone note title, filename stem, or alias
      const lower = cleaned.toLowerCase()
      const stemLower = stemOf(cleaned).toLowerCase()
      if (!cleaned.includes('/')) {
        const noteStemHit = noteByStem.get(stemLower)
        if (noteStemHit !== undefined) return { kind: 'note', notePath: noteStemHit }
      }
      const noteTitleHit = noteByTitle.get(lower) ?? noteByAlias.get(lower)
      if (noteTitleHit !== undefined) return { kind: 'note', notePath: noteTitleHit }

      // 4. Paper ID, folder basename, DOI, arXiv ID, or title
      const cleanDoiKey = normalizeDoiKey(cleaned)
      const cleanArxivKey = normalizeArxivKey(cleaned)
      const cleanTitleKey = normalizeTitleKey(cleaned)

      const paperMatch = paperById.get(lower)
        ?? (!cleaned.includes('/') ? paperByBasename.get(lower) : undefined)
        ?? (cleanDoiKey !== '' ? paperByDoi.get(cleanDoiKey) : undefined)
        ?? (cleanArxivKey !== '' ? paperByArxiv.get(cleanArxivKey) : undefined)
        ?? (cleanTitleKey !== '' ? paperByTitle.get(cleanTitleKey) : undefined)
      if (paperMatch !== undefined) {
        return { kind: 'paper', paperId: paperMatch }
      }

      return null
    },
  }
}

class EdgeAccumulator {
  private readonly map = new Map<string, VaultGraphEdge>()

  add(
    source: string,
    target: string,
    kind: VaultGraphEdgeKind,
    label: string | null,
    viaPaperNote: string | null,
  ): void {
    if (source === target) return
    const key = `${kind}\0${source}\0${target}\0${viaPaperNote ?? ''}`
    const existing = this.map.get(key)
    if (existing !== undefined) {
      existing.weight += 1
      if (existing.label === null && label !== null) {
        existing.label = label
      }
      return
    }
    this.map.set(key, {
      source,
      target,
      kind,
      label,
      viaPaperNote,
      weight: 1,
    })
  }

  intoSortedEdges(): VaultGraphEdge[] {
    const edges = [...this.map.values()]
    edges.sort((a, b) => (
      compareStrings(a.kind, b.kind)
      || compareStrings(a.source, b.source)
      || compareStrings(a.target, b.target)
      || compareStrings(a.viaPaperNote ?? '', b.viaPaperNote ?? '')
    ))
    return edges
  }
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function parseCitationRecord(rawEntry: unknown): RawCitationEntry | null {
  const rec = recordOf(rawEntry)
  if (rec === undefined) return null
  const meta = recordOf(rec.metadata) ?? rec
  const localMatch = recordOf(rec.localMatch ?? rec.local_match)
  const rawText = nonEmptyTrimmed(rec.raw) ?? ''

  const title = nonEmptyTrimmed(meta.title ?? rec.title)
  const rawAuthors = meta.authors ?? rec.authors
  const authors = Array.isArray(rawAuthors)
    ? rawAuthors
      .map((a) => {
        if (typeof a === 'string') return a.trim()
        const aRec = recordOf(a)
        return aRec ? (nonEmptyTrimmed(aRec.name) ?? '') : ''
      })
      .filter(Boolean)
    : typeof rawAuthors === 'string' && rawAuthors.trim() !== ''
      ? rawAuthors.split(/,\s*/).map(s => s.trim()).filter(Boolean)
      : []

  const year = parseYearNumber(meta.year ?? rec.year ?? meta.date ?? rec.date)
  const venue = nonEmptyTrimmed(meta.venue ?? meta.publication ?? meta.journal ?? rec.venue ?? rec.publication)
  const doi = cleanDoi(nonEmptyTrimmed(meta.doi ?? meta.DOI ?? rec.doi ?? rec.DOI))
    ?? (rawText !== '' ? extractDoiFromText(rawText) : null)
  const arxivId = cleanArxivId(nonEmptyTrimmed(meta.arxivId ?? meta.arxiv_id ?? meta.arxiv ?? rec.arxivId ?? rec.arxiv_id ?? rec.arxiv))
    ?? (rawText !== '' ? extractArxivFromText(rawText) : null)
  const url = nonEmptyTrimmed(meta.url ?? rec.url)
  const display = nonEmptyTrimmed(rec.display) ?? nonEmptyTrimmed(rec.rawKey ?? rec.raw_key)
  const localMatchPath = nonEmptyTrimmed(
    localMatch?.paperPath ?? localMatch?.paper_path ?? rec.vaultPath ?? rec.vault_path,
  )

  if (title === null && doi === null && arxivId === null && localMatchPath === null) {
    return null
  }

  return {
    display,
    title,
    authors,
    year,
    venue,
    doi,
    arxivId,
    url,
    localMatchPath: localMatchPath !== null ? normalizeRelLexical(localMatchPath) : null,
  }
}

async function readPaperCitationSidecar(vaultReal: string, paperPath: string): Promise<RawCitationEntry[]> {
  const candidates = [
    path.join(vaultReal, ...paperPath.split('/'), 'source', 'agentero-cite.json'),
    path.join(vaultReal, ...paperPath.split('/'), 'source', 'citations.json'),
    path.join(vaultReal, ...paperPath.split('/'), 'source', 'references.json'),
    path.join(vaultReal, ...paperPath.split('/'), '.agentero', 'references.json'),
  ]

  for (const file of candidates) {
    let parsed: unknown
    try {
      const real = await realpath(file)
      if (!within(vaultReal, real, false)) continue
      parsed = JSON.parse(await readFile(real, 'utf8'))
    } catch {
      continue
    }

    let list: unknown[] = []
    if (Array.isArray(parsed)) {
      list = parsed
    } else {
      const rec = recordOf(parsed)
      if (rec !== undefined) {
        if (Array.isArray(rec.citations)) list = rec.citations
        else if (Array.isArray(rec.references)) list = rec.references
        else if (Array.isArray(rec.items)) list = rec.items
      }
    }

    const out: RawCitationEntry[] = []
    for (const item of list) {
      const entry = parseCitationRecord(item)
      if (entry !== null) out.push(entry)
    }
    if (out.length > 0) return out
  }

  return []
}

interface GhostCluster {
  alive: boolean
  doi: string | null
  arxivId: string | null
  title: string | null
  authors: string[]
  year: number | null
  venue: string | null
  url: string | null
  citingPapers: Map<string, string | null>
}

class GhostAggregator {
  private readonly clusters: GhostCluster[] = []
  private readonly doiIndex = new Map<string, number>()
  private readonly arxivIndex = new Map<string, number>()
  private readonly titleIndex = new Map<string, number>()

  ingest(citingPaper: string, entry: RawCitationEntry): void {
    const cleanDoiVal = entry.doi
    const doiKey = cleanDoiVal !== null ? normalizeDoiKey(cleanDoiVal) : ''
    const arxivVal = entry.arxivId
    const arxivKey = arxivVal !== null ? normalizeArxivKey(arxivVal) : ''
    const titleVal = entry.title
    const titleKeyRaw = titleVal !== null ? normalizeTitleKey(titleVal) : ''
    const titleKey = titleKeyRaw.length >= MIN_GHOST_TITLE_KEY_LEN ? titleKeyRaw : ''

    if (doiKey === '' && arxivKey === '' && titleKey === '') {
      return
    }

    const matchedSet = new Set<number>()
    if (doiKey !== '' && this.doiIndex.has(doiKey)) matchedSet.add(this.doiIndex.get(doiKey)!)
    if (arxivKey !== '' && this.arxivIndex.has(arxivKey)) matchedSet.add(this.arxivIndex.get(arxivKey)!)
    if (titleKey !== '' && this.titleIndex.has(titleKey)) matchedSet.add(this.titleIndex.get(titleKey)!)
    const matched = [...matchedSet].sort((a, b) => a - b)

    let targetIdx: number
    if (matched.length > 0) {
      targetIdx = matched[0]!
      for (let i = 1; i < matched.length; i += 1) {
        this.mergeClusters(targetIdx, matched[i]!)
      }
    } else {
      targetIdx = this.clusters.length
      this.clusters.push({
        alive: true,
        doi: null,
        arxivId: null,
        title: null,
        authors: [],
        year: null,
        venue: null,
        url: null,
        citingPapers: new Map(),
      })
    }

    const cluster = this.clusters[targetIdx]!
    if (cluster.doi === null && cleanDoiVal !== null) cluster.doi = cleanDoiVal
    if (cluster.arxivId === null && arxivVal !== null) cluster.arxivId = arxivVal
    if (titleVal !== null && (cluster.title === null || titleVal.length > cluster.title.length)) {
      cluster.title = titleVal
    }
    if (entry.authors.length > cluster.authors.length) {
      cluster.authors = [...entry.authors]
    }
    if (cluster.year === null && entry.year !== null) cluster.year = entry.year
    if (cluster.venue === null && entry.venue !== null) cluster.venue = entry.venue
    if (cluster.url === null && entry.url !== null) cluster.url = entry.url

    const existingLabel = cluster.citingPapers.get(citingPaper)
    if (existingLabel === undefined) {
      cluster.citingPapers.set(citingPaper, entry.display)
    } else if (existingLabel === null && entry.display !== null) {
      cluster.citingPapers.set(citingPaper, entry.display)
    }

    if (doiKey !== '') this.doiIndex.set(doiKey, targetIdx)
    if (arxivKey !== '') this.arxivIndex.set(arxivKey, targetIdx)
    if (titleKey !== '') this.titleIndex.set(titleKey, targetIdx)
  }

  private mergeClusters(into: number, from: number): void {
    if (into === from) return
    const absorbed = this.clusters[from]
    const dst = this.clusters[into]
    if (!absorbed || !dst || !absorbed.alive) return

    absorbed.alive = false
    if (dst.doi === null && absorbed.doi !== null) dst.doi = absorbed.doi
    if (dst.arxivId === null && absorbed.arxivId !== null) dst.arxivId = absorbed.arxivId
    if (absorbed.title !== null && (dst.title === null || absorbed.title.length > dst.title.length)) {
      dst.title = absorbed.title
    }
    if (absorbed.authors.length > dst.authors.length) {
      dst.authors = absorbed.authors
    }
    if (dst.year === null && absorbed.year !== null) dst.year = absorbed.year
    if (dst.venue === null && absorbed.venue !== null) dst.venue = absorbed.venue
    if (dst.url === null && absorbed.url !== null) dst.url = absorbed.url

    for (const [paper, label] of absorbed.citingPapers) {
      const existing = dst.citingPapers.get(paper)
      if (existing === undefined) {
        dst.citingPapers.set(paper, label)
      } else if (existing === null && label !== null) {
        dst.citingPapers.set(paper, label)
      }
    }

    for (const [k, idx] of this.doiIndex) {
      if (idx === from) this.doiIndex.set(k, into)
    }
    for (const [k, idx] of this.arxivIndex) {
      if (idx === from) this.arxivIndex.set(k, into)
    }
    for (const [k, idx] of this.titleIndex) {
      if (idx === from) this.titleIndex.set(k, into)
    }
  }

  finalize(
    minCoCitations: number,
    maxGhostNodes: number,
    edgeAcc: EdgeAccumulator,
  ): { nodes: VaultGraphGhostNode[], totalGhostCandidates: number } {
    const candidates: { node: VaultGraphGhostNode, citingPapers: Map<string, string | null> }[] = []

    for (const cluster of this.clusters) {
      if (!cluster.alive || cluster.citingPapers.size < minCoCitations) continue
      const id = ghostStableId(cluster)
      if (id === null) continue
      const identifier = cluster.doi
        ?? (cluster.arxivId !== null ? `arXiv:${cluster.arxivId}` : null)
        ?? cluster.url
        ?? cluster.title
      if (identifier === null) continue

      const title = cluster.title ?? identifier
      const coCitedBy = [...cluster.citingPapers.keys()].sort(compareStrings)
      candidates.push({
        node: {
          kind: 'ghost',
          id,
          title,
          authors: cluster.authors,
          year: cluster.year,
          venue: cluster.venue,
          doi: cluster.doi,
          arxivId: cluster.arxivId,
          url: cluster.url,
          identifier,
          coCitedBy,
        },
        citingPapers: cluster.citingPapers,
      })
    }

    const totalGhostCandidates = candidates.length
    candidates.sort((a, b) => (
      (b.node.coCitedBy.length - a.node.coCitedBy.length)
      || ((b.node.year ?? 0) - (a.node.year ?? 0))
      || compareStrings(a.node.id, b.node.id)
    ))

    const retained = candidates.slice(0, maxGhostNodes)
    const nodes: VaultGraphGhostNode[] = []
    for (const item of retained) {
      for (const [citingPaper, label] of item.citingPapers) {
        edgeAcc.add(citingPaper, item.node.id, 'citation', label, null)
      }
      nodes.push(item.node)
    }

    return { nodes, totalGhostCandidates }
  }
}

function ghostStableId(cluster: GhostCluster): string | null {
  if (cluster.doi !== null) {
    const dk = normalizeDoiKey(cluster.doi)
    if (dk !== '') return `ghost:doi:${dk}`
  }
  if (cluster.arxivId !== null) {
    const ak = normalizeArxivKey(cluster.arxivId)
    if (ak !== '') return `ghost:arxiv:${ak}`
  }
  if (cluster.title !== null) {
    const tk = normalizeTitleKey(cluster.title)
    if (tk.length >= MIN_GHOST_TITLE_KEY_LEN) return `ghost:title:${tk}`
  }
  return null
}

function nodeKindRank(kind: VaultGraphNode['kind']): number {
  switch (kind) {
    case 'paper': return 0
    case 'note': return 1
    case 'paper_note': return 2
    case 'ghost': return 3
  }
}

export async function buildVaultGraphSnapshot(
  vault: string,
  settings: CatalogSettings,
  children: Set<ChildProcess>,
  options: VaultGraphSnapshotOptions = {},
): Promise<VaultGraphSnapshot> {
  const minCoCitations = options.minGhostCoCitations !== undefined && Number.isFinite(options.minGhostCoCitations)
    ? Math.max(1, Math.trunc(options.minGhostCoCitations))
    : DEFAULT_MIN_GHOST_CO_CITATIONS
  const maxGhostNodes = options.maxGhostNodes !== undefined && Number.isFinite(options.maxGhostNodes)
    ? Math.min(MAX_GHOST_NODES_CAP, Math.max(0, Math.trunc(options.maxGhostNodes)))
    : DEFAULT_MAX_GHOST_NODES

  let vaultReal: string
  try {
    vaultReal = await realpath(vault)
    const st = await lstat(vaultReal)
    if (!st.isDirectory()) {
      return { nodes: [], edges: [], totalGhostCandidates: 0 }
    }
  } catch {
    return { nodes: [], edges: [], totalGhostCandidates: 0 }
  }

  // 1. Load papers (CLI enriched listing with catalog.sqlite + disk fallback)
  const paperRecords = await loadPapers(vaultReal, settings, children)
  const paperNodes = new Map<string, VaultGraphPaperNode>()
  for (const [paperPath, rec] of paperRecords) {
    paperNodes.set(paperPath, {
      kind: 'paper',
      id: paperPath,
      path: paperPath,
      title: rec.title,
      authors: rec.authors,
      year: rec.year,
      venue: rec.venue,
      citationCount: rec.citationCount,
      paperNotesCount: 0,
      mainNotePath: null,
      pdfPath: rec.pdfPath,
      tags: rec.tags,
      doi: rec.doi,
      arxivId: rec.arxivId,
      excerpt: rec.excerpt,
    })
  }

  // 2. Scan standalone notes (`notes/**/*.md`) and paper sub-notes (`<paperDir>/**/*.md`)
  const standaloneDocs = await scanStandaloneNotes(vaultReal)
  const paperNoteGroups = await Promise.all(
    [...paperRecords.keys()].map(paperPath => scanPaperNotes(vaultReal, paperPath)),
  )
  const paperNoteDocs = paperNoteGroups.flat()

  const edgeAcc = new EdgeAccumulator()

  const noteNodes: VaultGraphNoteNode[] = standaloneDocs.map(doc => ({
    kind: 'note',
    id: doc.path,
    path: doc.path,
    title: doc.title,
    tags: doc.tags,
    excerpt: doc.excerpt,
  }))

  const paperNoteNodes: VaultGraphPaperNoteNode[] = []
  for (const doc of paperNoteDocs) {
    const parentPaperId = doc.parentPaperId!
    const parentPaper = paperNodes.get(parentPaperId)
    if (parentPaper !== undefined) {
      parentPaper.paperNotesCount += 1
      if (doc.isMainNote) {
        parentPaper.mainNotePath = doc.path
      }
    }
    edgeAcc.add(doc.path, parentPaperId, 'paper_note_link', null, null)
    paperNoteNodes.push({
      kind: 'paper_note',
      id: doc.path,
      path: doc.path,
      parentPaperId,
      title: doc.title,
      isMainNote: doc.isMainNote,
      tags: doc.tags,
      excerpt: doc.excerpt,
    })
  }

  // 3. Extract and resolve wikilinks/markdown links into `wikilink` and `bridge` edges
  const resolver = buildLinkResolver(paperRecords, standaloneDocs, paperNoteDocs)
  const allDocs = [...standaloneDocs, ...paperNoteDocs]
  for (const doc of allDocs) {
    const src: LinkEndpoint = doc.isPaperNote
      ? { kind: 'paper_note', notePath: doc.path, paperId: doc.parentPaperId! }
      : { kind: 'note', notePath: doc.path }

    const links = extractMarkdownLinksFromBody(doc.body)
    for (const link of links) {
      const tgt = resolver.resolve(doc.path, link.baseTarget)
      if (tgt === null) continue

      if (src.kind === 'note' && tgt.kind === 'note') {
        if (src.notePath !== tgt.notePath) {
          edgeAcc.add(src.notePath, tgt.notePath, 'wikilink', link.label, null)
        }
      } else if (src.kind === 'note' && tgt.kind === 'paper') {
        edgeAcc.add(src.notePath, tgt.paperId, 'bridge', link.label, null)
      } else if (src.kind === 'note' && tgt.kind === 'paper_note') {
        edgeAcc.add(src.notePath, tgt.paperId, 'bridge', link.label, tgt.notePath)
      } else if (src.kind === 'paper_note' && tgt.kind === 'note') {
        // Canonicalize bridge direction as `note -> paper` with `viaPaperNote`
        edgeAcc.add(tgt.notePath, src.paperId, 'bridge', link.label, src.notePath)
      } else if (src.kind === 'paper_note' && tgt.kind === 'paper_note') {
        if (src.paperId === tgt.paperId) {
          if (src.notePath !== tgt.notePath) {
            edgeAcc.add(src.notePath, tgt.notePath, 'wikilink', link.label, null)
          }
        } else {
          edgeAcc.add(src.paperId, tgt.paperId, 'bridge', link.label, tgt.notePath)
        }
      } else if (src.kind === 'paper_note' && tgt.kind === 'paper') {
        if (src.paperId !== tgt.paperId) {
          edgeAcc.add(src.paperId, tgt.paperId, 'bridge', link.label, null)
        }
      }
    }
  }

  // 4. Match citation sidecars against library papers and aggregate co-cited ghost papers
  const matcherRows: EnrichedPaperRow[] = [...paperRecords.values()].map(rec => ({
    id: rec.id,
    path: rec.path,
    title: rec.title,
    authors: rec.authors,
    year: rec.year !== null ? String(rec.year) : '',
    tags: rec.tags.map(name => ({ name })),
    state: 'unread',
    revision: '',
    folder: '',
    venue: rec.venue ?? '',
    date: '',
    doi: rec.doi ?? '',
    arxivId: rec.arxivId ?? '',
    status: '',
    abstract: rec.abstract ?? '',
    hasPdf: rec.pdfPath !== null,
    pdfPath: rec.pdfPath,
    translatedPdfs: [],
    noteCount: 0,
    notesPath: null,
    customProperties: {},
  }))
  const matchVault = buildVaultPaperMatcher(matcherRows)
  const ghostAgg = new GhostAggregator()

  const sidecarLists = await Promise.all(
    [...paperRecords.keys()].map(async (paperPath) => ({
      paperPath,
      entries: await readPaperCitationSidecar(vaultReal, paperPath),
    })),
  )

  for (const { paperPath, entries } of sidecarLists) {
    for (const entry of entries) {
      let targetPaper: string | null = null
      if (
        entry.localMatchPath !== null
        && entry.localMatchPath !== paperPath
        && paperRecords.has(entry.localMatchPath)
      ) {
        targetPaper = entry.localMatchPath
      } else {
        const matched = matchVault({
          ...(entry.doi !== null ? { doi: entry.doi } : {}),
          ...(entry.arxivId !== null ? { arxivId: entry.arxivId } : {}),
          ...(entry.title !== null ? { title: entry.title } : {}),
        })
        if (matched !== '' && matched !== paperPath && paperRecords.has(matched)) {
          targetPaper = matched
        }
      }

      if (targetPaper !== null) {
        edgeAcc.add(paperPath, targetPaper, 'citation', entry.display, null)
      } else {
        ghostAgg.ingest(paperPath, entry)
      }
    }
  }

  const { nodes: ghostNodes, totalGhostCandidates } = ghostAgg.finalize(
    minCoCitations,
    maxGhostNodes,
    edgeAcc,
  )

  // 5. Assemble deterministically sorted nodes & edges
  const nodes: VaultGraphNode[] = [
    ...paperNodes.values(),
    ...noteNodes,
    ...paperNoteNodes,
    ...ghostNodes,
  ]
  nodes.sort((a, b) => (
    (nodeKindRank(a.kind) - nodeKindRank(b.kind))
    || compareStrings(a.id, b.id)
  ))

  return {
    nodes,
    edges: edgeAcc.intoSortedEdges(),
    totalGhostCandidates,
  }
}
