import type { ChildProcess } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'
import { discoverArxiv, exportPapers, importId, type CatalogSettings } from './catalog.js'
import { listPaperNotes, listVaultNotes, readVaultFile, writeVaultNote } from './notes-files.js'
import { listEnrichedPapers } from './paper-list.js'

/** How many catalog rows a tool result may carry. */
const PAPER_CAP = 40

/** How many note files a search may open. */
const SEARCH_CAP = 60

/** How many search hits to return. */
const HIT_CAP = 20

/** Note text returned to the model, in characters. */
const TEXT_CAP = 12_000

interface ToolRegistry {
  register(definition: {
    name: string
    description: string
    parameters: Record<string, unknown>
    output: {
      schema: Record<string, unknown>
      render: (args: unknown, value: unknown) => { type: 'text', text: string }[]
    }
    execute: (args: unknown) => Promise<unknown>
  }): () => void
}

const objectSchema = {
  type: 'object',
  additionalProperties: true,
} as const

function textResult(_arguments: unknown, value: unknown): { type: 'text', text: string }[] {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function stringArg(args: unknown, key: string): string {
  const row = record(args)
  const value = row?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

function rawStringArg(args: unknown, key: string): string | undefined {
  const row = record(args)
  const value = row?.[key]
  return typeof value === 'string' ? value : undefined
}

function stringsArg(args: unknown, key: string): string[] {
  const row = record(args)
  const value = row?.[key]
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((s) => s.trim())
    : []
}

function boolArg(args: unknown, key: string, fallback = false): boolean {
  const row = record(args)
  const value = row?.[key]
  return typeof value === 'boolean' ? value : fallback
}

/**
 * Register model tools that read, organize, export, and annotate the same vault as the panels.
 * @returns Disposer that unregisters every tool.
 */
export function registerTools(
  ctx: Context,
  settings: CatalogSettings,
  children: Set<ChildProcess>,
): () => void {
  const tools = (ctx as Context & { tools: ToolRegistry }).tools
  const dispose: (() => void)[] = []

  dispose.push(tools.register({
    name: 'agentero_list_papers',
    description: 'List papers in the Agentero vault, newest first and at most 40 rows. Each row has id, vault-relative path (papers/<id>), folder, title, authors, year, venue, doi, arxivId, citationCount, hasPdf, noteCount, tags, state (read or unread), and revision. Pass a query or folder to filter; do not invent a second catalog.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: 'Optional substring matched against title, authors, id, path, and tags.' },
        folder: { type: 'string', description: 'Optional vault-relative folder prefix under papers/, e.g. papers/nlp.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args) {
      if (settings.vault === '') throw new Error('vault is not configured')
      const folder = stringArg(args, 'folder').replace(/\/+$/, '').toLowerCase()
      const listed = await listEnrichedPapers(settings, children, {
        query: stringArg(args, 'query'),
        limit: folder === '' ? PAPER_CAP : undefined,
      })
      if (!listed.ok) throw new Error(listed.failure.message)
      const filtered = folder === ''
        ? listed.rows
        : listed.rows.filter((row) => {
          const p = row.path.toLowerCase()
          return p === folder || p.startsWith(`${folder}/`)
        })
      return {
        papers: filtered.slice(0, PAPER_CAP),
        folders: listed.folders,
        truncated: listed.truncated || filtered.length > PAPER_CAP,
      }
    },
  }))

  dispose.push(tools.register({
    name: 'agentero_import_paper',
    description: 'Import one paper into the Agentero vault by arXiv id, DOI, or URL. Dedupes against papers already in the vault.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'arXiv id, DOI, or paper URL.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args) {
      if (settings.vault === '') throw new Error('vault is not configured')
      const text = stringArg(args, 'text')
      if (text === '') throw new Error('text is required')
      const result = await importId(settings, text, children)
      if (result.status !== 200) throw new Error(result.error)
      return JSON.parse(result.raw) as unknown
    },
  }))

  dispose.push(tools.register({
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
    async execute(args) {
      if (settings.vault === '') throw new Error('vault is not configured')
      const format = stringArg(args, 'format') || 'bibtex'
      const style = stringArg(args, 'style') || undefined
      const papers = stringsArg(args, 'papers')
      const folder = stringArg(args, 'folder') || undefined
      const flat = boolArg(args, 'flat', false)
      const tags = stringsArg(args, 'tags')
      const res = await exportPapers(settings, {
        format,
        ...(style !== undefined ? { style } : {}),
        ...(papers.length > 0 ? { papers } : {}),
        ...(folder !== undefined ? { folder, flat } : {}),
        ...(tags.length > 0 ? { tags } : {}),
      }, children)
      if (res.status !== 200) throw new Error(res.error)
      return res.payload
    },
  }))

  dispose.push(tools.register({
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
    async execute(args) {
      if (settings.vault === '') throw new Error('vault is not configured')
      const paperPath = stringArg(args, 'paperPath')
      if (paperPath === '') throw new Error('paperPath is required')
      const listed = await listPaperNotes(settings.vault, paperPath)
      if (listed.status !== 200) throw new Error(listed.error)
      return { paperPath: listed.paperPath, notes: listed.notes }
    },
  }))

  dispose.push(tools.register({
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
    async execute(args) {
      if (settings.vault === '') throw new Error('vault is not configured')
      const notePath = stringArg(args, 'path')
      if (notePath === '') throw new Error('path is required')
      const file = await readVaultFile(settings.vault, notePath)
      if (file.status !== 200) throw new Error(file.error)
      const truncated = file.text.length > TEXT_CAP
      return {
        path: file.path,
        text: truncated ? file.text.slice(0, TEXT_CAP) : file.text,
        truncated,
      }
    },
  }))

  dispose.push(tools.register({
    name: 'agentero_write_note',
    description: 'Create or update a Markdown note file under notes/<file>.md or inside an existing paper folder papers/<id>/<note>.md.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'text'],
      properties: {
        path: { type: 'string', description: 'Vault-relative .md path under notes/ or papers/<existingPaper>/.' },
        text: { type: 'string', description: 'Full UTF-8 Markdown content to write.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args) {
      if (settings.vault === '') throw new Error('vault is not configured')
      const notePath = stringArg(args, 'path')
      const text = rawStringArg(args, 'text')
      if (notePath === '' || text === undefined) throw new Error('path and text are required')
      const written = await writeVaultNote(settings.vault, notePath, text)
      if (written.status !== 200) throw new Error(written.error)
      return { path: written.path }
    },
  }))

  dispose.push(tools.register({
    name: 'agentero_search_notes',
    description: 'Search Markdown files under the vault notes/ directory (and optionally paper folder notes) by title or body.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Substring matched against the note title, path, and body.' },
        includePaperNotes: { type: 'boolean', description: 'Also search .md notes inside paper folders (default true).' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args) {
      if (settings.vault === '') throw new Error('vault is not configured')
      const query = stringArg(args, 'query').toLowerCase()
      if (query === '') throw new Error('query is required')
      const includePaper = boolArg(args, 'includePaperNotes', true)
      const candidates: { path: string, title: string }[] = [...await listVaultNotes(settings.vault)]
      if (includePaper) {
        const listed = await listEnrichedPapers(settings, children, { limit: PAPER_CAP })
        if (listed.ok) {
          for (const row of listed.rows) {
            const pNotes = await listPaperNotes(settings.vault, row.path)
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
        if (hits.length >= HIT_CAP || scanned >= SEARCH_CAP) break
        const titleHit = note.title.toLowerCase().includes(query) || note.path.toLowerCase().includes(query)
        scanned += 1
        const file = await readVaultFile(settings.vault, note.path)
        if (file.status !== 200) continue
        const body = file.text
        const at = body.toLowerCase().indexOf(query)
        if (!titleHit && at < 0) continue
        const start = at < 0 ? 0 : Math.max(0, at - 80)
        hits.push({
          path: note.path,
          title: note.title,
          excerpt: body.slice(start, start + 240),
        })
      }
      return { notes: hits }
    },
  }))

  dispose.push(tools.register({
    name: 'agentero_discover_arxiv',
    description: 'Rank a short arXiv list for one keyword. Papers already in the vault are omitted. Each item has an identifier, title, authors, and score; import a chosen identifier with agentero_import_paper.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['keyword'],
      properties: {
        keyword: { type: 'string', description: 'Topic term or phrase.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args) {
      if (settings.vault === '') throw new Error('vault is not configured')
      const keyword = stringArg(args, 'keyword')
      if (keyword === '') throw new Error('keyword is required')
      const result = await discoverArxiv(settings, keyword, children)
      if (result.status !== 200) throw new Error(result.error)
      return JSON.parse(result.raw) as unknown
    },
  }))

  return () => {
    for (const remove of dispose) remove()
  }
}
