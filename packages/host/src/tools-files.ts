import { fetchPaperNote } from './catalog.js'
import { isPaperAssetManifestPath } from './notes-files.js'
import { invalidatePaperDetailCache } from './paper-list.js'
import {
  boolArg,
  clampInt,
  enumArg,
  numberArg,
  objectSchema,
  rawStringArg,
  record,
  runVaultCli,
  stringArg,
  stringsArg,
  textResult,
  TOOL_NETWORK_MS,
  type ToolsRuntime,
} from './tools-shared.js'
import { migrateReadingLogPaths } from './venue-metrics.js'

const TRASH_ACTIONS = ['list', 'restore'] as const
const ANNOTATION_KINDS = ['highlight', 'ask', 'translate'] as const
const MARK_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'] as const

export function registerFileAndAnnotationTools(rt: ToolsRuntime): void {
  rt.register({
    name: 'agentero_fetch_paper_note',
    description: 'Fetch online reading notes (e.g. Cool Papers summary) into a paper’s NOTES.md via `agentero paper note fetch`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await rt.effectiveSettings(exec)
      const paper = stringArg(args, 'paper')
      if (paper === '') throw new Error('paper is required')
      const res = await fetchPaperNote(active, paper, rt.children, exec?.signal)
      if (res.status !== 200) throw new Error(res.error)
      return res.payload
    },
  })

  rt.register({
    name: 'agentero_append_paper_note',
    description: 'Append Markdown text to a paper’s NOTES.md via `agentero paper note append`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper', 'content'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder.' },
        content: { type: 'string', description: 'Markdown content to append.' },
        requestId: { type: 'string', description: 'Optional idempotency key for safe retries.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paper = stringArg(args, 'paper')
      const content = rawStringArg(args, 'content')
      if (paper === '') throw new Error('paper is required')
      if (content === undefined || content.trim() === '') throw new Error('content is required')
      const cliArgs = ['paper', 'note', 'append', '--input', '-']
      const requestId = stringArg(args, 'requestId')
      if (requestId !== '') cliArgs.push('--request-id', requestId)
      cliArgs.push('--', paper)
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero paper note append', { stdin: content })
      invalidatePaperDetailCache()
      return data
    },
  })

  rt.register({
    name: 'agentero_list_files',
    description: 'List children of a directory in the vault via `agentero file list`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: 'Optional vault-relative directory path (defaults to vault root).' },
        hidden: { type: 'boolean', description: 'When true, include hidden entries.' },
        limit: { type: 'number', description: 'Maximum items to return (1..200, default 50).' },
        cursor: { type: 'string', description: 'Optional pagination cursor.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const cliArgs = ['file', 'list']
      if (boolArg(args, 'hidden', false)) cliArgs.push('--hidden')
      const rawLimit = numberArg(args, 'limit')
      if (rawLimit !== undefined) cliArgs.push('--limit', String(clampInt(rawLimit, 1, 200, 50)))
      const cursor = stringArg(args, 'cursor')
      if (cursor !== '') cliArgs.push('--cursor', cursor)
      const targetPath = stringArg(args, 'path')
      if (targetPath !== '') cliArgs.push('--', targetPath)
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero file list')
      const rec = record(data)
      if (rec !== undefined && Array.isArray(rec.items)) {
        const filtered = rec.items.filter((entry) => {
          const item = record(entry)
          if (item === undefined) return true
          const itemPath = typeof item.path === 'string' ? item.path : ''
          const itemName = typeof item.name === 'string' ? item.name : ''
          return !isPaperAssetManifestPath(itemPath) && !isPaperAssetManifestPath(itemName)
        })
        if (filtered.length !== rec.items.length) {
          return { ...rec, items: filtered }
        }
      }
      return data
    },
  })

  rt.register({
    name: 'agentero_move_file',
    description: 'Move or rename a file or paper folder to an exact vault-relative destination via `agentero file move`. Also migrates reading-log entries when moving a paper.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['source', 'destination'],
      properties: {
        source: { type: 'string', description: 'Source paper reference or vault-relative path.' },
        destination: { type: 'string', description: 'Exact destination vault-relative path.' },
        dryRun: { type: 'boolean', description: 'When true, preview changes without applying them.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const source = stringArg(args, 'source')
      const destination = stringArg(args, 'destination')
      if (source === '' || destination === '') throw new Error('source and destination are required')
      const dryRun = boolArg(args, 'dryRun', false)
      const cliArgs = ['file', 'move']
      if (dryRun) cliArgs.push('--dry-run')
      cliArgs.push('--', source, destination)
      const { active, data } = await runVaultCli(rt, exec, cliArgs, 'agentero file move')
      if (!dryRun) {
        if (source.startsWith('papers/') || destination.startsWith('papers/')) {
          await migrateReadingLogPaths(active.vault, [{ from: source, to: destination }])
        }
        invalidatePaperDetailCache()
      }
      return data
    },
  })

  rt.register({
    name: 'agentero_remove_file',
    description: 'Move one or more vault-relative files or paper folders to the vault trash (recoverable) via `agentero file remove`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paths'],
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'One or more vault-relative paths to move to trash.',
        },
        dryRun: { type: 'boolean', description: 'When true, preview changes without applying them.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paths = stringsArg(args, 'paths')
      if (paths.length === 0) throw new Error('paths must be a non-empty array')
      const dryRun = boolArg(args, 'dryRun', false)
      const cliArgs = ['file', 'remove']
      if (dryRun) cliArgs.push('--dry-run')
      cliArgs.push('--', ...paths)
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero file remove')
      if (!dryRun) invalidatePaperDetailCache()
      return data
    },
  })

  rt.register({
    name: 'agentero_trash',
    description: 'List recoverable items in the vault trash or restore one item by ID via `agentero file trash`. Permanent purge is intentionally not exposed.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: [...TRASH_ACTIONS], description: 'Trash operation: list or restore.' },
        id: { type: 'string', description: 'Trash entry ID (required for action=restore).' },
        limit: { type: 'number', description: 'For action=list, maximum items to return (1..200).' },
        cursor: { type: 'string', description: 'For action=list, pagination cursor.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const action = enumArg(args, 'action', TRASH_ACTIONS)
      if (action === undefined) throw new Error('action is required')
      if (action === 'list') {
        const cliArgs = ['file', 'trash', 'list']
        const rawLimit = numberArg(args, 'limit')
        if (rawLimit !== undefined) cliArgs.push('--limit', String(clampInt(rawLimit, 1, 200, 50)))
        const cursor = stringArg(args, 'cursor')
        if (cursor !== '') cliArgs.push('--cursor', cursor)
        const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero file trash list')
        return data
      }
      const id = stringArg(args, 'id')
      if (id === '') throw new Error('id is required for action=restore')
      const { data } = await runVaultCli(rt, exec, ['file', 'trash', 'restore', '--', id], 'agentero file trash restore')
      invalidatePaperDetailCache()
      return data
    },
  })

  rt.register({
    name: 'agentero_add_annotation',
    description: 'Create a PDF highlight, ask, or translate annotation anchored by citation, exact quote, or layout region via `agentero annotation add`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder.' },
        cite: { type: 'string', description: 'Citable source returned by agentero_search or agentero_read_paper.' },
        quote: { type: 'string', description: 'Exact text to locate in the PDF.' },
        region: { type: 'string', description: 'Layout region ID from agentero_paper_regions.' },
        page: { type: 'number', description: 'Optional 1-based physical page number.' },
        occurrence: { type: 'number', description: 'Optional 1-based index of the matching quote.' },
        allMatches: { type: 'boolean', description: 'When true, annotate all matching occurrences.' },
        kind: {
          type: 'string',
          enum: [...ANNOTATION_KINDS],
          description: 'Annotation type: highlight (default), ask, or translate.',
        },
        comment: { type: 'string', description: 'Optional annotation comment.' },
        question: { type: 'string', description: 'Research question attached to an ask annotation.' },
        markColor: {
          type: 'string',
          enum: [...MARK_COLORS],
          description: 'Highlight palette color: yellow (default), green, blue, pink, or purple.',
        },
        language: { type: 'string', description: 'Translation target language (for translate annotations).' },
        translation: { type: 'string', description: 'Previously translated text (for translate annotations).' },
        requestId: { type: 'string', description: 'Optional idempotency key for safe retries.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paper = stringArg(args, 'paper')
      if (paper === '') throw new Error('paper is required')
      const cite = stringArg(args, 'cite')
      const quote = rawStringArg(args, 'quote')?.trim() ?? ''
      const region = stringArg(args, 'region')
      if (cite === '' && quote === '' && region === '') {
        throw new Error('one of cite, quote, or region is required')
      }

      const cliArgs = ['annotation', 'add']
      if (cite !== '') cliArgs.push('--cite', cite)
      if (quote !== '') cliArgs.push('--quote', quote)
      if (region !== '') cliArgs.push('--region', region)
      const page = numberArg(args, 'page')
      if (page !== undefined && page >= 1) cliArgs.push('--page', String(Math.trunc(page)))
      const occurrence = numberArg(args, 'occurrence')
      if (occurrence !== undefined && occurrence >= 1) cliArgs.push('--occurrence', String(Math.trunc(occurrence)))
      if (boolArg(args, 'allMatches', false)) cliArgs.push('--all-matches')
      const kind = enumArg(args, 'kind', ANNOTATION_KINDS)
      if (kind !== undefined) cliArgs.push('--kind', kind)
      const comment = rawStringArg(args, 'comment')
      if (comment !== undefined && comment !== '') cliArgs.push('--comment', comment)
      const question = rawStringArg(args, 'question')
      if (question !== undefined && question !== '') cliArgs.push('--question', question)
      const markColor = enumArg(args, 'markColor', MARK_COLORS)
      if (markColor !== undefined) cliArgs.push('--mark-color', markColor)
      const language = stringArg(args, 'language')
      if (language !== '') cliArgs.push('--language', language)
      const translation = rawStringArg(args, 'translation')
      if (translation !== undefined && translation !== '') cliArgs.push('--translation', translation)
      const requestId = stringArg(args, 'requestId')
      if (requestId !== '') cliArgs.push('--request-id', requestId)
      cliArgs.push('--', paper)

      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero annotation add', { timeoutMs: TOOL_NETWORK_MS })
      return data
    },
  })

  rt.register({
    name: 'agentero_update_annotation',
    description: 'Update an existing annotation’s comment or highlight color at a known revision via `agentero annotation update`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper', 'id', 'ifRevision'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder.' },
        id: { type: 'string', description: 'Annotation ID.' },
        ifRevision: { type: 'string', description: 'Required current annotation revision.' },
        comment: { type: 'string', description: 'Updated annotation comment.' },
        markColor: {
          type: 'string',
          enum: [...MARK_COLORS],
          description: 'Updated highlight color: yellow, green, blue, pink, or purple.',
        },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paper = stringArg(args, 'paper')
      const id = stringArg(args, 'id')
      const ifRevision = stringArg(args, 'ifRevision')
      if (paper === '' || id === '' || ifRevision === '') {
        throw new Error('paper, id, and ifRevision are required')
      }
      const comment = rawStringArg(args, 'comment')
      const markColor = enumArg(args, 'markColor', MARK_COLORS)
      if (comment === undefined && markColor === undefined) {
        throw new Error('at least one of comment or markColor is required')
      }
      const cliArgs = ['annotation', 'update', '--if-revision', ifRevision]
      if (comment !== undefined) cliArgs.push('--comment', comment)
      if (markColor !== undefined) cliArgs.push('--mark-color', markColor)
      cliArgs.push('--', paper, id)
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero annotation update')
      return data
    },
  })

  rt.register({
    name: 'agentero_remove_annotation',
    description: 'Delete an annotation at a known revision via `agentero annotation remove`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paper', 'id', 'ifRevision'],
      properties: {
        paper: { type: 'string', description: 'Paper ID or vault-relative paper folder.' },
        id: { type: 'string', description: 'Annotation ID.' },
        ifRevision: { type: 'string', description: 'Required current annotation revision.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const paper = stringArg(args, 'paper')
      const id = stringArg(args, 'id')
      const ifRevision = stringArg(args, 'ifRevision')
      if (paper === '' || id === '' || ifRevision === '') {
        throw new Error('paper, id, and ifRevision are required')
      }
      const { data } = await runVaultCli(
        rt,
        exec,
        ['annotation', 'remove', '--if-revision', ifRevision, '--', paper, id],
        'agentero annotation remove',
      )
      return data
    },
  })
}
