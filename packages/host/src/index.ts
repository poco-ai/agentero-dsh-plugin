import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import type { ChildProcess } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import * as path from 'node:path'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { cliStatus, installManagedCli, resolveCliBin } from './cli-install.js'
import { runCliJson } from './cli-run.js'
import {
  changeTag, deletePaper, discoverArxiv, downloadPaper, exportBib, exportPapers, importBib, importId, setRead,
} from './catalog.js'
import {
  createVaultNote, createVaultNotesFolder, deleteVaultNote, listPaperNotes, listVaultNoteTree,
  locateVaultPath, readVaultFile, renameVaultNote, within, writeVaultNote,
} from './notes-files.js'
import { deleteMark, type MarkRect, readMarks, writeMark } from './marks-store.js'
import { bookmarkNodesFrom, writePdfBookmarks } from './bookmarks-write.js'
import { listVaultPdfVariants, locateVaultPdf, readVaultPdf } from './pdf-file.js'
import { listEnrichedPapers } from './paper-list.js'
import { registerTools } from './tools.js'
import type { ExportRequestInput, ExportScope } from './paper-export.js'
import {
  applyOpenAiCompatibleTranslatePreset,
  findOpenAiCompatibleTranslatePreset,
} from './translation/presets.js'
import {
  createRichTranslator,
  describeTranslateConfig,
  translationTarget,
  type DefaultTranslationModel,
  type RichTranslateText,
  type TranslateConfigSummary,
  type TranslationLlm,
} from './translate.js'
import { isAllowedApiHost } from './api-host.js'
import { selectVault, vaultInfo, vaultScope } from './vault.js'

/** Cordis plugin name. The loader row id matches this name. */
export const name = 'agentero-host'

/** HTTP routes are registered on the composition web server. `agents` cites into a session. `tools` exposes the vault to the model. */
export const inject = ['webServer', 'agents', 'tools', 'settings']

/**
 * Optional host settings. Omitted fields use the defaults below. Live fields
 * arrive as volatile references so Settings & PDF toolbar edits take effect
 * immediately without remounting this plugin.
 */
export interface Config {
  /** Vault directory. Empty until a later step opens it. */
  vault: Volatile<string>
  /** Executable name used to reach the Agentero CLI. */
  agenteroBin: Volatile<string>
  /** Agentero desktop settings file. Empty resolves `$XDG_CONFIG_HOME/agentero/settings.json`. */
  agenteroSettings: Volatile<string>
  /** Last selected knowledge bases in this DSH profile. */
  recentVaults: Volatile<string[]>
  /** Translation engine id (`auto` | `harness` | `indextranslate` | `tencenttransmart` | `huoshanweb` | `google` | `bing` | `cnki` | `openaiCompatible` | `deepl` | `desktop`). */
  translationEngine: Volatile<string>
  /** Default translation target language (`zh-CN`, `en`, etc.). */
  translationTargetLang: Volatile<string>
  /** Optional registered Harness route; both fields must be supplied together when overriding Harness default. */
  translationProvider: Volatile<string>
  translationModel: Volatile<string>
  /** Commercial / OpenAI-compatible translation credentials & preset fields. */
  translationApiKey: Volatile<string>
  translationBaseUrl: Volatile<string>
  translationOpenaiModel: Volatile<string>
  translationExtraBody: Volatile<string>
  /** Custom translation prompt overrides. */
  translationSystemPrompt: Volatile<string>
  translationUserPrompt: Volatile<string>
}

export const Config = z.object({
  vault: z.string().default('').volatile(),
  agenteroBin: z.string().default('agentero').volatile(),
  agenteroSettings: z.string().default('').volatile(),
  recentVaults: z.array(z.string()).default([]).volatile(),
  translationEngine: z.string().default('auto').volatile(),
  translationTargetLang: z.string().default('zh-CN').volatile(),
  translationProvider: z.string().default('').volatile(),
  translationModel: z.string().default('').volatile(),
  translationApiKey: z.string().default('').volatile(),
  translationBaseUrl: z.string().default('').volatile(),
  translationOpenaiModel: z.string().default('').volatile(),
  translationExtraBody: z.string().default('').volatile(),
  translationSystemPrompt: z.string().default('').volatile(),
  translationUserPrompt: z.string().default('').volatile(),
})

/** Plain values every handler reads; live fields delegate to their references + runtime quick-switch overlay. */
interface HostSettings {
  readonly vault: string
  readonly agenteroBin: string
  readonly agenteroSettings: string
  readonly recentVaults: string[]
  readonly translationEngine: string
  readonly translationTargetLang: string
  readonly translationProvider: string
  readonly translationModel: string
  readonly translationApiKey: string
  readonly translationBaseUrl: string
  readonly translationOpenaiModel: string
  readonly translationExtraBody: string
  readonly translationSystemPrompt: string
  readonly translationUserPrompt: string
}

/** Prefix owned by this plugin. Longer paths under it are answered here. */
const API_PREFIX = '/agentero/api'
const VAULT_PATH = '/agentero/api/vault'
const VAULT_PICK_PATH = '/agentero/api/vault/pick'
const VAULT_CREATE_PATH = '/agentero/api/vault/create'

/** Downloaded CLI status and one-click install for the settings page. */
const CLI_STATUS_PATH = '/agentero/api/cli'
const CLI_INSTALL_PATH = '/agentero/api/cli/install'

/** Paper list route. */
const PAPERS_PATH = '/agentero/api/papers'

/** Markdown notes under the configured vault or one paper folder (`?paper=...`). */
const NOTES_PATH = '/agentero/api/notes'

/** Read, write, create, rename, or delete one vault-relative note file. */
const NOTES_FILE_PATH = '/agentero/api/notes/file'

/** PDF bytes and sidecar variants for a paper directory or a `.pdf` path. */
const PDF_PATH = '/agentero/api/pdf'
const PDF_VARIANTS_PATH = '/agentero/api/pdf/variants'
/** Rewrite the outline (bookmarks) of one PDF. */
const PDF_BOOKMARKS_PATH = '/agentero/api/pdf/bookmarks'
const PDFIUM_WASM_PATH = '/agentero/api/pdfium.wasm'
const require = createRequire(import.meta.url)

/** List or add reading marks. */
const MARKS_PATH = '/agentero/api/marks'
/** Serve the PNG crop behind a visual region mark. */
const MARK_ASSET_PATH = '/agentero/api/marks/asset'
/** Translate PDF text and inspect/switch active translation engine. */
const TRANSLATE_PATH = '/agentero/api/translate'
const TRANSLATE_CONFIG_PATH = '/agentero/api/translate/config'

/** Queue a citation into the still-selected dsh session. */
const CONTEXT_PATH = '/agentero/api/context'

/** Import one identifier, or BibTeX on the `/bib` path. */
const IMPORT_PATH = '/agentero/api/import'
const IMPORT_BIB_PATH = '/agentero/api/import/bib'

/** Scoped bibliography/citation export + legacy full-catalog BibTeX export. */
const EXPORT_PATH = '/agentero/api/export'
const EXPORT_BIB_PATH = '/agentero/api/export/bib'

/** Add or remove one tag. */
const TAGS_PATH = '/agentero/api/papers/tags'

/** Move a paper to the recycle bin. */
const DELETE_PATH = '/agentero/api/papers/delete'

/** Set the reading state at the revision the row was listed with. */
const READ_PATH = '/agentero/api/papers/read'

/** Download a missing PDF. */
const DOWNLOAD_PATH = '/agentero/api/papers/download'

/** Short arXiv ranking for one keyword. */
const DISCOVER_PATH = '/agentero/api/discover'

/** Scaffolding a vault writes the catalog and bundled skills. */
const VAULT_CREATE_TIMEOUT_MS = 60_000

/** `mark add` may run PDFium and a translation request. */
const MARK_ADD_TIMEOUT_MS = 90_000

/** Largest JSON body accepted by `PUT /agentero/api/notes/file`. */
const NOTE_BODY_LIMIT = 8 * 1024 * 1024

/** Read a loader value; a field declared volatile arrives as a live reference. */
function liveValue(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && typeof (value as Volatile<unknown>).get === 'function') {
    return (value as Volatile<unknown>).get()
  }
  return value
}

function settingsFrom(config: unknown, overrides: Map<string, string>): HostSettings {
  const raw = config !== null && typeof config === 'object' ? config as Record<string, unknown> : {}
  const text = (key: string, fallback: string): string => {
    const overridden = overrides.get(key)
    if (overridden !== undefined) return overridden
    const value = liveValue(raw[key])
    return typeof value === 'string' ? value : fallback
  }
  const strings = (key: string): string[] => {
    const value = liveValue(raw[key])
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  }
  return {
    get vault() { return text('vault', '') },
    get agenteroBin() {
      const value = text('agenteroBin', 'agentero').trim()
      return value === '' ? 'agentero' : value
    },
    get agenteroSettings() { return text('agenteroSettings', '') },
    get recentVaults() { return strings('recentVaults') },
    get translationEngine() {
      const value = text('translationEngine', 'auto').trim()
      return value === '' ? 'auto' : value
    },
    get translationTargetLang() {
      const value = text('translationTargetLang', 'zh-CN').trim()
      return value === '' ? 'zh-CN' : value
    },
    get translationProvider() { return text('translationProvider', '') },
    get translationModel() { return text('translationModel', '') },
    get translationApiKey() { return text('translationApiKey', '') },
    get translationBaseUrl() { return text('translationBaseUrl', '') },
    get translationOpenaiModel() { return text('translationOpenaiModel', '') },
    get translationExtraBody() { return text('translationExtraBody', '') },
    get translationSystemPrompt() { return text('translationSystemPrompt', '') },
    get translationUserPrompt() { return text('translationUserPrompt', '') },
  }
}

interface VaultHost {
  canPick(): boolean
  pick(signal: AbortSignal): Promise<string | null>
  save(input: string): Promise<ReturnType<typeof vaultInfo>>
}

interface DirectoryPickerLike {
  capability(): { kind: string, pick?: (signal: AbortSignal) => Promise<string | null> }
}

interface SettingsLike {
  mutate(namespace: string, ops: { op: 'set', path: string[], value: unknown }[]): Promise<void>
}

interface CliInstallState {
  running: boolean
  error: string | null
}

function cliPayload(
  status: Awaited<ReturnType<typeof cliStatus>>,
  state: CliInstallState,
): Awaited<ReturnType<typeof cliStatus>> & { installing: boolean, installError: string | null } {
  return { ...status, installing: state.running, installError: state.error }
}

function pathnameOf(req: IncomingMessage): string | undefined {
  try {
    return new URL(req.url ?? '/', 'http://127.0.0.1').pathname
  } catch {
    return undefined
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

function sendRawJson(res: ServerResponse, body: string): void {
  res.statusCode = 200
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  res.end(body)
}

interface AgentInject {
  inject(message: {
    id: string
    role: 'user'
    content: readonly { type: 'text', text: string }[]
    source: { kind: 'user' }
  }): void
}

interface AgentRegistryLike {
  get(id: string): AgentInject | undefined
}

function queryParam(req: IncomingMessage, name: string): string | null {
  try {
    return new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get(name)
  } catch {
    return null
  }
}

function readTextBody(req: IncomingMessage): Promise<string | undefined> {
  const declared = req.headers['content-length']
  if (declared !== undefined) {
    const length = Number(declared)
    if (!Number.isFinite(length) || length > NOTE_BODY_LIMIT) return Promise.resolve(undefined)
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const cleanup = (): void => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
    }
    const finish = (value: string | undefined, error?: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      if (error !== undefined) reject(error instanceof Error ? error : new Error(String(error)))
      else resolve(value)
    }
    const onData = (chunk: Buffer | string): void => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > NOTE_BODY_LIMIT) {
        finish(undefined)
        return
      }
      chunks.push(buffer)
    }
    const onEnd = (): void => {
      finish(Buffer.concat(chunks).toString('utf8'))
    }
    const onError = (error: Error): void => {
      finish(undefined, error)
    }
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

function textFromBody(raw: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    if (!('text' in parsed) || typeof parsed.text !== 'string') return undefined
    return parsed.text
  } catch {
    return undefined
  }
}

function requireVault(settings: HostSettings, res: ServerResponse): boolean {
  if (settings.vault !== '') return true
  sendJson(res, 503, { error: 'vault is not configured' })
  return false
}

async function handlePapers(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
): Promise<void> {
  if (req.method !== 'GET') {
    res.statusCode = 405
    res.setHeader('allow', 'GET')
    res.end()
    return
  }
  if (!requireVault(settings, res)) return
  const listed = await listEnrichedPapers(settings, children)
  if (!listed.ok) {
    sendJson(res, 502, { error: listed.failure.message })
    return
  }
  sendJson(res, 200, {
    items: listed.rows,
    folders: listed.folders,
    allTags: listed.allTags,
  })
}

async function handleNotesList(settings: HostSettings, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.statusCode = 405
    res.setHeader('allow', 'GET')
    res.end()
    return
  }
  if (!requireVault(settings, res)) return
  const paper = queryParam(req, 'paper')
  if (paper !== null && paper.trim() !== '') {
    const includeBody = queryParam(req, 'includeBody') === '1' || queryParam(req, 'includeBody') === 'true'
    const listed = await listPaperNotes(settings.vault, paper.trim(), { includeBody })
    if (listed.status !== 200) {
      sendJson(res, listed.status, { error: listed.error })
      return
    }
    sendJson(res, 200, { paperPath: listed.paperPath, notes: listed.notes })
    return
  }
  const tree = await listVaultNoteTree(settings.vault)
  sendJson(res, 200, { notes: tree.notes, folders: tree.folders })
}

async function handleNotesFile(settings: HostSettings, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'PUT' && req.method !== 'POST' && req.method !== 'DELETE') {
    res.statusCode = 405
    res.setHeader('allow', 'GET, PUT, POST, DELETE')
    res.end()
    return
  }
  if (!requireVault(settings, res)) return

  if (req.method === 'GET') {
    const rawPath = queryParam(req, 'path')
    if (rawPath === null) {
      sendJson(res, 400, { error: 'invalid path' })
      return
    }
    const result = await readVaultFile(settings.vault, rawPath)
    if (result.status === 200) {
      sendJson(res, 200, { path: result.path, text: result.text })
      return
    }
    sendJson(res, result.status, { error: result.error })
    return
  }

  if (req.method === 'PUT') {
    const rawPath = queryParam(req, 'path')
    if (rawPath === null) {
      sendJson(res, 400, { error: 'invalid path' })
      return
    }
    const raw = await readTextBody(req)
    if (raw === undefined) {
      sendJson(res, 400, { error: 'invalid body' })
      req.destroy()
      return
    }
    const text = textFromBody(raw)
    if (text === undefined) {
      sendJson(res, 400, { error: 'invalid body' })
      return
    }
    const result = await writeVaultNote(settings.vault, rawPath, text)
    if (result.status === 200) {
      sendJson(res, 200, { path: result.path })
      return
    }
    sendJson(res, result.status, { error: result.error })
    return
  }

  if (req.method === 'DELETE') {
    let targetPath = queryParam(req, 'path')
    if (targetPath === null || targetPath.trim() === '') {
      const raw = await readTextBody(req)
      const parsed = raw !== undefined && raw.trim() !== '' ? objectBody(raw) : undefined
      targetPath = typeof parsed?.path === 'string' ? parsed.path : null
    }
    if (targetPath === null || targetPath.trim() === '') {
      sendJson(res, 400, { error: 'invalid path' })
      return
    }
    const deleted = await deleteVaultNote(settings.vault, targetPath.trim())
    if (deleted.status !== 200) {
      sendJson(res, deleted.status, { error: deleted.error })
      return
    }
    sendJson(res, 200, { ok: true, path: deleted.path })
    return
  }

  // POST /agentero/api/notes/file: { op: 'create' | 'mkdir' | 'rename' | 'delete', ... }
  const body = await readObject(req, res)
  if (body === undefined) return
  const op = typeof body.op === 'string' ? body.op.trim() : ''
  if (op === 'create') {
    const targetPath = typeof body.path === 'string' ? body.path.trim() : ''
    const text = typeof body.text === 'string' ? body.text : ''
    if (targetPath === '') {
      sendJson(res, 400, { error: 'invalid path' })
      return
    }
    const created = await createVaultNote(settings.vault, targetPath, text)
    if (created.status !== 200) {
      sendJson(res, created.status, { error: created.error })
      return
    }
    sendJson(res, 200, { path: created.path })
    return
  }
  if (op === 'mkdir') {
    const targetPath = typeof body.path === 'string' ? body.path.trim() : ''
    if (targetPath === '') {
      sendJson(res, 400, { error: 'invalid path' })
      return
    }
    const created = await createVaultNotesFolder(settings.vault, targetPath)
    if (created.status !== 200) {
      sendJson(res, created.status, { error: created.error })
      return
    }
    sendJson(res, 200, { path: created.path })
    return
  }
  if (op === 'rename') {
    const from = typeof body.from === 'string' ? body.from.trim() : ''
    const to = typeof body.to === 'string' ? body.to.trim() : ''
    if (from === '' || to === '') {
      sendJson(res, 400, { error: 'invalid path' })
      return
    }
    const renamed = await renameVaultNote(settings.vault, from, to)
    if (renamed.status !== 200) {
      sendJson(res, renamed.status, { error: renamed.error })
      return
    }
    sendJson(res, 200, { from: renamed.from, to: renamed.to, path: renamed.path })
    return
  }
  if (op === 'delete') {
    const targetPath = typeof body.path === 'string' ? body.path.trim() : ''
    if (targetPath === '') {
      sendJson(res, 400, { error: 'invalid path' })
      return
    }
    const deleted = await deleteVaultNote(settings.vault, targetPath)
    if (deleted.status !== 200) {
      sendJson(res, deleted.status, { error: deleted.error })
      return
    }
    sendJson(res, 200, { ok: true, path: deleted.path })
    return
  }
  sendJson(res, 400, { error: 'invalid op' })
}

function pdfiumWasmFile(): string {
  return require.resolve('@embedpdf/pdfium/pdfium.wasm')
}

function handlePdfiumWasm(req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405
    res.setHeader('allow', 'GET, HEAD')
    res.end()
    return
  }
  let file: string
  try {
    file = pdfiumWasmFile()
  } catch {
    sendJson(res, 404, { error: 'pdfium wasm missing' })
    return
  }
  res.statusCode = 200
  res.setHeader('content-type', 'application/wasm')
  res.setHeader('cache-control', 'public, max-age=86400')
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  const stream = createReadStream(file)
  stream.on('error', () => {
    if (!res.headersSent) res.statusCode = 404
    res.end()
  })
  stream.pipe(res)
}

async function handlePdf(settings: HostSettings, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.statusCode = 405
    res.setHeader('allow', 'GET')
    res.end()
    return
  }
  if (!requireVault(settings, res)) return
  const ref = queryParam(req, 'ref')
  if (ref === null || ref.trim() === '') {
    sendJson(res, 400, { error: 'invalid path' })
    return
  }
  const variant = queryParam(req, 'variant')
  const result = await readVaultPdf(settings.vault, ref, variant)
  if (result.status !== 200) {
    sendJson(res, result.status, { error: result.error })
    return
  }
  res.statusCode = 200
  res.setHeader('content-type', 'application/pdf')
  res.setHeader('cache-control', 'no-store')
  res.end(result.bytes)
}

async function handlePdfVariants(settings: HostSettings, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.statusCode = 405
    res.setHeader('allow', 'GET')
    res.end()
    return
  }
  if (!requireVault(settings, res)) return
  const ref = queryParam(req, 'ref')
  if (ref === null || ref.trim() === '') {
    sendJson(res, 400, { error: 'invalid path' })
    return
  }
  const result = await listVaultPdfVariants(settings.vault, ref.trim())
  if (result.status !== 200) {
    sendJson(res, result.status, { error: result.error })
    return
  }
  sendJson(res, 200, {
    paperPath: result.paperPath,
    mainPdf: result.mainPdf,
    variants: result.variants,
  })
}

async function handlePdfBookmarks(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'POST') {
    res.statusCode = 405
    res.setHeader('allow', 'POST')
    res.end()
    return
  }
  if (!requireVault(settings, res)) return
  const raw = await readTextBody(req)
  if (raw === undefined) {
    sendJson(res, 400, { error: 'invalid body' })
    req.destroy()
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  const record = parsed as Record<string, unknown>
  const ref = typeof record.ref === 'string' ? record.ref.trim() : ''
  if (ref === '') {
    sendJson(res, 400, { error: 'invalid path' })
    return
  }
  const nodes = bookmarkNodesFrom(record.nodes)
  if (nodes === undefined) {
    sendJson(res, 400, { error: 'invalid bookmarks' })
    return
  }
  const located = await locateVaultPdf(settings.vault, ref)
  if (located.status !== 200) {
    sendJson(res, located.status, { error: located.error })
    return
  }
  let saved: Uint8Array
  try {
    const bytes = await readFile(located.realPath)
    saved = await writePdfBookmarks(bytes, nodes)
  } catch (error) {
    const text = error instanceof Error ? error.message : ''
    sendJson(res, 422, { error: text === '' ? 'could not write bookmarks' : text })
    return
  }
  const temp = `${located.realPath}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(temp, saved)
    await rename(temp, located.realPath)
  } catch {
    await rm(temp, { force: true }).catch(() => undefined)
    sendJson(res, 500, { error: 'could not save bookmarks' })
    return
  }
  sendJson(res, 200, { ok: true })
}

interface MarkAddBody {
  ref: string
  kind: 'highlight' | 'ask' | 'translate' | 'visual'
  quote: string
  page: number
  rects?: MarkRect[]
  pageSize?: { width: number, height: number }
  color?: string
  comment?: string
  question?: string
  to?: string
  sourcePdfKey?: string
  asset?: { mediaType: string, data: string }
}

function markRects(value: unknown): MarkRect[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const rects: MarkRect[] = []
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return undefined
    const record = item as Record<string, unknown>
    const origin = record.origin !== null && typeof record.origin === 'object' ? record.origin as Record<string, unknown> : undefined
    const size = record.size !== null && typeof record.size === 'object' ? record.size as Record<string, unknown> : undefined
    const x = origin === undefined ? record.x : origin.x
    const y = origin === undefined ? record.y : origin.y
    const w = size === undefined ? record.w : size.width
    const h = size === undefined ? record.h : size.height
    if (typeof x !== 'number' || typeof y !== 'number') return undefined
    if (typeof w !== 'number' || typeof h !== 'number') return undefined
    if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined
    if (!Number.isFinite(w) || !Number.isFinite(h)) return undefined
    if (w <= 0 || h <= 0) return undefined
    rects.push({ x, y, w, h })
  }
  return rects
}

function markPageSize(value: unknown): { width: number, height: number } | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const width = record.width
  const height = record.height
  if (typeof width !== 'number' || typeof height !== 'number') return undefined
  if (!Number.isFinite(width) || !Number.isFinite(height)) return undefined
  if (!(width > 0) || !(height > 0)) return undefined
  return { width, height }
}

function markAddFrom(raw: string): MarkAddBody | undefined {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    const ref = typeof record.ref === 'string' ? record.ref.trim() : ''
    const quote = typeof record.quote === 'string' ? record.quote.trim() : ''
    const kind = record.kind
    const page = record.page
    if (ref === '' || (quote === '' && kind !== 'visual')) return undefined
    if (kind !== 'highlight' && kind !== 'ask' && kind !== 'translate' && kind !== 'visual') return undefined
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) return undefined
    const body: MarkAddBody = { ref, kind, quote, page }
    if (typeof record.comment === 'string' && record.comment.trim() !== '') body.comment = record.comment
    if (typeof record.question === 'string' && record.question.trim() !== '') body.question = record.question
    if (typeof record.to === 'string' && record.to.trim() !== '') body.to = record.to.trim()
    if (typeof record.color === 'string' && record.color.trim() !== '') body.color = record.color.trim()
    if (typeof record.sourcePdfKey === 'string' && record.sourcePdfKey.trim() !== '') body.sourcePdfKey = record.sourcePdfKey.trim()
    const asset = record.asset
    if (asset !== null && typeof asset === 'object' && !Array.isArray(asset)) {
      const item = asset as Record<string, unknown>
      const mediaType = typeof item.mediaType === 'string' ? item.mediaType : ''
      const data = typeof item.data === 'string' ? item.data : ''
      if (mediaType !== '' && data !== '') body.asset = { mediaType, data }
    }
    const rects = markRects(record.rects)
    if (rects !== undefined) body.rects = rects
    const pageSize = markPageSize(record.pageSize)
    if (pageSize !== undefined) body.pageSize = pageSize
    return body
  } catch {
    return undefined
  }
}

async function handleMarks(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
  richTranslate: RichTranslateText,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'DELETE') {
    res.statusCode = 405
    res.setHeader('allow', 'GET, POST, DELETE')
    res.end()
    return
  }
  if (!requireVault(settings, res)) return
  if (req.method === 'GET') {
    const ref = queryParam(req, 'ref')
    if (ref === null || ref.trim() === '') {
      sendJson(res, 400, { error: 'invalid path' })
      return
    }
    const sourcePdf = queryParam(req, 'sourcePdf') ?? undefined
    const result = await readMarks(settings.vault, ref.trim(), sourcePdf)
    if (!result.ok) {
      sendJson(res, result.status, { error: result.error })
      return
    }
    sendJson(res, 200, { paperPath: result.paperPath, sourcePdfKey: result.sourcePdfKey, marks: result.marks })
    return
  }
  if (req.method === 'DELETE') {
    const raw = await readTextBody(req)
    if (raw === undefined) {
      sendJson(res, 400, { error: 'invalid body' })
      req.destroy()
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      sendJson(res, 400, { error: 'invalid body' })
      return
    }
    const record = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
    const ref = typeof record?.ref === 'string' ? record.ref.trim() : ''
    const id = typeof record?.id === 'string' ? record.id.trim() : ''
    if (ref === '' || id === '') {
      sendJson(res, 400, { error: 'invalid body' })
      return
    }
    const removed = await deleteMark(settings.vault, ref, id)
    if (!removed.ok) {
      sendJson(res, removed.status, { error: removed.error })
      return
    }
    sendJson(res, 200, { ok: true, ids: removed.ids, path: removed.path })
    return
  }
  const raw = await readTextBody(req)
  if (raw === undefined) {
    sendJson(res, 400, { error: 'invalid body' })
    req.destroy()
    return
  }
  const body = markAddFrom(raw)
  if (body === undefined) {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  if (body.kind === 'translate' && (body.rects === undefined || body.pageSize === undefined || body.quote.length > 20_000)) {
    sendJson(res, 400, { error: 'translation requires selection rectangles, page size, and at most 20000 characters' })
    return
  }
  if (body.rects !== undefined && body.pageSize !== undefined) {
    const targetLang = translationTarget(body.to, settings.translationTargetLang)
    const translated = body.kind === 'translate'
      ? (await translateForResponse(richTranslate, body.quote, { target: targetLang }, res)).text
      : undefined
    const written = await writeMark(settings.vault, {
      ref: body.ref,
      kind: body.kind,
      quote: body.quote,
      page: body.page,
      rects: body.rects,
      pageSize: body.pageSize,
      ...(translated === undefined ? {} : { result: translated }),
      ...(body.color === undefined ? {} : { color: body.color }),
      ...(body.comment === undefined ? {} : { comment: body.comment }),
      ...(body.question === undefined ? {} : { question: body.question }),
      ...(body.sourcePdfKey === undefined ? {} : { sourcePdfKey: body.sourcePdfKey }),
      ...(body.asset === undefined ? {} : { asset: body.asset }),
    })
    if (!written.ok) {
      sendJson(res, written.status, { error: written.error })
      return
    }
    sendJson(res, 200, { ok: true, ids: written.ids, path: written.path, ...(translated === undefined ? {} : { marks: [{ result: translated }] }) })
    return
  }
  if (body.kind === 'visual') {
    sendJson(res, 400, { error: 'visual marks require selection rectangles and page size' })
    return
  }
  const args = [
    '--vault', settings.vault,
    '--json',
    'annotation', 'add', body.ref,
    '--kind', body.kind,
    '--quote', body.quote,
    '--page', String(body.page),
    '--occurrence', '1',
  ]
  if (body.color !== undefined) args.push('--mark-color', body.color)
  if (body.comment !== undefined) args.push('--comment', body.comment)
  if (body.question !== undefined) args.push('--question', body.question)
  const added = await runCliJson(
    await resolveCliBin(settings.agenteroBin),
    args,
    MARK_ADD_TIMEOUT_MS,
    children,
    'agentero annotation add',
  )
  if (!added.ok) {
    sendJson(res, 502, { error: added.failure.message })
    return
  }
  sendJson(res, 200, { ok: true, ids: markIdsOf(added.data) })
}

function markIdsOf(data: unknown): string[] {
  if (data === null || typeof data !== 'object' || !Array.isArray((data as { items?: unknown }).items)) return []
  return (data as { items: unknown[] }).items.flatMap((item) => {
    const id = item !== null && typeof item === 'object' ? (item as { id?: unknown }).id : undefined
    return typeof id === 'string' && id !== '' ? [id] : []
  })
}

async function handleMarkAsset(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405
    res.setHeader('allow', 'GET, HEAD')
    res.end()
    return
  }
  if (!requireVault(settings, res)) return
  const rawPath = queryParam(req, 'path')
  const relative = (rawPath ?? '').trim().replaceAll('\\', '/')
  if (!/(^|\/)marks\/assets\/[^/]+\.png$/.test(relative)) {
    sendJson(res, 400, { error: 'invalid path' })
    return
  }
  const located = await locateVaultPath(settings.vault, relative)
  if (!located.ok) {
    sendJson(res, located.status, { error: located.error })
    return
  }
  let real: string
  try {
    real = await realpath(located.location.lexical)
  } catch {
    sendJson(res, 404, { error: 'not found' })
    return
  }
  if (!within(located.location.root, real, false)) {
    sendJson(res, 400, { error: 'invalid path' })
    return
  }
  const stat = await lstat(real)
  if (!stat.isFile()) {
    sendJson(res, 400, { error: 'invalid path' })
    return
  }
  res.statusCode = 200
  res.setHeader('content-type', 'image/png')
  res.setHeader('cache-control', 'no-store')
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  res.end(await readFile(real))
}

async function translateForResponse(
  richTranslate: RichTranslateText,
  text: string,
  options: Parameters<RichTranslateText>[1],
  res: ServerResponse,
): Promise<Awaited<ReturnType<RichTranslateText>>> {
  const controller = new AbortController()
  const abort = (): void => { controller.abort() }
  res.once('close', abort)
  try {
    if (res.destroyed) controller.abort()
    return await richTranslate(text, options, controller.signal)
  } finally {
    res.off('close', abort)
  }
}

async function handleTranslate(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  richTranslate: RichTranslateText,
): Promise<void> {
  if (!requirePost(req, res) || !requireVault(settings, res)) return
  const body = await readObject(req, res)
  if (body === undefined) return
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (text === '' || text.length > 20_000) {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  const rawTarget = typeof body.to === 'string' && body.to.trim() !== ''
    ? body.to
    : typeof body.target === 'string' && body.target.trim() !== ''
      ? body.target
      : typeof body.targetLang === 'string' && body.targetLang.trim() !== ''
        ? body.targetLang
        : settings.translationTargetLang
  const target = translationTarget(rawTarget, settings.translationTargetLang)
  const provider = typeof body.provider === 'string' && body.provider.trim() !== '' ? body.provider.trim() : undefined
  const model = typeof body.model === 'string' && body.model.trim() !== '' ? body.model.trim() : undefined
  const noCache = body.noCache === true
  const result = await translateForResponse(richTranslate, text, { target, provider, model, noCache }, res)
  sendJson(res, 200, result)
}

async function handleTranslateConfig(
  req: IncomingMessage,
  res: ServerResponse,
  getConfig: () => Promise<TranslateConfigSummary>,
  updateConfig: (patch: { provider?: string, targetLang?: string, presetId?: string, model?: string }) => Promise<TranslateConfigSummary>,
): Promise<void> {
  if (req.method === 'GET') {
    sendJson(res, 200, await getConfig())
    return
  }
  if (req.method === 'PUT') {
    if (!trustedJsonRequest(req, res)) return
    const body = await readObject(req, res)
    if (body === undefined) return
    const patch = {
      ...(typeof body.provider === 'string' ? { provider: body.provider.trim() } : {}),
      ...(typeof body.targetLang === 'string' ? { targetLang: body.targetLang.trim() } : {}),
      ...(typeof body.presetId === 'string' ? { presetId: body.presetId.trim() } : {}),
      ...(typeof body.model === 'string' ? { model: body.model.trim() } : {}),
    }
    sendJson(res, 200, await updateConfig(patch))
    return
  }
  res.statusCode = 405
  res.setHeader('allow', 'GET, PUT')
  res.end()
}

function contextFrom(raw: string): { sessionId: string, text: string } | undefined {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    const sessionId = typeof record.sessionId === 'string' ? record.sessionId.trim() : ''
    const text = typeof record.text === 'string' ? record.text.trim() : ''
    if (sessionId === '' || text === '') return undefined
    return { sessionId, text }
  } catch {
    return undefined
  }
}

async function handleContext(
  agents: AgentRegistryLike,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'POST') {
    res.statusCode = 405
    res.setHeader('allow', 'POST')
    res.end()
    return
  }
  const raw = await readTextBody(req)
  if (raw === undefined) {
    sendJson(res, 400, { error: 'invalid body' })
    req.destroy()
    return
  }
  const body = contextFrom(raw)
  if (body === undefined) {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  const agent = agents.get(body.sessionId)
  if (agent === undefined) {
    sendJson(res, 404, { error: 'session not found' })
    return
  }
  agent.inject({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: body.text }],
    source: { kind: 'user' },
  })
  sendJson(res, 200, { ok: true })
}

function objectBody(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    return parsed as Record<string, unknown>
  } catch {
    return undefined
  }
}

async function readObject(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
  const raw = await readTextBody(req)
  if (raw === undefined) {
    sendJson(res, 400, { error: 'invalid body' })
    req.destroy()
    return undefined
  }
  const body = objectBody(raw)
  if (body === undefined) sendJson(res, 400, { error: 'invalid body' })
  return body
}

function requirePost(req: IncomingMessage, res: ServerResponse): boolean {
  if (req.method === 'POST') return true
  res.statusCode = 405
  res.setHeader('allow', 'POST')
  res.end()
  return false
}

function trustedJsonRequest(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin
  if ((origin !== undefined && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`)
    || !req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    sendJson(res, 403, { error: 'invalid origin' })
    return false
  }
  return true
}

async function handleCliStatus(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  state: CliInstallState,
): Promise<void> {
  if (req.method !== 'GET') {
    res.statusCode = 405
    res.setHeader('allow', 'GET')
    res.end()
    return
  }
  sendJson(res, 200, cliPayload(await cliStatus(settings), state))
}

async function handleCliInstall(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  persistBin: (bin: string) => Promise<void>,
  state: CliInstallState,
): Promise<void> {
  if (!requirePost(req, res) || !trustedJsonRequest(req, res)) return
  if (!state.running) {
    state.running = true
    state.error = null
    void installManagedCli(settings, persistBin).catch((error: unknown) => {
      state.error = error instanceof Error && error.message !== '' ? error.message : String(error)
    }).finally(() => {
      state.running = false
    })
  }
  sendJson(res, 202, cliPayload(await cliStatus(settings), state))
}

async function handleVaultCreate(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
  vaultHost: VaultHost,
): Promise<void> {
  if (!requirePost(req, res) || !trustedJsonRequest(req, res)) return
  const body = await readObject(req, res)
  if (body === undefined) return
  const input = typeof body.path === 'string' ? body.path.trim() : ''
  if (input === '' || !path.isAbsolute(input)) {
    sendJson(res, 400, { error: 'invalid path' })
    return
  }
  const created = await runCliJson(
    await resolveCliBin(settings.agenteroBin),
    ['--json', 'vault', 'create', input],
    VAULT_CREATE_TIMEOUT_MS,
    children,
    'agentero vault create',
  )
  if (!created.ok) {
    sendJson(res, 502, { error: created.failure.message })
    return
  }
  const record = created.data
  const createdPath = record !== null && typeof record === 'object' ? (record as { path?: unknown }).path : undefined
  try {
    sendJson(res, 200, await vaultHost.save(typeof createdPath === 'string' && createdPath !== '' ? createdPath : input))
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid vault') sendJson(res, 400, { error: 'invalid vault' })
    else throw error
  }
}

async function sendCatalog(
  res: ServerResponse,
  result: { status: 200, raw: string } | { status: 502, error: string },
): Promise<void> {
  if (result.status !== 200) {
    sendJson(res, result.status, { error: result.error })
    return
  }
  sendRawJson(res, result.raw)
}

async function handleImport(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
): Promise<void> {
  if (!requirePost(req, res) || !requireVault(settings, res)) return
  const body = await readObject(req, res)
  if (body === undefined) return
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (text === '') {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  await sendCatalog(res, await importId(settings, text, children))
}

async function handleImportBib(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
): Promise<void> {
  if (!requirePost(req, res) || !requireVault(settings, res)) return
  const body = await readObject(req, res)
  if (body === undefined) return
  const text = typeof body.text === 'string' ? body.text : ''
  if (text.trim() === '') {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  await sendCatalog(res, await importBib(settings, text, children))
}

function parseExportScope(raw: unknown): ExportScope | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  if (rec.kind === 'all') return { kind: 'all' }
  if (rec.kind === 'folder' && typeof rec.path === 'string' && rec.path.trim() !== '') {
    return { kind: 'folder', path: rec.path.trim(), ...(typeof rec.recursive === 'boolean' ? { recursive: rec.recursive } : {}) }
  }
  if (rec.kind === 'paths' && Array.isArray(rec.paths)) {
    return { kind: 'paths', paths: rec.paths.filter((p): p is string => typeof p === 'string' && p.trim() !== '') }
  }
  return undefined
}

async function handleExport(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
): Promise<void> {
  if (!requirePost(req, res) || !requireVault(settings, res)) return
  const body = await readObject(req, res)
  if (body === undefined) return
  const scope = parseExportScope(body.scope)
  const papers = Array.isArray(body.papers)
    ? body.papers.filter((p): p is string => typeof p === 'string' && p.trim() !== '')
    : undefined
  const refs = Array.isArray(body.refs)
    ? body.refs.filter((p): p is string => typeof p === 'string' && p.trim() !== '')
    : undefined
  const tags = Array.isArray(body.tags)
    ? body.tags.filter((t): t is string => typeof t === 'string' && t.trim() !== '')
    : undefined
  const input: ExportRequestInput = {
    ...(typeof body.format === 'string' ? { format: body.format } : {}),
    ...(typeof body.style === 'string' ? { style: body.style } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(papers !== undefined ? { papers } : {}),
    ...(refs !== undefined ? { refs } : {}),
    ...(typeof body.folder === 'string' ? { folder: body.folder } : {}),
    ...(typeof body.flat === 'boolean' ? { flat: body.flat } : {}),
    ...(tags !== undefined ? { tags } : {}),
  }
  const exported = await exportPapers(settings, input, children)
  if (exported.status !== 200) {
    sendJson(res, exported.status, { error: exported.error })
    return
  }
  sendJson(res, 200, exported.payload)
}

async function handleExportBib(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
): Promise<void> {
  if (req.method !== 'GET') {
    res.statusCode = 405
    res.setHeader('allow', 'GET')
    res.end()
    return
  }
  if (!requireVault(settings, res)) return
  await sendCatalog(res, await exportBib(settings, children))
}

async function handleTags(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
): Promise<void> {
  if (!requirePost(req, res) || !requireVault(settings, res)) return
  const body = await readObject(req, res)
  if (body === undefined) return
  const ref = typeof body.ref === 'string' ? body.ref.trim() : ''
  const tag = typeof body.tag === 'string' ? body.tag.trim() : ''
  const op = body.op
  if (ref === '' || tag === '' || (op !== 'add' && op !== 'rm')) {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  await sendCatalog(res, await changeTag(settings, ref, op, tag, children))
}

async function handleDelete(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
): Promise<void> {
  if (!requirePost(req, res) || !requireVault(settings, res)) return
  const body = await readObject(req, res)
  if (body === undefined) return
  const ref = typeof body.ref === 'string' ? body.ref.trim() : ''
  if (ref === '') {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  await sendCatalog(res, await deletePaper(settings, ref, children))
}

async function handleReadFlag(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
): Promise<void> {
  if (!requirePost(req, res) || !requireVault(settings, res)) return
  const body = await readObject(req, res)
  if (body === undefined) return
  const ref = typeof body.ref === 'string' ? body.ref.trim() : ''
  const revision = typeof body.revision === 'string' ? body.revision.trim() : ''
  if (ref === '' || typeof body.read !== 'boolean' || revision === '') {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  await sendCatalog(res, await setRead(settings, ref, body.read, revision, children))
}

async function handleDownload(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
): Promise<void> {
  if (!requirePost(req, res) || !requireVault(settings, res)) return
  const body = await readObject(req, res)
  if (body === undefined) return
  const ref = typeof body.ref === 'string' ? body.ref.trim() : ''
  if (ref === '') {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  await sendCatalog(res, await downloadPaper(settings, ref, children))
}

async function handleDiscover(
  settings: HostSettings,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
): Promise<void> {
  if (!requirePost(req, res) || !requireVault(settings, res)) return
  const body = await readObject(req, res)
  if (body === undefined) return
  const keyword = typeof body.keyword === 'string' ? body.keyword.trim() : ''
  if (keyword === '') {
    sendJson(res, 400, { error: 'invalid body' })
    return
  }
  await sendCatalog(res, await discoverArxiv(settings, keyword, children))
}

async function handleApi(
  settings: HostSettings,
  agents: AgentRegistryLike,
  req: IncomingMessage,
  res: ServerResponse,
  children: Set<ChildProcess>,
  vaultHost: VaultHost,
  richTranslate: RichTranslateText,
  getTranslateConfig: () => Promise<TranslateConfigSummary>,
  updateTranslateConfig: (patch: { provider?: string, targetLang?: string, presetId?: string, model?: string }) => Promise<TranslateConfigSummary>,
  persistBin: (bin: string) => Promise<void>,
  cliState: CliInstallState,
  bindHost: string | undefined,
): Promise<void> {
  if (!isAllowedApiHost(req.headers.host, bindHost)) {
    sendJson(res, 403, { error: 'Agentero API is not available for this host. Open dsh on loopback or on the address it is bound to.' })
    return
  }
  const pathname = pathnameOf(req)
  if (pathname === VAULT_PATH && req.method === 'GET') {
    sendJson(res, 200, vaultInfo(settings, vaultHost.canPick()))
    return
  }
  const scope = req.headers['x-agentero-vault']
    ?? (pathname === MARK_ASSET_PATH ? new URL(req.url ?? '/', 'http://localhost').searchParams.get('scope') : undefined)
  if (pathname !== PDFIUM_WASM_PATH && scope !== vaultScope(settings.vault)) {
    sendJson(res, 409, { error: 'vault changed' })
    return
  }
  if (pathname === CLI_STATUS_PATH) {
    await handleCliStatus(settings, req, res, cliState)
    return
  }
  if (pathname === CLI_INSTALL_PATH) {
    await handleCliInstall(settings, req, res, persistBin, cliState)
    return
  }
  if (pathname === VAULT_CREATE_PATH) {
    await handleVaultCreate(settings, req, res, children, vaultHost)
    return
  }
  if (pathname === VAULT_PATH || pathname === VAULT_PICK_PATH) {
    const expectedMethod = pathname === VAULT_PATH ? 'PUT' : 'POST'
    if (req.method !== expectedMethod) {
      res.statusCode = 405
      res.setHeader('allow', expectedMethod)
      res.end()
      return
    }
    if (!trustedJsonRequest(req, res)) return
    if (pathname === VAULT_PICK_PATH) {
      if (!vaultHost.canPick()) { sendJson(res, 409, { error: 'directory picker unavailable' }); return }
      const controller = new AbortController()
      const abort = (): void => { controller.abort() }
      res.once('close', abort)
      try { sendJson(res, 200, { path: await vaultHost.pick(controller.signal) }) }
      finally { res.off('close', abort) }
      return
    }
    const body = await readObject(req, res)
    if (body === undefined) return
    if (typeof body.path !== 'string') { sendJson(res, 400, { error: 'invalid vault' }); return }
    try { sendJson(res, 200, await vaultHost.save(body.path)) }
    catch (error) {
      if (error instanceof Error && error.message === 'invalid vault') sendJson(res, 400, { error: 'invalid vault' })
      else throw error
    }
    return
  }
  if (pathname === PAPERS_PATH) {
    await handlePapers(settings, req, res, children)
    return
  }
  if (pathname === NOTES_PATH) {
    await handleNotesList(settings, req, res)
    return
  }
  if (pathname === NOTES_FILE_PATH) {
    await handleNotesFile(settings, req, res)
    return
  }
  if (pathname === PDFIUM_WASM_PATH) {
    handlePdfiumWasm(req, res)
    return
  }
  if (pathname === PDF_PATH) {
    await handlePdf(settings, req, res)
    return
  }
  if (pathname === PDF_VARIANTS_PATH) {
    await handlePdfVariants(settings, req, res)
    return
  }
  if (pathname === PDF_BOOKMARKS_PATH) {
    await handlePdfBookmarks(settings, req, res)
    return
  }
  if (pathname === MARKS_PATH) {
    await handleMarks(settings, req, res, children, richTranslate)
    return
  }
  if (pathname === MARK_ASSET_PATH) {
    await handleMarkAsset(settings, req, res)
    return
  }
  if (pathname === TRANSLATE_CONFIG_PATH) {
    await handleTranslateConfig(req, res, getTranslateConfig, updateTranslateConfig)
    return
  }
  if (pathname === TRANSLATE_PATH) {
    await handleTranslate(settings, req, res, richTranslate)
    return
  }
  if (pathname === CONTEXT_PATH) {
    await handleContext(agents, req, res)
    return
  }
  if (pathname === IMPORT_BIB_PATH) {
    await handleImportBib(settings, req, res, children)
    return
  }
  if (pathname === IMPORT_PATH) {
    await handleImport(settings, req, res, children)
    return
  }
  if (pathname === EXPORT_PATH) {
    await handleExport(settings, req, res, children)
    return
  }
  if (pathname === EXPORT_BIB_PATH) {
    await handleExportBib(settings, req, res, children)
    return
  }
  if (pathname === TAGS_PATH) {
    await handleTags(settings, req, res, children)
    return
  }
  if (pathname === DELETE_PATH) {
    await handleDelete(settings, req, res, children)
    return
  }
  if (pathname === READ_PATH) {
    await handleReadFlag(settings, req, res, children)
    return
  }
  if (pathname === DOWNLOAD_PATH) {
    await handleDownload(settings, req, res, children)
    return
  }
  if (pathname === DISCOVER_PATH) {
    await handleDiscover(settings, req, res, children)
    return
  }
  res.statusCode = 404
  res.end()
}

export function apply(ctx: Context, config?: Config): void {
  const runtimeOverrides = new Map<string, string>()
  const settings = settingsFrom(config, runtimeOverrides)
  const agents = (ctx as Context & { agents: AgentRegistryLike }).agents
  const picker = (): ReturnType<DirectoryPickerLike['capability']> | undefined => (ctx.get('directoryPicker') as DirectoryPickerLike | undefined)?.capability()
  const vaultHost: VaultHost = {
    canPick: () => picker()?.kind === 'native',
    async pick(signal) {
      const capability = picker()
      if (capability?.kind !== 'native' || capability.pick === undefined) throw new Error('directory picker unavailable')
      return capability.pick(signal)
    },
    async save(input) {
      const canPick = vaultHost.canPick()
      const next = await selectVault(settings, input, async (value) => {
        const writer = ctx.get('settings') as SettingsLike
        await writer.mutate('agentero-host', [
          { op: 'set', path: ['vault'], value: value.vault },
          { op: 'set', path: ['recentVaults'], value: value.recentVaults },
        ])
      })
      return vaultInfo(next, canPick)
    },
  }
  const persistFields = async (entries: readonly [string, string][]): Promise<void> => {
    for (const [k, v] of entries) runtimeOverrides.set(k, v)
    const writer = ctx.get('settings') as SettingsLike | undefined
    if (writer !== undefined) {
      await writer.mutate(
        'agentero-host',
        entries.map(([key, value]) => ({ op: 'set' as const, path: [key], value })),
      ).then(() => {
        // Once volatile references catch up, clear temporary overlay keys.
        for (const [k] of entries) runtimeOverrides.delete(k)
      }).catch(() => {
        // Keep runtimeOverrides active so current session still honors the user's switch.
      })
    }
  }
  const persistBin = async (bin: string): Promise<void> => {
    await persistFields([['agenteroBin', bin]])
  }
  const cliState: CliInstallState = { running: false, error: null }
  ctx.effect(() => {
    console.log('[agentero] plugin loaded')
    const children = new Set<ChildProcess>()
    const lifetime = new AbortController()
    const getLlm = (): TranslationLlm | undefined => ctx.get('llm') as TranslationLlm | undefined
    const getDefault = (): DefaultTranslationModel | undefined => ctx.get('agentDefaultModel') as DefaultTranslationModel | undefined
    const baseRichTranslate = createRichTranslator(settings, getLlm, getDefault)
    const richTranslate: RichTranslateText = (text, options, signal) =>
      baseRichTranslate(text, options, AbortSignal.any([signal, lifetime.signal]))
    const getTranslateConfig = (): Promise<TranslateConfigSummary> =>
      describeTranslateConfig(settings, getLlm, getDefault)
    const updateTranslateConfig = async (patch: {
      provider?: string
      targetLang?: string
      presetId?: string
      model?: string
    }): Promise<TranslateConfigSummary> => {
      const updates: [string, string][] = []
      const preset = findOpenAiCompatibleTranslatePreset(patch.presetId)
        ?? findOpenAiCompatibleTranslatePreset(patch.provider)
      if (preset !== null) {
        const applied = applyOpenAiCompatibleTranslatePreset(preset, settings.translationOpenaiModel)
        updates.push(['translationEngine', 'openaiCompatible'])
        updates.push(['translationBaseUrl', applied.baseUrl])
        if (patch.model !== undefined && patch.model !== '') {
          updates.push(['translationOpenaiModel', patch.model])
        } else if (applied.model !== undefined) {
          updates.push(['translationOpenaiModel', applied.model])
        }
      } else if (patch.provider !== undefined && patch.provider !== '') {
        updates.push(['translationEngine', patch.provider])
        if (patch.model !== undefined && patch.model !== '' && patch.provider === 'openaiCompatible') {
          updates.push(['translationOpenaiModel', patch.model])
        }
      } else if (patch.model !== undefined && patch.model !== '' && settings.translationEngine === 'openaiCompatible') {
        updates.push(['translationOpenaiModel', patch.model])
      }
      if (patch.targetLang !== undefined && patch.targetLang !== '') {
        updates.push(['translationTargetLang', translationTarget(patch.targetLang, settings.translationTargetLang)])
      }
      if (updates.length > 0) {
        await persistFields(updates)
      }
      return describeTranslateConfig(settings, getLlm, getDefault)
    }

    const route: WebRoute = {
      kind: 'prefix',
      path: API_PREFIX,
      handler: (req, res) => handleApi(
        settings,
        agents,
        req,
        res,
        children,
        vaultHost,
        richTranslate,
        getTranslateConfig,
        updateTranslateConfig,
        persistBin,
        cliState,
        ctx.webServer.host,
      ).catch((error: unknown) => {
        if (res.headersSent) return
        const message = error instanceof Error ? error.message : String(error)
        sendJson(res, 502, { error: message })
      }),
    }
    const disposeTools = registerTools(ctx, settings, children)
    const dispose = ctx.webServer.register(route)
    return () => {
      lifetime.abort()
      disposeTools()
      dispose()
      for (const child of children) {
        try {
          child.kill()
        } catch {
          // The child already exited.
        }
      }
      children.clear()
      console.log('[agentero] plugin unloaded')
    }
  })
}
