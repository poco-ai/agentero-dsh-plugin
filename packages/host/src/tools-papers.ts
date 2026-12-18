import {
  downloadPaperPdf,
  ONLINE_SEARCH_SCOPES,
  searchOnlinePapers,
} from './catalog.js'
import { invalidatePaperDetailCache } from './paper-list.js'
import {
  boolArg,
  clampInt,
  enumArg,
  numberArg,
  objectSchema,
  rawStringArg,
  runVaultCli,
  stringArg,
  stringsArg,
  textResult,
  TOOL_NETWORK_MS,
  type ToolsRuntime,
} from './tools-shared.js'

const UPDATE_CLEAR_FIELDS = ['authors', 'venue', 'date', 'doi', 'arxiv', 'status'] as const
const REGION_KINDS = ['figure', 'image', 'chart', 'table', 'algorithm', 'formula', 'section', 'paragraph'] as const
const DOWNLOAD_ASSETS = ['pdf', 'tex'] as const
const ANALYZE_PROVIDERS = ['paddle', 'mineru', 'llamaparse'] as const
const BIB_FORMATS = ['auto', 'bibtex', 'biblatex', 'ris'] as const
const RELATION_DIRECTIONS = ['references', 'cited-by', 'related'] as const
const TAG_ACTIONS = ['list', 'add', 'remove', 'set'] as const

export function registerPaperTools(rt: ToolsRuntime): void {
  rt.register({
    name: 'agentero_paper_search',
    description: 'Search papers online across scholarly databases (arXiv, OpenAlex, Semantic Scholar, Crossref, PubMed) via `agentero paper search`. Works even if no vault is configured.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Paper title or keyword query.' },
        scope: {
          type: 'string',
          enum: [...ONLINE_SEARCH_SCOPES],
          description: 'Source scope: all (default), scholarly, open-access, or biomedical.',
        },
        limit: { type: 'number', description: 'Maximum candidates to return (1..50, default 10).' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await rt.optionalSettings(exec)
      const query = stringArg(args, 'query')
      if (query === '') throw new Error('query is required')
      const scope = enumArg(args, 'scope', ONLINE_SEARCH_SCOPES)
      const limit = clampInt(numberArg(args, 'limit'), 1, 50, 10)
      const result = await searchOnlinePapers(active, {
        query,
        ...(scope !== undefined ? { scope } : {}),
        limit,
        signal: exec?.signal,
      }, rt.children)
      if (result.status !== 200) throw new Error(result.error)
      return result.payload
    },
  })

  rt.register({
    name: 'agentero_get_paper',
    description: 'Inspect one paper in the vault, including its metadata, assets, and current revision via `agentero paper get`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder (e.g. papers/1706.03762).' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paper = stringArg(args, 'paper')
      if (paper === '') throw new Error('paper is required')
      const { data } = await runVaultCli(rt, exec, ['paper', 'get', '--', paper], 'agentero paper get')
      return data
    },
  })

  rt.register({
    name: 'agentero_update_paper',
    description: 'Edit a paper’s catalog metadata or reading state at a known revision via `agentero paper update`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper', 'ifRevision'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder.' },
        ifRevision: { type: 'string', description: 'Required current catalog revision from agentero_get_paper or agentero_list_papers.' },
        title: { type: 'string', description: 'Updated paper title.' },
        authors: { type: 'array', items: { type: 'string' }, description: 'Replacement list of author names.' },
        venue: { type: 'string', description: 'Publication venue.' },
        date: { type: 'string', description: 'Publication date (e.g. 2024 or 2024-05).' },
        doi: { type: 'string', description: 'Digital Object Identifier.' },
        arxiv: { type: 'string', description: 'arXiv identifier.' },
        state: { type: 'string', enum: ['read', 'unread'], description: 'Reading state.' },
        status: { type: 'string', description: 'Catalog status.' },
        clear: {
          type: 'array',
          items: { type: 'string', enum: [...UPDATE_CLEAR_FIELDS] },
          description: 'Fields to clear: authors, venue, date, doi, arxiv, status.',
        },
        dryRun: { type: 'boolean', description: 'When true, preview changes without modifying files.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paper = stringArg(args, 'paper')
      const ifRevision = stringArg(args, 'ifRevision')
      if (paper === '') throw new Error('paper is required')
      if (ifRevision === '') throw new Error('ifRevision is required')

      const cliArgs = ['paper', 'update', '--if-revision', ifRevision]
      const title = stringArg(args, 'title')
      if (title !== '') cliArgs.push('--title', title)
      for (const author of stringsArg(args, 'authors')) {
        cliArgs.push('--author', author)
      }
      const venue = stringArg(args, 'venue')
      if (venue !== '') cliArgs.push('--venue', venue)
      const date = stringArg(args, 'date')
      if (date !== '') cliArgs.push('--date', date)
      const doi = stringArg(args, 'doi')
      if (doi !== '') cliArgs.push('--doi', doi)
      const arxiv = stringArg(args, 'arxiv')
      if (arxiv !== '') cliArgs.push('--arxiv', arxiv)
      const state = enumArg(args, 'state', ['read', 'unread'] as const)
      if (state !== undefined) cliArgs.push('--state', state)
      const status = stringArg(args, 'status')
      if (status !== '') cliArgs.push('--status', status)
      for (const field of stringsArg(args, 'clear')) {
        if (!(UPDATE_CLEAR_FIELDS as readonly string[]).includes(field)) {
          throw new Error(`clear field must be one of: ${UPDATE_CLEAR_FIELDS.join(', ')}`)
        }
        cliArgs.push('--clear', field)
      }
      const dryRun = boolArg(args, 'dryRun', false)
      if (dryRun) cliArgs.push('--dry-run')
      cliArgs.push('--', paper)

      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero paper update')
      if (!dryRun) invalidatePaperDetailCache()
      return data
    },
  })

  rt.register({
    name: 'agentero_tag_paper',
    description: 'List vault tags or add, remove, or replace tags on a paper via `agentero paper tag`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: [...TAG_ACTIONS], description: 'Tag operation: list, add, remove, or set.' },
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder (required for add, remove, set).' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tag names (required for add/remove; optional with clear=true for set).' },
        clear: { type: 'boolean', description: 'For action=set, clear all user tags on the paper.' },
        ifRevision: { type: 'string', description: 'Required current revision for action=set.' },
        limit: { type: 'number', description: 'For action=list, maximum tags to return (1..200).' },
        cursor: { type: 'string', description: 'For action=list, pagination cursor.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const action = enumArg(args, 'action', TAG_ACTIONS)
      if (action === undefined) throw new Error('action is required')

      if (action === 'list') {
        const cliArgs = ['paper', 'tag', 'list']
        const rawLimit = numberArg(args, 'limit')
        if (rawLimit !== undefined) cliArgs.push('--limit', String(clampInt(rawLimit, 1, 200, 50)))
        const cursor = stringArg(args, 'cursor')
        if (cursor !== '') cliArgs.push('--cursor', cursor)
        const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero paper tag list')
        return data
      }

      const paper = stringArg(args, 'paper')
      if (paper === '') throw new Error(`paper is required for action=${action}`)
      const tags = stringsArg(args, 'tags')

      if (action === 'add' || action === 'remove') {
        if (tags.length === 0) throw new Error(`tags must be a non-empty array for action=${action}`)
        const { data } = await runVaultCli(
          rt,
          exec,
          ['paper', 'tag', action, '--', paper, ...tags],
          `agentero paper tag ${action}`,
        )
        invalidatePaperDetailCache()
        return data
      }

      const ifRevision = stringArg(args, 'ifRevision')
      if (ifRevision === '') throw new Error('ifRevision is required for action=set')
      const clear = boolArg(args, 'clear', false)
      if (!clear && tags.length === 0) {
        throw new Error('tags or clear=true is required for action=set')
      }
      const cliArgs = ['paper', 'tag', 'set', '--if-revision', ifRevision]
      if (clear) cliArgs.push('--clear')
      cliArgs.push('--', paper, ...tags)
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero paper tag set')
      invalidatePaperDetailCache()
      return data
    },
  })

  rt.register({
    name: 'agentero_paper_relations',
    description: 'Explore citation relationships (references, cited-by, or related) for a paper via `agentero paper relations`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder.' },
        direction: {
          type: 'string',
          enum: [...RELATION_DIRECTIONS],
          description: 'Direction to follow: references (default), cited-by, or related.',
        },
        localOnly: { type: 'boolean', description: 'When true, keep only matches already in this vault.' },
        limit: { type: 'number', description: 'Maximum items to return (1..200, default 50).' },
        cursor: { type: 'string', description: 'Optional pagination cursor.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paper = stringArg(args, 'paper')
      if (paper === '') throw new Error('paper is required')
      const direction = enumArg(args, 'direction', RELATION_DIRECTIONS)
      const localOnly = boolArg(args, 'localOnly', false)
      const rawLimit = numberArg(args, 'limit')
      const cursor = stringArg(args, 'cursor')

      const cliArgs = ['paper', 'relations']
      if (direction !== undefined) cliArgs.push('--direction', direction)
      if (localOnly) cliArgs.push('--local-only')
      if (rawLimit !== undefined) cliArgs.push('--limit', String(clampInt(rawLimit, 1, 200, 50)))
      if (cursor !== '') cliArgs.push('--cursor', cursor)
      cliArgs.push('--', paper)

      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero paper relations')
      return data
    },
  })

  rt.register({
    name: 'agentero_paper_regions',
    description: 'List figures, tables, algorithms, formulas, sections, and other layout regions of a paper via `agentero paper regions`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder.' },
        kind: {
          type: 'array',
          items: { type: 'string', enum: [...REGION_KINDS] },
          description: 'Optional region kinds: figure, image, chart, table, algorithm, formula, section, paragraph.',
        },
        page: { type: 'number', description: 'Optional 1-based physical page number.' },
        minScore: { type: 'number', description: 'Optional minimum layout confidence score (0..1).' },
        limit: { type: 'number', description: 'Maximum items to return (1..200, default 50).' },
        cursor: { type: 'string', description: 'Optional pagination cursor.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paper = stringArg(args, 'paper')
      if (paper === '') throw new Error('paper is required')

      const cliArgs = ['paper', 'regions']
      for (const k of stringsArg(args, 'kind')) {
        if (!(REGION_KINDS as readonly string[]).includes(k)) {
          throw new Error(`kind must be one of: ${REGION_KINDS.join(', ')}`)
        }
        cliArgs.push('--kind', k)
      }
      const page = numberArg(args, 'page')
      if (page !== undefined && page >= 1) cliArgs.push('--page', String(Math.trunc(page)))
      const minScore = numberArg(args, 'minScore')
      if (minScore !== undefined) {
        if (minScore < 0 || minScore > 1) throw new Error('minScore must be between 0 and 1')
        cliArgs.push('--min-score', String(minScore))
      }
      const rawLimit = numberArg(args, 'limit')
      if (rawLimit !== undefined) cliArgs.push('--limit', String(clampInt(rawLimit, 1, 200, 50)))
      const cursor = stringArg(args, 'cursor')
      if (cursor !== '') cliArgs.push('--cursor', cursor)
      cliArgs.push('--', paper)

      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero paper regions')
      return data
    },
  })

  rt.register({
    name: 'agentero_download_paper',
    description: 'Download PDF or TeX source assets for a paper via `agentero paper download`, returning structured availability status and unavailability hints.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder.' },
        asset: {
          type: 'array',
          items: { type: 'string', enum: [...DOWNLOAD_ASSETS] },
          description: 'Optional asset list to download: pdf, tex.',
        },
        refresh: { type: 'boolean', description: 'When true, re-download even if already present.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await rt.effectiveSettings(exec)
      const paper = stringArg(args, 'paper')
      if (paper === '') throw new Error('paper is required')
      const assets = stringsArg(args, 'asset')
      for (const item of assets) {
        if (!(DOWNLOAD_ASSETS as readonly string[]).includes(item)) {
          throw new Error(`asset must be one of: ${DOWNLOAD_ASSETS.join(', ')}`)
        }
      }
      const refresh = boolArg(args, 'refresh', false)
      const res = await downloadPaperPdf(active, paper, rt.children, {
        ...(assets.length > 0 ? { asset: assets as ('pdf' | 'tex')[] } : {}),
        refresh,
        signal: exec?.signal,
      })
      if (res.status !== 200) throw new Error(res.error)
      return res.payload
    },
  })

  rt.register({
    name: 'agentero_extract_paper',
    description: 'Extract a searchable Markdown body (`PAPER.md`) from a local PDF via `agentero paper extract`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder.' },
        refresh: { type: 'boolean', description: 'When true, re-extract even if already extracted.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paper = stringArg(args, 'paper')
      if (paper === '') throw new Error('paper is required')
      const cliArgs = ['paper', 'extract']
      if (boolArg(args, 'refresh', false)) cliArgs.push('--refresh')
      cliArgs.push('--', paper)
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero paper extract', { timeoutMs: TOOL_NETWORK_MS })
      invalidatePaperDetailCache()
      return data
    },
  })

  rt.register({
    name: 'agentero_analyze_paper',
    description: 'Analyze the PDF layout of a paper (detecting figures, tables, equations, sections) via `agentero paper analyze`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder.' },
        provider: {
          type: 'string',
          enum: [...ANALYZE_PROVIDERS],
          description: 'Optional analysis provider: paddle, mineru, or llamaparse.',
        },
        page: { type: 'string', description: 'Optional physical page selection, e.g. "1-4,7".' },
        profile: { type: 'string', description: 'Optional locally configured profile name.' },
        refresh: { type: 'boolean', description: 'When true, re-analyze even if layout results exist.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paper = stringArg(args, 'paper')
      if (paper === '') throw new Error('paper is required')
      const cliArgs = ['paper', 'analyze']
      const provider = enumArg(args, 'provider', ANALYZE_PROVIDERS)
      if (provider !== undefined) cliArgs.push('--provider', provider)
      const page = stringArg(args, 'page')
      if (page !== '') cliArgs.push('--page', page)
      const profile = stringArg(args, 'profile')
      if (profile !== '') cliArgs.push('--profile', profile)
      if (boolArg(args, 'refresh', false)) cliArgs.push('--refresh')
      cliArgs.push('--', paper)
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero paper analyze', { timeoutMs: TOOL_NETWORK_MS })
      invalidatePaperDetailCache()
      return data
    },
  })

  rt.register({
    name: 'agentero_import_bib',
    description: 'Import bibliography entries (BibTeX, BibLaTeX, or RIS) into the vault via `agentero paper import bib -`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['content'],
      properties: {
        content: { type: 'string', description: 'Raw BibTeX, BibLaTeX, or RIS text.' },
        format: {
          type: 'string',
          enum: [...BIB_FORMATS],
          description: 'Bibliography format: auto (default), bibtex, biblatex, or ris.',
        },
        into: { type: 'string', description: 'Optional target collection folder under papers/ (default papers).' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const content = rawStringArg(args, 'content')
      if (content === undefined || content.trim() === '') throw new Error('content is required')
      const cliArgs = ['paper', 'import', 'bib']
      const format = enumArg(args, 'format', BIB_FORMATS)
      if (format !== undefined) cliArgs.push('--format', format)
      const into = stringArg(args, 'into')
      if (into !== '') cliArgs.push('--into', into)
      cliArgs.push('--', '-')
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero paper import bib', {
        timeoutMs: TOOL_NETWORK_MS,
        stdin: content,
      })
      invalidatePaperDetailCache()
      return data
    },
  })

  rt.register({
    name: 'agentero_import_pdf',
    description: 'Import one or more local PDF files into the vault via `agentero paper import pdf`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paths'],
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'One or more local filesystem paths to PDF files.',
        },
        into: { type: 'string', description: 'Optional target collection folder under papers/ (default papers).' },
        noRecognize: { type: 'boolean', description: 'When true, skip online metadata recognition and use filenames.' },
        analyze: { type: 'boolean', description: 'When true, analyze imported PDF layouts.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paths = stringsArg(args, 'paths')
      if (paths.length === 0) throw new Error('paths must be a non-empty array of local PDF paths')
      const cliArgs = ['paper', 'import', 'pdf']
      const into = stringArg(args, 'into')
      if (into !== '') cliArgs.push('--into', into)
      if (boolArg(args, 'noRecognize', false)) cliArgs.push('--no-recognize')
      if (boolArg(args, 'analyze', false)) cliArgs.push('--analyze')
      cliArgs.push('--', ...paths)
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero paper import pdf', { timeoutMs: TOOL_NETWORK_MS })
      invalidatePaperDetailCache()
      return data
    },
  })
}
