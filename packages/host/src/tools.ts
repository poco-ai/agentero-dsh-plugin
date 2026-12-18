import type { ChildProcess } from 'node:child_process'
import * as path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { discoverArxiv, exportPapers, importId, type CatalogSettings } from './catalog.js'
import { resolveCliBin } from './cli-install.js'
import { runCliJson } from './cli-run.js'
import { readMarks } from './marks-store.js'
import { listPaperNotes, listVaultNotes, noteRevision, readVaultFile, saveAtRevision } from './notes-files.js'
import { listEnrichedPapers } from './paper-list.js'
import { registerDataAndSystemTools } from './tools-data.js'
import { registerFileAndAnnotationTools } from './tools-files.js'
import { registerPaperTools } from './tools-papers.js'
import {
  boolArg,
  clampInt,
  enumArg,
  numberArg,
  objectSchema,
  rawStringArg,
  record,
  stringArg,
  stringsArg,
  textResult,
  TOOL_CLI_MS,
  type RegisterToolsOptions,
  type ToolDefinition,
  type ToolExecutionContext,
  type ToolRegistry,
  type ToolsRuntime,
  type ToolTranslateFn,
  type ToolTranslateOptions,
  type ToolTranslateResult,
} from './tools-shared.js'

export type {
  RegisterToolsOptions,
  ToolExecutionContext,
  ToolTranslateFn,
  ToolTranslateOptions,
  ToolTranslateResult,
}

/** Default catalog rows a list tool result carries. */
const PAPER_CAP = 40

/** Maximum catalog rows a list tool result may carry. */
const PAPER_MAX_CAP = 200

/** How many note files a fallback FS search may open. */
const SEARCH_CAP = 60

/** How many search hits to return by default. */
const HIT_CAP = 20

/** Note text returned to the model, in characters. */
const TEXT_CAP = 12_000

const CLI_ANNOTATION_KINDS = ['highlight', 'ask', 'translate', 'visual', 'agent-trace'] as const

function normalizeAnnotationKind(kind: string): string {
  const lower = kind.trim().toLowerCase()
  return lower === 'region' ? 'visual' : lower
}

function normalizeAnnotationItem(item: unknown): Record<string, unknown> {
  const rec = record(item)
  if (rec === undefined) return { kind: 'highlight' }
  const rawKind = typeof rec.kind === 'string' ? rec.kind : ''
  const kind = rawKind === '' ? '' : normalizeAnnotationKind(rawKind)
  return kind === '' || kind === rec.kind ? rec : { ...rec, kind }
}

/**
 * Register model tools that read, search, organize, export, annotate, and analyze the same vault as the panels.
 * @returns Disposer that unregisters every tool.
 */
export function registerTools(
  ctx: Context,
  settings: CatalogSettings,
  children: Set<ChildProcess>,
  resolveVault?: (exec?: ToolExecutionContext) => Promise<string>,
  options?: RegisterToolsOptions,
): () => void {
  const tools = (ctx as Context & { tools: ToolRegistry }).tools
  const dispose: (() => void)[] = []

  const optionalSettings = async (exec?: ToolExecutionContext): Promise<CatalogSettings> => {
    const resolvedVault = resolveVault !== undefined
      ? (await resolveVault(exec))
      : settings.vault
    return { vault: resolvedVault, agenteroBin: settings.agenteroBin }
  }

  const effectiveSettings = async (exec?: ToolExecutionContext): Promise<CatalogSettings> => {
    const active = await optionalSettings(exec)
    if (active.vault === '') throw new Error('vault is not configured')
    return active
  }

  const register = (definition: ToolDefinition): void => {
    dispose.push(tools.register(definition))
  }

  const rt: ToolsRuntime = {
    tools,
    settings,
    children,
    ...(options?.translate !== undefined ? { translate: options.translate } : {}),
    effectiveSettings,
    optionalSettings,
    register,
  }

  register({
    name: 'agentero_list_papers',
    description: 'List papers in the Agentero vault, newest first (default 40, max 200 rows). Each row has id, vault-relative path (papers/<id>), folder, title, authors, year, venue, venueMetrics, doi, arxivId, citationCount, hasPdf, noteCount, tags, state (read or unread), customProperties, and revision. Filter by query, folder, tag, or state.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: 'Optional substring matched against title, authors, id, path, and tags.' },
        folder: { type: 'string', description: 'Optional vault-relative folder prefix under papers/, e.g. papers/nlp.' },
        tag: { type: 'string', description: 'Optional tag name filter.' },
        state: { type: 'string', enum: ['read', 'unread'], description: 'Optional reading state filter.' },
        limit: { type: 'number', description: 'Maximum rows to return (1..200, default 40).' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await effectiveSettings(exec)
      const folder = stringArg(args, 'folder').replace(/\/+$/, '').toLowerCase()
      const tag = stringArg(args, 'tag')
      const state = enumArg(args, 'state', ['read', 'unread'] as const)
      const limit = clampInt(numberArg(args, 'limit'), 1, PAPER_MAX_CAP, PAPER_CAP)
      const needsLocalFilter = folder !== '' || tag !== '' || state !== undefined
      const listed = await listEnrichedPapers(active, children, {
        query: stringArg(args, 'query'),
        ...(tag !== '' ? { tag } : {}),
        ...(state !== undefined ? { state } : {}),
        limit: needsLocalFilter ? undefined : limit,
        signal: exec?.signal,
      })
      if (!listed.ok) throw new Error(listed.failure.message)
      const tagLower = tag.toLowerCase()
      const filtered = listed.rows.filter((row) => {
        if (folder !== '') {
          const p = row.path.toLowerCase()
          if (p !== folder && !p.startsWith(`${folder}/`)) return false
        }
        if (tagLower !== '' && !row.tags.some((t) => t.name.toLowerCase() === tagLower)) {
          return false
        }
        if (state !== undefined && row.state !== state) {
          return false
        }
        return true
      })
      return {
        papers: filtered.slice(0, limit),
        folders: listed.folders,
        truncated: listed.truncated || filtered.length > limit,
      }
    },
  })

  register({
    name: 'agentero_import_paper',
    description: 'Import one paper into the Agentero vault by arXiv id, DOI, or URL. Dedupes against papers already in the vault.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'arXiv id, DOI, or paper URL.' },
        into: { type: 'string', description: 'Optional target folder under papers/, e.g. papers/nlp.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await effectiveSettings(exec)
      const text = stringArg(args, 'text')
      if (text === '') throw new Error('text is required')
      const into = stringArg(args, 'into') || undefined
      const result = await importId(active, text, children, {
        ...(into !== undefined ? { into } : {}),
        signal: exec?.signal,
      })
      if (result.status !== 200) throw new Error(result.error)
      return JSON.parse(result.raw) as unknown
    },
  })

  register({
    name: 'agentero_export_citations',
    description: 'Export bibliography entries or formatted citations from the Agentero vault. Supports BibTeX, BibLaTeX, RIS, CSL-JSON, and plain-text citation styles (apa, gbt7714, mla, ieee, chicago), scoped to specific paper paths/ids, a folder, tags, or the whole library.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        format: {
          type: 'string',
          description: 'bibtex (default), biblatex, ris, csl-json, text, apa, gbt7714, mla, ieee, or chicago.',
        },
        style: {
          type: 'string',
          description: 'Citation style when format is text: apa, gbt7714, mla, ieee, or chicago.',
        },
        papers: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional paper ids or vault-relative paper folder paths.',
        },
        folder: {
          type: 'string',
          description: 'Optional vault-relative folder under papers/, e.g. papers/nlp.',
        },
        flat: {
          type: 'boolean',
          description: 'When true with folder, exclude subfolders.',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional tag names that exported papers must all carry.',
        },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await effectiveSettings(exec)
      const format = stringArg(args, 'format') || 'bibtex'
      const style = stringArg(args, 'style') || undefined
      const papers = stringsArg(args, 'papers')
      const folder = stringArg(args, 'folder') || undefined
      if (Object.hasOwn(Object(args), 'folder') && !folder) throw new Error('Empty export folder')
      const flat = boolArg(args, 'flat', false)
      const tags = stringsArg(args, 'tags')
      const res = await exportPapers(active, {
        format,
        ...(style !== undefined ? { style } : {}),
        ...(Object.hasOwn(Object(args), 'papers') ? { papers } : {}),
        ...(folder !== undefined ? { folder, flat } : {}),
        ...(Object.hasOwn(Object(args), 'tags') ? { tags } : {}),
      }, children, exec?.signal)
      if (res.status !== 200) throw new Error(res.error)
      return res.payload
    },
  })

  register({
    name: 'agentero_list_paper_notes',
    description: 'List Markdown note files inside one paper folder (such as papers/<id>/NOTES.md and any additional .md notes in that paper folder).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paperPath'],
      properties: {
        paperPath: { type: 'string', description: 'Vault-relative paper folder path, e.g. papers/1706.03762.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await effectiveSettings(exec)
      const paperPath = stringArg(args, 'paperPath')
      if (paperPath === '') throw new Error('paperPath is required')
      const listed = await listPaperNotes(active.vault, paperPath)
      if (listed.status !== 200) throw new Error(listed.error)
      return { paperPath: listed.paperPath, notes: listed.notes }
    },
  })

  register({
    name: 'agentero_read_note',
    description: 'Read one Markdown file inside the vault. Use notes/<file>.md for the notes library, or papers/<id>/<note>.md (e.g. NOTES.md) for notes beside a paper. Paths are vault-relative.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'Vault-relative path using / separators.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await effectiveSettings(exec)
      const notePath = stringArg(args, 'path')
      if (notePath === '') throw new Error('path is required')
      const file = await readVaultFile(active.vault, notePath)
      if (file.status !== 200) throw new Error(file.error)
      const truncated = file.text.length > TEXT_CAP
      return {
        path: file.path,
        revision: noteRevision(active.vault, file.text),
        text: truncated ? file.text.slice(0, TEXT_CAP) : file.text,
        truncated,
      }
    },
  })

  register({
    name: 'agentero_write_note',
    description: 'Create or update a Markdown note file under notes/<file>.md or inside an existing paper folder papers/<id>/<note>.md. Returns `{ path, revision }` so sequential writes do not need an extra read.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'text'],
      properties: {
        path: { type: 'string', description: 'Vault-relative .md path under notes/ or papers/<existingPaper>/.' },
        revision: { type: 'string', description: 'For updates supply the revision returned by agentero_read_note or agentero_write_note. Omit for new notes.' },
        text: { type: 'string', description: 'Full UTF-8 Markdown content to write.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await effectiveSettings(exec)
      const notePath = stringArg(args, 'path')
      const text = rawStringArg(args, 'text')
      if (notePath === '' || text === undefined) throw new Error('path and text are required')
      const written = await saveAtRevision(active.vault, notePath, text, stringArg(args, 'revision') || 'missing')
      if (written.status !== 200) throw new Error(written.error)
      return { path: written.path, revision: noteRevision(active.vault, text) }
    },
  })

  register({
    name: 'agentero_search_notes',
    description: 'Search Markdown notes in the vault (and optionally paper folder notes) via `agentero search --kind note`, with automatic fallback to local filesystem scan if CLI search fails.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Text or keywords matched against note title, path, and body.' },
        includePaperNotes: { type: 'boolean', description: 'Also search .md notes inside paper folders (default true).' },
        limit: { type: 'number', description: 'Maximum hits to return (1..50, default 20).' },
        cursor: { type: 'string', description: 'Optional pagination cursor from a previous CLI search.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await effectiveSettings(exec)
      const query = stringArg(args, 'query')
      if (query === '') throw new Error('query is required')
      const includePaper = boolArg(args, 'includePaperNotes', true)
      const limit = clampInt(numberArg(args, 'limit'), 1, 50, HIT_CAP)
      const cursor = stringArg(args, 'cursor')

      // Primary path: indexed CLI search (`agentero search --kind note`)
      const cliArgs = ['--vault', active.vault, '--json', '--no-input', 'search', '--kind', 'note', '--limit', String(limit)]
      if (!includePaper) cliArgs.push('--in', 'notes')
      if (cursor !== '') cliArgs.push('--cursor', cursor)
      cliArgs.push('--', query)

      const bin = await resolveCliBin(active.agenteroBin)
      const cliRes = await runCliJson(bin, cliArgs, TOOL_CLI_MS, children, 'agentero search --kind note', undefined, exec?.signal)
      if (cliRes.ok) {
        const dataRec = record(cliRes.data)
        const rawItems = Array.isArray(dataRec?.items) ? dataRec.items : []
        const notes: { path: string, title: string, excerpt: string }[] = []
        for (const raw of rawItems) {
          const item = record(raw)
          if (item === undefined) continue
          const notePath = (typeof item.path === 'string' && item.path.trim() !== '')
            ? item.path.trim()
            : (typeof item.source === 'string' ? item.source.trim() : '')
          if (!includePaper && notePath.startsWith('papers/')) continue
          const title = (typeof item.title === 'string' && item.title.trim() !== '')
            ? item.title.trim()
            : (notePath !== '' ? path.posix.basename(notePath, '.md') : '')
          const excerpt = typeof item.excerpt === 'string'
            ? item.excerpt
            : (typeof item.snippet === 'string' ? item.snippet : '')
          notes.push({ path: notePath, title, excerpt })
        }
        const nextCursor = typeof dataRec?.next_cursor === 'string' ? dataRec.next_cursor : null
        return { notes, items: rawItems, next_cursor: nextCursor }
      }

      if (cliRes.failure.code === 'aborted' || exec?.signal?.aborted) {
        throw new Error(cliRes.failure.message)
      }

      // Fallback: local FS scan when CLI search is unavailable
      const lowerQuery = query.toLowerCase()
      const candidates: { path: string, title: string }[] = [...await listVaultNotes(active.vault)]
      if (includePaper) {
        const listed = await listEnrichedPapers(active, children, { limit: PAPER_CAP, signal: exec?.signal })
        if (listed.ok) {
          for (const row of listed.rows) {
            const pNotes = await listPaperNotes(active.vault, row.path)
            if (pNotes.status === 200) {
              for (const item of pNotes.notes) {
                candidates.push({ path: item.path, title: item.title })
              }
            }
          }
        }
      }
      const hits: { path: string, title: string, excerpt: string }[] = []
      let scanned = 0
      for (const note of candidates) {
        if (hits.length >= limit || scanned >= SEARCH_CAP) break
        const titleHit = note.title.toLowerCase().includes(lowerQuery) || note.path.toLowerCase().includes(lowerQuery)
        scanned += 1
        const file = await readVaultFile(active.vault, note.path)
        if (file.status !== 200) continue
        const body = file.text
        const at = body.toLowerCase().indexOf(lowerQuery)
        if (!titleHit && at < 0) continue
        const start = at < 0 ? 0 : Math.max(0, at - 80)
        hits.push({
          path: note.path,
          title: note.title,
          excerpt: body.slice(start, start + 240),
        })
      }
      return { notes: hits, items: hits, next_cursor: null }
    },
  })

  register({
    name: 'agentero_discover_arxiv',
    description: 'Rank an arXiv paper list for a keyword and/or categories. Papers already in the vault are omitted unless includeKnown is true. Import a chosen identifier with agentero_import_paper.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['keyword'],
      properties: {
        keyword: { type: 'string', description: 'Topic term or phrase.' },
        categories: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional arXiv categories, e.g. ["cs.CL", "cs.LG"].',
        },
        since: { type: 'string', description: 'Optional earliest publication date (YYYY-MM-DD).' },
        until: { type: 'string', description: 'Optional latest publication date (YYYY-MM-DD).' },
        limit: { type: 'number', description: 'Maximum papers to return (1..100, default 8).' },
        rank: { type: 'string', enum: ['lexical', 'hybrid'], description: 'Ranking method: lexical (default) or hybrid.' },
        includeKnown: { type: 'boolean', description: 'When true, include papers already in the vault.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await effectiveSettings(exec)
      const keyword = stringArg(args, 'keyword')
      if (keyword === '') throw new Error('keyword is required')
      const categories = stringsArg(args, 'categories')
      const since = stringArg(args, 'since') || undefined
      const until = stringArg(args, 'until') || undefined
      const rawLimit = numberArg(args, 'limit')
      const rank = enumArg(args, 'rank', ['lexical', 'hybrid'] as const)
      const includeKnown = boolArg(args, 'includeKnown', false)
      const result = await discoverArxiv(active, {
        keyword,
        ...(categories.length > 0 ? { categories } : {}),
        ...(since !== undefined ? { since } : {}),
        ...(until !== undefined ? { until } : {}),
        ...(rawLimit !== undefined ? { limit: clampInt(rawLimit, 1, 100, 8) } : {}),
        ...(rank !== undefined ? { rank } : {}),
        ...(includeKnown ? { includeKnown: true } : {}),
        signal: exec?.signal,
      }, children)
      if (result.status !== 200) throw new Error(result.error)
      return JSON.parse(result.raw) as unknown
    },
  })

  register({
    name: 'agentero_search',
    description: 'Search citable evidence across papers (metadata and extracted PDF bodies), notes, files, and tables in the Agentero vault via `agentero search`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Text or keywords to match.' },
        in: { type: 'string', description: 'Optional paper or folder path to restrict search, e.g. papers/1706.03762.' },
        kind: {
          type: 'string',
          enum: ['metadata', 'body', 'note', 'file', 'table'],
          description: 'Optional resource kind filter.',
        },
        tag: { type: 'string', description: 'Optional paper tag filter.' },
        match: {
          type: 'string',
          enum: ['all', 'any'],
          description: 'Combine search terms with all (default) or any.',
        },
        cursor: { type: 'string' },
        limit: { type: 'number', description: 'Maximum hits to return (default 20, max 50).' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await effectiveSettings(exec)
      const query = stringArg(args, 'query')
      if (query === '') throw new Error('query is required')
      const inScope = stringArg(args, 'in')
      const kind = stringArg(args, 'kind')
      const tag = stringArg(args, 'tag')
      const match = stringArg(args, 'match')
      const limit = clampInt(numberArg(args, 'limit'), 1, 50, 20)

      const cliArgs = ['--vault', active.vault, '--json', '--no-input', 'search', '--limit', String(limit)]
      if (inScope !== '') cliArgs.push('--in', inScope)
      if (['metadata', 'body', 'note', 'file', 'table'].includes(kind)) cliArgs.push('--kind', kind)
      if (tag !== '') cliArgs.push('--tag', tag)
      if (match === 'all' || match === 'any') cliArgs.push('--match', match)
      const cursor = stringArg(args, 'cursor')
      if (cursor !== '') cliArgs.push('--cursor', cursor)
      cliArgs.push('--', query)

      const bin = await resolveCliBin(active.agenteroBin)
      const result = await runCliJson(bin, cliArgs, TOOL_CLI_MS, children, 'agentero search', undefined, exec?.signal)
      if (!result.ok) throw new Error(result.failure.message)
      return result.data
    },
  })

  register({
    name: 'agentero_read_paper',
    description: 'Read original paper body, specific physical PDF pages, line ranges, layout regions, notes, or metadata by paper ref or citation via `agentero read`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['source'],
      properties: {
        source: { type: 'string', description: 'Paper ID, citation, or vault-relative path (e.g. papers/1706.03762).' },
        page: { type: 'string', description: 'Optional physical page selection (1-based), e.g. "1-3" or "7".' },
        lines: { type: 'string', description: 'Optional inclusive 1-based line range, e.g. "10-45".' },
        part: {
          type: 'string',
          enum: ['auto', 'body', 'notes', 'metadata', 'layout'],
          description: 'Representation to read (default auto).',
        },
        section: { type: 'string', description: 'Optional section name or ID.' },
        region: { type: 'string', description: 'Optional layout region ID.' },
        quote: { type: 'string', description: 'Optional exact text to locate.' },
        cursor: { type: 'string' },
        maxChars: { type: 'number', description: 'Maximum characters to return (default 6000, max 20000).' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await effectiveSettings(exec)
      const source = stringArg(args, 'source')
      if (source === '') throw new Error('source is required')
      const page = stringArg(args, 'page')
      const lines = stringArg(args, 'lines')
      const part = stringArg(args, 'part')
      const section = stringArg(args, 'section')
      const region = stringArg(args, 'region')
      const quote = stringArg(args, 'quote')
      const maxChars = clampInt(numberArg(args, 'maxChars'), 200, 20_000, 6000)

      const cliArgs = ['--vault', active.vault, '--json', '--no-input', 'read', '--max-chars', String(maxChars)]
      if (page !== '') cliArgs.push('--page', page)
      if (lines !== '') cliArgs.push('--lines', lines)
      if (['auto', 'body', 'notes', 'metadata', 'layout'].includes(part)) cliArgs.push('--part', part)
      if (section !== '') cliArgs.push('--section', section)
      if (region !== '') cliArgs.push('--region', region)
      if (quote !== '') cliArgs.push('--quote', quote)
      const cursor = stringArg(args, 'cursor')
      if (cursor !== '') cliArgs.push('--cursor', cursor)
      cliArgs.push('--', source)

      const bin = await resolveCliBin(active.agenteroBin)
      const result = await runCliJson(bin, cliArgs, TOOL_CLI_MS, children, 'agentero read', undefined, exec?.signal)
      if (!result.ok) throw new Error(result.failure.message)
      return result.data
    },
  })

  register({
    name: 'agentero_paper_annotations',
    description: 'List PDF highlights, comments, visual region annotations, translations, and questions saved on a paper. Always returns `{ ref, paperPath, annotations, items, count, next_cursor }` with `region` normalized to `visual`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['ref'],
      properties: {
        ref: { type: 'string', description: 'Paper ID or vault-relative paper folder path (e.g. papers/1706.03762).' },
        page: { type: 'number', description: 'Optional 1-based page filter.' },
        cursor: { type: 'string', description: 'Optional pagination cursor.' },
        kind: { type: 'string', description: 'Optional kind filter (highlight, region, visual, ask, translate, agent-trace).' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await effectiveSettings(exec)
      const ref = stringArg(args, 'ref')
      if (ref === '') throw new Error('ref is required')
      const pageFilter = numberArg(args, 'page')
      const cursor = stringArg(args, 'cursor')
      const rawKind = stringArg(args, 'kind')
      const normalizedKind = rawKind === '' ? '' : normalizeAnnotationKind(rawKind)

      if (cursor === '') {
        const marksRes = await readMarks(active.vault, ref, '*')
        if (marksRes.ok) {
          const normalized = marksRes.marks
            .map((m) => ({
              ...m,
              kind: normalizeAnnotationKind(m.kind),
            }))
            .filter((m) => {
              if (pageFilter !== undefined && m.page !== Math.trunc(pageFilter)) return false
              if (normalizedKind !== '' && m.kind !== normalizedKind) return false
              return true
            })
          return {
            ref: marksRes.paperPath,
            paperPath: marksRes.paperPath,
            annotations: normalized,
            items: normalized,
            count: normalized.length,
            next_cursor: null,
          }
        }
      }

      // Fallback to `agentero annotation list` (also used when pagination `cursor` is provided)
      const cliArgs = ['--vault', active.vault, '--json', '--no-input', 'annotation', 'list']
      if (pageFilter !== undefined && pageFilter >= 1) cliArgs.push('--page', String(Math.trunc(pageFilter)))
      if (normalizedKind !== '' && (CLI_ANNOTATION_KINDS as readonly string[]).includes(normalizedKind)) {
        cliArgs.push('--kind', normalizedKind)
      }
      if (cursor !== '') cliArgs.push('--cursor', cursor)
      cliArgs.push('--', ref)
      const bin = await resolveCliBin(active.agenteroBin)
      const cliRes = await runCliJson(bin, cliArgs, TOOL_CLI_MS, children, 'agentero annotation list', undefined, exec?.signal)
      if (!cliRes.ok) throw new Error(cliRes.failure.message)
      const pageRec = record(cliRes.data)
      const rawItems = Array.isArray(pageRec?.items) ? pageRec.items : []
      const annotations = rawItems
        .map(normalizeAnnotationItem)
        .filter((m) => normalizedKind === '' || (typeof m.kind === 'string' && m.kind.toLowerCase() === normalizedKind))
      const nextCursor = typeof pageRec?.next_cursor === 'string' ? pageRec.next_cursor : null
      return {
        ref,
        paperPath: ref,
        annotations,
        items: annotations,
        count: annotations.length,
        next_cursor: nextCursor,
      }
    },
  })

  // Register Phase 4 CLI-backed tool groups
  registerPaperTools(rt)
  registerFileAndAnnotationTools(rt)
  registerDataAndSystemTools(rt)

  return () => {
    for (const remove of dispose) remove()
  }
}

/** Alias for {@link registerTools}. */
export const registerAgenteroTools = registerTools
