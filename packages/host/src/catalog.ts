import type { ChildProcess } from 'node:child_process'
import { resolveCliBin } from './cli-install.js'
import { runCliJson, type CliCall, type CliJson } from './cli-run.js'
import {
  generateLocalExport,
  normalizeExportFormatAndStyle,
  suggestedExportFilename,
  type ExportIssueItem,
  type ExportPayload,
  type ExportPreflightReport,
  type ExportRequestInput,
  type ExportScope,
} from './paper-export.js'
import { listEnrichedPapers } from './paper-list.js'

/** Network-backed CLI calls: import, download, BibTeX, arXiv discovery. */
const NETWORK_MS = 120_000

/** Local catalog edits. */
const LOCAL_MS = 20_000

export interface CatalogSettings {
  vault: string
  agenteroBin: string
}

export type CatalogResult =
  | { status: 200, raw: string }
  | { status: 502, error: string }

function sent(result: CliJson): CatalogResult {
  return result.ok ? { status: 200, raw: result.raw } : { status: 502, error: result.failure.message }
}

/** Run one `--json` command against the configured vault and keep its document as the response body. */
async function catalogJson(
  settings: CatalogSettings,
  args: readonly string[],
  timeoutMs: number,
  label: string,
  children: Set<ChildProcess>,
  stdin?: string,
): Promise<CatalogResult> {
  const bin = await resolveCliBin(settings.agenteroBin)
  return sent(await runCliJson(bin, [
    '--vault', settings.vault,
    '--json',
    ...args,
  ], timeoutMs, children, label, stdin))
}

/** `paper import id`. `text` is an arXiv id, DOI, or URL. */
export function importId(
  settings: CatalogSettings,
  text: string,
  children: Set<ChildProcess>,
): Promise<CatalogResult> {
  return catalogJson(settings, ['paper', 'import', 'id', '--', text], NETWORK_MS, 'agentero paper import id', children)
}

/** `paper import bib -`, with the bibliography document on stdin. */
export function importBib(
  settings: CatalogSettings,
  text: string,
  children: Set<ChildProcess>,
): Promise<CatalogResult> {
  return catalogJson(settings, ['paper', 'import', 'bib', '-'], NETWORK_MS, 'agentero paper import bib', children, text)
}

/** `paper export`. The document's `content` member is the BibTeX. */
export async function exportBib(
  settings: CatalogSettings,
  children: Set<ChildProcess>,
): Promise<CatalogResult> {
  const direct = await catalogJson(
    settings,
    ['paper', 'export', '--format', 'bibtex', '--output', '-'],
    NETWORK_MS,
    'agentero paper export',
    children,
  )
  if (direct.status === 200) return direct
  const fallback = await exportPapers(settings, { format: 'bibtex' }, children)
  if (fallback.status !== 200) return { status: 502, error: fallback.error }
  return { status: 200, raw: JSON.stringify(fallback.payload) }
}

function cliArgsForScopedExport(request: ExportRequestInput): string[] | null {
  const { format, style } = normalizeExportFormatAndStyle(request.format, request.style)
  // CLI 0.20.3 natively supports bibtex, biblatex, ris, and text (apa / gbt7714 / mla).
  if (format === 'csl-json') return null
  if (format === 'text' && style !== undefined && !['apa', 'gbt7714', 'mla'].includes(style)) return null
  const args: string[] = ['paper', 'export', '--format', format, '--output', '-']
  if (format === 'text' && style !== undefined) {
    args.push('--style', style)
  }
  const explicitPaths = request.scope?.kind === 'paths'
    ? request.scope.paths
    : (request.refs ?? request.papers)
  const folder = request.scope?.kind === 'folder'
    ? request.scope.path
    : request.folder
  const flat = request.scope?.kind === 'folder'
    ? request.scope.recursive === false
    : request.flat === true
  if (Array.isArray(explicitPaths)) {
    for (const ref of explicitPaths) {
      if (typeof ref === 'string' && ref.trim() !== '') {
        args.push('--paper', ref.trim())
      }
    }
  }
  if (typeof folder === 'string' && folder.trim() !== '') {
    args.push('--folder', folder.trim())
    if (flat) args.push('--flat')
  }
  if (Array.isArray(request.tags)) {
    for (const tag of request.tags) {
      if (typeof tag === 'string' && tag.trim() !== '') {
        args.push('--tag', tag.trim())
      }
    }
  }
  return args
}

function effectiveScopeOf(request: ExportRequestInput): ExportScope {
  const explicitPaths = request.scope?.kind === 'paths'
    ? request.scope.paths
    : (request.refs ?? request.papers)
  if (Array.isArray(explicitPaths) && explicitPaths.length > 0) {
    return { kind: 'paths', paths: explicitPaths }
  }
  const folder = request.scope?.kind === 'folder'
    ? request.scope.path
    : request.folder
  if (typeof folder === 'string' && folder.trim() !== '') {
    const recursive = request.scope?.kind === 'folder'
      ? (request.scope.recursive ?? true)
      : !(request.flat ?? false)
    return { kind: 'folder', path: folder.trim(), recursive }
  }
  return { kind: 'all' }
}

function parseCliExportReport(raw: unknown, count: number): ExportPreflightReport {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { exportable: count, skipped: [], warnings: [] }
  }
  const rec = raw as Record<string, unknown>
  const skipped = Array.isArray(rec.skipped)
    ? rec.skipped.flatMap((item) => {
      if (item === null || typeof item !== 'object') return []
      const r = item as Record<string, unknown>
      return typeof r.path === 'string' ? [{ path: r.path, title: typeof r.title === 'string' ? r.title : '' }] : []
    })
    : []
  const warnings = Array.isArray(rec.warnings)
    ? rec.warnings.flatMap((item): ExportIssueItem[] => {
      if (item === null || typeof item !== 'object') return []
      const r = item as Record<string, unknown>
      if (typeof r.path !== 'string' || typeof r.code !== 'string' || typeof r.message !== 'string') return []
      return [{
        path: r.path,
        title: typeof r.title === 'string' ? r.title : '',
        code: r.code,
        message: r.message,
        fields: Array.isArray(r.fields) ? r.fields.filter((f): f is string => typeof f === 'string') : [],
        ...(typeof r.renamedKey === 'string' ? { renamedKey: r.renamedKey }
          : typeof r.renamed_key === 'string' ? { renamedKey: r.renamed_key } : {}),
        ...(typeof r.otherPath === 'string' ? { otherPath: r.otherPath }
          : typeof r.other_path === 'string' ? { otherPath: r.other_path } : {}),
      }]
    })
    : []
  const exportable = typeof rec.exportable === 'number' ? rec.exportable : count
  return { exportable, skipped, warnings }
}

/**
 * Scoped bibliography / formatted-citation export (`POST /agentero/api/export`).
 * Uses `agentero paper export` on CLI 0.20.3+ when supported, and falls back
 * seamlessly to the built-in offline Motif-compatible exporter for older CLIs
 * (`0.18–0.20.2`), offline RIS/BibLaTeX, or extended formats (`csl-json`, `ieee`, `chicago`).
 */
export async function exportPapers(
  settings: CatalogSettings,
  request: ExportRequestInput,
  children: Set<ChildProcess>,
): Promise<{ status: 200, payload: ExportPayload } | { status: 400 | 502, error: string }> {
  let normalized: ReturnType<typeof normalizeExportFormatAndStyle>
  try {
    normalized = normalizeExportFormatAndStyle(request.format, request.style)
  } catch (error) {
    return { status: 400, error: error instanceof Error ? error.message : 'invalid export format' }
  }

  const cliArgs = cliArgsForScopedExport(request)
  if (cliArgs !== null) {
    const bin = await resolveCliBin(settings.agenteroBin)
    const cliRes = await runCliJson(
      bin,
      ['--vault', settings.vault, '--json', ...cliArgs],
      LOCAL_MS,
      children,
      'agentero paper export',
    )
    if (cliRes.ok && cliRes.data !== null && typeof cliRes.data === 'object' && !Array.isArray(cliRes.data)) {
      const data = cliRes.data as Record<string, unknown>
      if (typeof data.content === 'string') {
        const count = typeof data.count === 'number' ? data.count : 0
        const scope = effectiveScopeOf(request)
        const { filename, ext } = suggestedExportFilename(scope, normalized.format, normalized.style)
        return {
          status: 200,
          payload: {
            format: normalized.format,
            ...(normalized.style !== undefined ? { style: normalized.style } : {}),
            content: data.content,
            filename,
            ext,
            count,
            report: parseCliExportReport(data.report, count),
          },
        }
      }
    }
    // If CLI reported empty library/selection on a valid 0.20.3 call, still return a clean empty export
    // or fall through to local export which produces 0 items cleanly instead of failing 502!
  }

  const listed = await listEnrichedPapers(settings, children)
  if (!listed.ok) {
    return { status: 502, error: listed.failure.message }
  }
  const payload = generateLocalExport(listed.exportRecords, request)
  return { status: 200, payload }
}

/** Append or remove tags. The ref is a vault-relative paper path or id. */
export function changeTag(
  settings: CatalogSettings,
  ref: string,
  op: 'add' | 'rm',
  tag: string,
  children: Set<ChildProcess>,
): Promise<CatalogResult> {
  return catalogJson(
    settings,
    ['paper', 'tag', op === 'add' ? 'add' : 'remove', ref, '--', tag],
    LOCAL_MS,
    'agentero paper tag',
    children,
  )
}

/** Move a paper folder to the vault trash through `file remove`. The receipt carries a recovery id. */
export function deletePaper(
  settings: CatalogSettings,
  ref: string,
  children: Set<ChildProcess>,
): Promise<CatalogResult> {
  return catalogJson(settings, ['file', 'remove', '--', ref], LOCAL_MS, 'agentero file remove', children)
}

function revisionOf(data: unknown): string | undefined {
  const revision = data !== null && typeof data === 'object' ? (data as { revision?: unknown }).revision : undefined
  return typeof revision === 'string' && revision !== '' ? revision : undefined
}

export async function updateReadState(call: CliCall, ref: string, read: boolean, revision: string): Promise<CliJson> {
  const update = (token: string): Promise<CliJson> => call([
    'paper', 'update', ref,
    '--state', read ? 'read' : 'unread',
    '--if-revision', token,
  ], 'agentero paper update')
  const first = await update(revision)
  if (first.ok || first.failure.code !== 'revision_conflict') return first
  const current = await call(['paper', 'get', ref], 'agentero paper get')
  const token = current.ok ? revisionOf(current.data) : undefined
  return token === undefined ? first : update(token)
}

export async function setRead(
  settings: CatalogSettings,
  ref: string,
  read: boolean,
  revision: string,
  children: Set<ChildProcess>,
): Promise<CatalogResult> {
  const bin = await resolveCliBin(settings.agenteroBin)
  const call: CliCall = (args, label) => runCliJson(
    bin,
    ['--vault', settings.vault, '--json', ...args],
    LOCAL_MS,
    children,
    label,
  )
  return sent(await updateReadState(call, ref, read, revision))
}

/** Download the missing assets of a paper already in the catalog. */
export function downloadPaper(
  settings: CatalogSettings,
  ref: string,
  children: Set<ChildProcess>,
): Promise<CatalogResult> {
  return catalogJson(settings, ['paper', 'download', ref], NETWORK_MS, 'agentero paper download', children)
}

/** Rank a short arXiv list for one keyword. Already-imported ids are dropped by the CLI. */
export function discoverArxiv(
  settings: CatalogSettings,
  keyword: string,
  children: Set<ChildProcess>,
): Promise<CatalogResult> {
  return catalogJson(
    settings,
    ['paper', 'discover', '--keyword', keyword, '--limit', '8'],
    NETWORK_MS,
    'agentero paper discover',
    children,
  )
}
