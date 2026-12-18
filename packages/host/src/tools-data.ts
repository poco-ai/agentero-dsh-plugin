import {
  checkVault,
  repairVault,
  VAULT_CHECK_AREAS,
  VAULT_REPAIR_AREAS,
  type VaultCheckArea,
} from './catalog.js'
import {
  arrayArg,
  boolArg,
  clampInt,
  enumArg,
  numberArg,
  objectSchema,
  rawStringArg,
  record,
  runOptionalVaultCli,
  runVaultCli,
  stringArg,
  stringsArg,
  textResult,
  TOOL_NETWORK_MS,
  type ToolsRuntime,
} from './tools-shared.js'

const FEED_STATES = ['read', 'unread'] as const
const FEED_KINDS = ['paper', 'other'] as const

export function registerDataAndSystemTools(rt: ToolsRuntime): void {
  // ── Research Tables & DuckDB Analytics ───────────────────────────────────
  rt.register({
    name: 'agentero_table_query',
    description: 'Query rows and fields from a structured research table (`.table.json`) in the vault via `agentero table query`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'Vault-relative path to the .table.json file.' },
        row: { type: 'string', description: 'Optional row identifier to select.' },
        field: { type: 'string', description: 'Optional table field name to filter or inspect.' },
        equals: { description: 'Optional JSON value (string or literal) matched against field.' },
        archived: { type: 'boolean', description: 'When true, include archived records.' },
        limit: { type: 'number', description: 'Maximum rows to return (1..200, default 50).' },
        cursor: { type: 'string', description: 'Optional pagination cursor.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const tablePath = stringArg(args, 'path')
      if (tablePath === '') throw new Error('path is required')
      const cliArgs = ['table', 'query']
      const row = stringArg(args, 'row')
      if (row !== '') cliArgs.push('--row', row)
      const field = stringArg(args, 'field')
      if (field !== '') cliArgs.push('--field', field)
      const argsRec = record(args)
      if (argsRec !== undefined && Object.hasOwn(argsRec, 'equals') && argsRec.equals !== undefined) {
        const equalsVal = typeof argsRec.equals === 'string' ? argsRec.equals : JSON.stringify(argsRec.equals)
        cliArgs.push('--equals', equalsVal)
      }
      if (boolArg(args, 'archived', false)) cliArgs.push('--archived')
      const rawLimit = numberArg(args, 'limit')
      if (rawLimit !== undefined) cliArgs.push('--limit', String(clampInt(rawLimit, 1, 200, 50)))
      const cursor = stringArg(args, 'cursor')
      if (cursor !== '') cliArgs.push('--cursor', cursor)
      cliArgs.push('--', tablePath)
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero table query')
      return data
    },
  })

  rt.register({
    name: 'agentero_table_upsert',
    description: 'Insert or update rows by record ID in a research table at a known revision via `agentero table upsert --json-input`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'rows', 'ifRevision'],
      properties: {
        path: { type: 'string', description: 'Vault-relative path to the .table.json file.' },
        rows: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
          description: 'Array of row objects to upsert.',
        },
        ifRevision: { type: 'string', description: 'Required current table revision from agentero_table_query.' },
        requestId: { type: 'string', description: 'Optional idempotency key for safe retries.' },
        dryRun: { type: 'boolean', description: 'When true, preview changes without modifying files.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const tablePath = stringArg(args, 'path')
      const rows = arrayArg(args, 'rows')
      const ifRevision = stringArg(args, 'ifRevision')
      if (tablePath === '') throw new Error('path is required')
      if (rows === undefined || rows.length === 0) throw new Error('rows must be a non-empty array')
      if (ifRevision === '') throw new Error('ifRevision is required')
      const cliArgs = ['table', 'upsert', '--json-input', JSON.stringify(rows), '--if-revision', ifRevision]
      const requestId = stringArg(args, 'requestId')
      if (requestId !== '') cliArgs.push('--request-id', requestId)
      if (boolArg(args, 'dryRun', false)) cliArgs.push('--dry-run')
      cliArgs.push('--', tablePath)
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero table upsert')
      return data
    },
  })

  rt.register({
    name: 'agentero_table_patch',
    description: 'Apply a batch of cell updates to a research table at a known revision via `agentero table patch --json-input`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'cells', 'ifRevision'],
      properties: {
        path: { type: 'string', description: 'Vault-relative path to the .table.json file.' },
        cells: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
          description: 'Array of cell patch objects.',
        },
        ifRevision: { type: 'string', description: 'Required current table revision from agentero_table_query.' },
        requestId: { type: 'string', description: 'Optional idempotency key for safe retries.' },
        dryRun: { type: 'boolean', description: 'When true, preview changes without modifying files.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const tablePath = stringArg(args, 'path')
      const cells = arrayArg(args, 'cells')
      const ifRevision = stringArg(args, 'ifRevision')
      if (tablePath === '') throw new Error('path is required')
      if (cells === undefined || cells.length === 0) throw new Error('cells must be a non-empty array')
      if (ifRevision === '') throw new Error('ifRevision is required')
      const cliArgs = ['table', 'patch', '--json-input', JSON.stringify(cells), '--if-revision', ifRevision]
      const requestId = stringArg(args, 'requestId')
      if (requestId !== '') cliArgs.push('--request-id', requestId)
      if (boolArg(args, 'dryRun', false)) cliArgs.push('--dry-run')
      cliArgs.push('--', tablePath)
      const { data } = await runVaultCli(rt, exec, cliArgs, 'agentero table patch')
      return data
    },
  })

  rt.register({
    name: 'agentero_analytics_query',
    description: 'Run one read-only DuckDB SQL query across all research tables in the vault via `agentero analytics query`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['sql'],
      properties: {
        sql: { type: 'string', description: 'One read-only SQL statement.' },
        limit: { type: 'number', description: 'Maximum rows to return (1..5000, default 200).' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const sql = rawStringArg(args, 'sql')?.trim() ?? ''
      if (sql === '') throw new Error('sql is required')
      const limit = clampInt(numberArg(args, 'limit'), 1, 5000, 200)
      const { data } = await runVaultCli(
        rt,
        exec,
        ['analytics', 'query', '--limit', String(limit), '--', sql],
        'agentero analytics query',
      )
      return data
    },
  })

  rt.register({
    name: 'agentero_analytics_export',
    description: 'Export one research table to a new vault-relative `.parquet` file via `agentero analytics export`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'dest'],
      properties: {
        path: { type: 'string', description: 'Vault-relative source table path.' },
        dest: { type: 'string', description: 'New vault-relative .parquet destination path.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const srcPath = stringArg(args, 'path')
      const dest = stringArg(args, 'dest')
      if (srcPath === '' || dest === '') throw new Error('path and dest are required')
      const { data } = await runVaultCli(
        rt,
        exec,
        ['analytics', 'export', '--', srcPath, dest],
        'agentero analytics export',
      )
      return data
    },
  })

  // ── Feeds (vault-free) ───────────────────────────────────────────────────
  rt.register({
    name: 'agentero_feed_list',
    description: 'List subscribed RSS, Atom, or JSON feeds via `agentero feed list`. Works without a configured vault.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'number', description: 'Maximum subscriptions to return (1..200, default 50).' },
        cursor: { type: 'string', description: 'Optional pagination cursor.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const cliArgs = ['feed', 'list']
      const rawLimit = numberArg(args, 'limit')
      if (rawLimit !== undefined) cliArgs.push('--limit', String(clampInt(rawLimit, 1, 200, 50)))
      const cursor = stringArg(args, 'cursor')
      if (cursor !== '') cliArgs.push('--cursor', cursor)
      const { data } = await runOptionalVaultCli(rt, exec, cliArgs, 'agentero feed list')
      return data
    },
  })

  rt.register({
    name: 'agentero_feed_add',
    description: 'Subscribe to an RSS, Atom, or JSON feed URL via `agentero feed add`. Works without a configured vault.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'Feed URL (e.g. https://export.arxiv.org/rss/cs.CL).' },
        title: { type: 'string', description: 'Optional display title for the subscription.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const url = stringArg(args, 'url')
      if (url === '') throw new Error('url is required')
      const cliArgs = ['feed', 'add']
      const title = stringArg(args, 'title')
      if (title !== '') cliArgs.push('--title', title)
      cliArgs.push('--', url)
      const { data } = await runOptionalVaultCli(rt, exec, cliArgs, 'agentero feed add', { timeoutMs: TOOL_NETWORK_MS })
      return data
    },
  })

  rt.register({
    name: 'agentero_feed_refresh',
    description: 'Refresh subscribed feeds via `agentero feed refresh`. Works without a configured vault.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        feed: { type: 'string', description: 'Optional subscription ID to refresh.' },
        stale: { type: 'boolean', description: 'When true, refresh only stale subscriptions.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const cliArgs = ['feed', 'refresh']
      const feed = stringArg(args, 'feed')
      if (feed !== '') cliArgs.push('--feed', feed)
      if (boolArg(args, 'stale', false)) cliArgs.push('--stale')
      const { data } = await runOptionalVaultCli(rt, exec, cliArgs, 'agentero feed refresh', { timeoutMs: TOOL_NETWORK_MS })
      return data
    },
  })

  rt.register({
    name: 'agentero_feed_items',
    description: 'List and filter entries across subscribed feeds via `agentero feed item list`. Works without a configured vault.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        feed: { type: 'string', description: 'Optional subscription ID filter.' },
        state: { type: 'string', enum: [...FEED_STATES], description: 'Optional reading state filter: read or unread.' },
        kind: { type: 'string', enum: [...FEED_KINDS], description: 'Optional item kind filter: paper or other.' },
        full: { type: 'boolean', description: 'When true, include full entry content.' },
        limit: { type: 'number', description: 'Maximum entries to return (1..200, default 50).' },
        cursor: { type: 'string', description: 'Optional pagination cursor.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const cliArgs = ['feed', 'item', 'list']
      const feed = stringArg(args, 'feed')
      if (feed !== '') cliArgs.push('--feed', feed)
      const state = enumArg(args, 'state', FEED_STATES)
      if (state !== undefined) cliArgs.push('--state', state)
      const kind = enumArg(args, 'kind', FEED_KINDS)
      if (kind !== undefined) cliArgs.push('--kind', kind)
      if (boolArg(args, 'full', false)) cliArgs.push('--full')
      const rawLimit = numberArg(args, 'limit')
      if (rawLimit !== undefined) cliArgs.push('--limit', String(clampInt(rawLimit, 1, 200, 50)))
      const cursor = stringArg(args, 'cursor')
      if (cursor !== '') cliArgs.push('--cursor', cursor)
      const { data } = await runOptionalVaultCli(rt, exec, cliArgs, 'agentero feed item list')
      return data
    },
  })

  rt.register({
    name: 'agentero_feed_mark',
    description: 'Mark a feed entry as read or unread via `agentero feed item mark`. Works without a configured vault.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'state'],
      properties: {
        id: { type: 'string', description: 'Feed entry ID from agentero_feed_items.' },
        state: { type: 'string', enum: [...FEED_STATES], description: 'Target reading state: read or unread.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const id = stringArg(args, 'id')
      if (id === '') throw new Error('id is required')
      const state = enumArg(args, 'state', FEED_STATES)
      if (state === undefined) throw new Error('state is required')
      const { data } = await runOptionalVaultCli(
        rt,
        exec,
        ['feed', 'item', 'mark', '--', id, state],
        'agentero feed item mark',
      )
      return data
    },
  })

  // ── Vault Diagnostics & Translate ────────────────────────────────────────
  rt.register({
    name: 'agentero_vault_info',
    description: 'Inspect the active Agentero vault (id, path, name, current, catalog_state, paper_count) via `agentero vault info`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(_args, exec) {
      const { data } = await runVaultCli(rt, exec, ['vault', 'info'], 'agentero vault info')
      return data
    },
  })

  rt.register({
    name: 'agentero_vault_check',
    description: 'Check the vault for catalog, link, alias, or annotation integrity issues via `agentero vault check`. Returns `{ ok, findings }` even when issues are found.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        areas: {
          type: 'array',
          items: { type: 'string', enum: [...VAULT_CHECK_AREAS] },
          description: 'Optional diagnostic areas: catalog, links, aliases, annotations.',
        },
        under: { type: 'string', description: 'Optional vault-relative path restriction (requires areas=["links"] or omitted).' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await rt.effectiveSettings(exec)
      const areas = stringsArg(args, 'areas')
      for (const a of areas) {
        if (!(VAULT_CHECK_AREAS as readonly string[]).includes(a)) {
          throw new Error(`area must be one of: ${VAULT_CHECK_AREAS.join(', ')}`)
        }
      }
      const under = stringArg(args, 'under') || undefined
      const res = await checkVault(active, {
        ...(areas.length > 0 ? { area: areas as VaultCheckArea[] } : {}),
        ...(under !== undefined ? { under } : {}),
        signal: exec?.signal,
      }, rt.children)
      if (res.status !== 200) throw new Error(res.error)
      return res.payload
    },
  })

  rt.register({
    name: 'agentero_vault_repair',
    description: 'Preview (default dry-run) or apply a vault repair for aliases, annotations, or duplicate-records via `agentero vault repair`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['area'],
      properties: {
        area: {
          type: 'string',
          enum: [...VAULT_REPAIR_AREAS],
          description: 'Repair area: aliases, annotations, or duplicate-records.',
        },
        apply: {
          type: 'boolean',
          description: 'When true, apply the repair. Defaults to false (dry-run preview).',
        },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const active = await rt.effectiveSettings(exec)
      const area = enumArg(args, 'area', VAULT_REPAIR_AREAS)
      if (area === undefined) throw new Error('area is required')
      const apply = boolArg(args, 'apply', false)
      const res = await repairVault(active, {
        area,
        apply,
        signal: exec?.signal,
      }, rt.children)
      if (res.status !== 200) throw new Error(res.error)
      return res.payload
    },
  })

  rt.register({
    name: 'agentero_translate',
    description: 'Translate text using the configured DSH/Agentero translation provider (with cache), falling back to `agentero translate` when host translation is unavailable.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'UTF-8 text to translate.' },
        to: { type: 'string', description: 'Optional target language code (e.g. zh-CN, en). Defaults to configured target language or zh-CN.' },
        from: { type: 'string', description: 'Optional source language code (default auto).' },
        noCache: { type: 'boolean', description: 'When true, bypass the translation cache.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const text = rawStringArg(args, 'text')
      if (text === undefined || text.trim() === '') throw new Error('text is required')
      const to = stringArg(args, 'to') || undefined
      const from = stringArg(args, 'from') || undefined
      const noCache = boolArg(args, 'noCache', false)

      if (rt.translate !== undefined) {
        return rt.translate(text, {
          ...(to !== undefined ? { to } : {}),
          ...(from !== undefined ? { from } : {}),
          noCache,
        }, exec)
      }

      const cliArgs = ['translate', '--to', to ?? 'zh-CN']
      if (from !== undefined) cliArgs.push('--from', from)
      cliArgs.push('--input', '-')
      const { data } = await runOptionalVaultCli(rt, exec, cliArgs, 'agentero translate', {
        timeoutMs: TOOL_NETWORK_MS,
        stdin: text,
      })
      return data
    },
  })
}
