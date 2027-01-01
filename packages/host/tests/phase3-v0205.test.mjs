import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  analyzePaperAssets,
  downloadPaperPdf,
  fetchPaperNote,
  getPaperRelations,
  managePaperFolder,
  movePapersToFolder,
  parseDownloadPayload,
  searchOnlinePapers,
} from '../lib/catalog.js'
import { cliStatus, supportsPaperSearch } from '../lib/cli-install.js'
import { collectPages, pagedCommand, runAgentero, runCliJson } from '../lib/cli-run.js'
import { HOST_PACKAGE_VERSION, hostUserAgent, RECOMMENDED_CLI_VERSION } from '../lib/cli-version.js'
import { apply as applyHost } from '../lib/index.js'
import { queryEnrichedPapers, readCatalogSupplements, SUPPORTED_CATALOG_SCHEMA_VERSION } from '../lib/paper-list.js'
import { getPaperReferences } from '../lib/pdf-citations.js'
import {
  migrateReadingLogPaths,
  parsePaperFrontmatter,
  readPaperReadingLog,
  recordPaperReadTimestamp,
  updatePaperFrontmatter,
} from '../lib/venue-metrics.js'

async function writeExecutable(file, body) {
  await writeFile(file, body, 'utf8')
  await chmod(file, 0o755)
  return file
}

test('AbortSignal cancels runAgentero, runCliJson, collectPages, and pagedCommand cleanly without leaking listeners or children', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-abort-'))
  try {
    const markerFile = path.join(dir, 'spawned.txt')
    const slowBin = await writeExecutable(
      path.join(dir, 'slow-cli.mjs'),
      `#!/usr/bin/env node
import fs from 'node:fs'
fs.writeFileSync(${JSON.stringify(markerFile)}, 'spawned')
setTimeout(() => { console.log(JSON.stringify({ ok: true })) }, 10_000)
`,
    )

    // 1. Pre-aborted signal never spawns the binary
    const preAborted = new AbortController()
    preAborted.abort()
    const children = new Set()
    const preRun = await runAgentero(slowBin, [], 5_000, children, undefined, preAborted.signal)
    assert.equal(preRun.aborted, true)
    assert.equal(children.size, 0)
    await assert.rejects(stat(markerFile), { code: 'ENOENT' })

    const preJson = await runCliJson(slowBin, [], 5_000, children, 'slow', undefined, preAborted.signal)
    assert.equal(preJson.ok, false)
    assert.equal(preJson.failure.code, 'aborted')
    assert.equal(preJson.failure.message, 'Command aborted')
    await assert.rejects(stat(markerFile), { code: 'ENOENT' })

    // 2. Mid-flight abort kills child quickly and resolves with code: 'aborted'
    const midCtrl = new AbortController()
    const startedAt = Date.now()
    setTimeout(() => midCtrl.abort(), 80)
    const midJson = await runCliJson(slowBin, [], 10_000, children, 'slow', undefined, midCtrl.signal)
    const elapsed = Date.now() - startedAt
    assert.equal(midJson.ok, false)
    assert.equal(midJson.failure.code, 'aborted')
    assert.ok(elapsed < 4_000, `expected quick abort, got ${elapsed}ms`)
    // Give OS a tick to deliver close event and clear tracked children
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(children.size, 0)

    // 3. collectPages aborts between pages and inserts --cursor BEFORE --
    const pageCtrl = new AbortController()
    const asked = []
    const paged = await collectPages(
      async (args) => {
        asked.push([...args])
        if (asked.length === 2) pageCtrl.abort()
        return { ok: true, raw: '{}', data: { items: [asked.length], next_cursor: `cur.${asked.length}` } }
      },
      ['paper', 'relations', '--limit', '10', '--', 'papers/a'],
      'paper relations',
      () => false,
      pageCtrl.signal,
    )
    assert.equal(paged.ok, false)
    assert.equal(paged.failure.code, 'aborted')
    assert.deepEqual(asked, [
      ['paper', 'relations', '--limit', '10', '--', 'papers/a'],
      ['paper', 'relations', '--limit', '10', '--cursor', 'cur.1', '--', 'papers/a'],
    ])

    // 4. pagedCommand respects pre-aborted signal and preserves extra metadata when not aborted
    const metaBin = await writeExecutable(
      path.join(dir, 'meta-cli.mjs'),
      `#!/usr/bin/env node
console.log(JSON.stringify({ items: [{ title: 'X' }], next_cursor: null, coverage: 'local-cache', cache_state: 'available' }))
`,
    )
    const abortedPaged = await pagedCommand(metaBin, ['paper', 'relations'], 5_000, children, 'rel', preAborted.signal)
    assert.equal(abortedPaged.ok, false)
    assert.equal(abortedPaged.failure.code, 'aborted')

    const okPaged = await pagedCommand(metaBin, ['paper', 'relations'], 5_000, children, 'rel')
    assert.equal(okPaged.ok, true)
    assert.equal(okPaged.data.coverage, 'local-cache')
    assert.equal(okPaged.data.cache_state, 'available')
    assert.equal(okPaged.data.items.length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('supportsPaperSearch probes --scope/--limit, caches by stat stamp, and exposes paperSearch in cliStatus', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-probe-search-'))
  try {
    const countFile = path.join(dir, 'calls.txt')
    const bin = await writeExecutable(
      path.join(dir, 'cli.mjs'),
      `#!/usr/bin/env node
import fs from 'node:fs'
fs.appendFileSync(${JSON.stringify(countFile)}, process.argv.slice(2).join(' ') + '\\n')
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('agentero 0.20.5'); process.exit(0) }
if (a[0] === 'paper' && a[1] === 'export' && a[2] === '--help') { console.log('--folder --style --flat'); process.exit(0) }
if (a[0] === 'paper' && a[1] === 'search' && a[2] === '--help') { console.log('Usage: agentero paper search [OPTIONS] <query>\\n  --scope <scope>\\n  --limit <limit>'); process.exit(0) }
process.exit(2)
`,
    )

    assert.equal(await supportsPaperSearch(bin), true)
    assert.equal(await supportsPaperSearch(bin), true)
    const calls1 = (await readFile(countFile, 'utf8')).trim().split('\n')
    assert.equal(calls1.filter(line => line.startsWith('paper search')).length, 1, 'second probe should hit cache')

    const status = await cliStatus({ agenteroBin: bin })
    assert.equal(status.available, true)
    assert.equal(status.version, '0.20.5')
    assert.equal(status.extendedExport, true)
    assert.equal(status.paperSearch, true)

    // Replace binary content (size + mtime change) to simulate older CLI lacking `paper search`
    await new Promise(resolve => setTimeout(resolve, 20))
    await writeExecutable(
      bin,
      `#!/usr/bin/env node
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('agentero 0.20.3'); process.exit(0) }
if (a[0] === 'paper' && a[1] === 'search') { console.error("error: unrecognized subcommand 'search'"); process.exit(2) }
process.exit(0)
`,
    )
    assert.equal(await supportsPaperSearch(bin), false)
    const oldStatus = await cliStatus({ agenteroBin: bin })
    assert.equal(oldStatus.paperSearch, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('v0.20.5 CLI helpers & HTTP routes: searchOnlinePapers, downloadPaperPdf hints, paper note fetch', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agentero-v0205-api-'))
  const vault = path.join(root, 'vault')
  await mkdir(path.join(vault, '.agentero'), { recursive: true })
  await mkdir(path.join(vault, 'papers', 'alpha'), { recursive: true })
  await mkdir(path.join(vault, 'notes'), { recursive: true })
  await writeFile(path.join(vault, '.agentero', 'catalog.sqlite'), '')

  const logFile = path.join(root, 'argv.jsonl')
  const modeFile = path.join(root, 'mode.json')
  await writeFile(modeFile, JSON.stringify({ searchEnabled: true }))

  const bin = await writeExecutable(
    path.join(root, 'agentero-0205.mjs'),
    `#!/usr/bin/env node
import fs from 'node:fs'
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n')
const mode = JSON.parse(fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8'))
const rest = []
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--vault') { i += 1; continue }
  if (args[i] === '--json' || args[i] === '--no-input') continue
  rest.push(args[i])
}
if (rest[0] === '--version') { console.log('agentero 0.20.5'); process.exit(0) }
if (rest[0] === 'paper' && rest[1] === 'search' && rest.includes('--help')) {
  if (!mode.searchEnabled) { console.error("unrecognized subcommand 'search'"); process.exit(2) }
  console.log('--scope <scope>\\n--limit <limit>')
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'search') {
  const sep = rest.indexOf('--')
  const query = sep >= 0 ? rest[sep + 1] : rest[2]
  const scope = rest.includes('--scope') ? rest[rest.indexOf('--scope') + 1] : 'all'
  const limit = Number(rest.includes('--limit') ? rest[rest.indexOf('--limit') + 1] : '10')
  console.log(JSON.stringify({
    items: [{
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani'],
      year: 2017,
      venue: 'NeurIPS',
      doi: '10.48550/arXiv.1706.03762',
      arxivId: '1706.03762',
      citationCount: 140000,
      identifier: '1706.03762',
      source: 's2',
      echo: { query, scope, limit },
    }],
  }))
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'download') {
  const sep = rest.indexOf('--')
  const ref = sep >= 0 ? rest[sep + 1] : rest[2]
  console.log(JSON.stringify({
    paper: ref,
    assets: [
      { id: 'pdf', outcome: 'unavailable', message: 'paywalled; institution proxy not configured' },
      { id: 'tex', outcome: 'unavailable', message: 'no arXiv source' },
    ],
    lines: [
      'pdf  unavailable — paywalled; institution proxy not configured',
      'tex  unavailable — no arXiv source',
    ],
  }))
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'discover') {
  console.log(JSON.stringify({ items: [{ identifier: '2501.00001', title: 'Discovered', authors: ['A'], args: rest }] }))
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'note' && rest[2] === 'fetch') {
  const sep = rest.indexOf('--')
  const ref = sep >= 0 ? rest[sep + 1] : rest[3]
  console.log(JSON.stringify({ path: ref + '/NOTES.md', revision: 'rev-note-1', bytes: 420 }))
  process.exit(0)
}
console.error(JSON.stringify({ error: { code: 'usage', message: 'unexpected: ' + rest.join(' ') } }))
process.exit(2)
`,
  )

  let registeredRoute
  let cleanupEffect
  const fakeCtx = {
    agents: { get: () => undefined },
    tools: { register: () => () => {} },
    webServer: {
      host: '127.0.0.1',
      register(route) { registeredRoute = route; return () => {} },
    },
    get: () => undefined,
    effect(fn) { cleanupEffect = fn() },
  }
  applyHost(fakeCtx, { followWorkspace: true, vault: '', agenteroBin: bin })
  const server = createServer((req, res) => registeredRoute.handler(req, res))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  try {
    const vaultInfo = await (await fetch(`${base}/agentero/api/vault`, {
      headers: { 'x-agentero-workspace': encodeURIComponent(vault) },
    })).json()
    const headers = {
      'x-agentero-workspace': encodeURIComponent(vault),
      'x-agentero-vault': vaultInfo.scope,
      'content-type': 'application/json',
    }

    // 1. POST /agentero/api/search/online
    const badScope = await fetch(`${base}/agentero/api/search/online`, {
      method: 'POST', headers, body: JSON.stringify({ query: 'attention', scope: 'bogus' }),
    })
    assert.equal(badScope.status, 400)

    const emptyQuery = await fetch(`${base}/agentero/api/search/online`, {
      method: 'POST', headers, body: JSON.stringify({ query: '   ' }),
    })
    assert.equal(emptyQuery.status, 400)

    const searchRes = await fetch(`${base}/agentero/api/search/online`, {
      method: 'POST', headers, body: JSON.stringify({ query: 'attention', scope: 'scholarly', limit: 999 }),
    })
    assert.equal(searchRes.status, 200)
    const searchJson = await searchRes.json()
    assert.equal(searchJson.scope, 'scholarly')
    assert.equal(searchJson.items.length, 1)
    assert.equal(searchJson.items[0].echo.limit, 50) // clamped to 1..50
    assert.equal(searchJson.items[0].source, 's2')

    // 2. POST /agentero/api/papers/download structured failure hints
    const dlRes = await fetch(`${base}/agentero/api/papers/download`, {
      method: 'POST', headers, body: JSON.stringify({ ref: 'papers/alpha', asset: 'pdf' }),
    })
    assert.equal(dlRes.status, 200)
    const dlJson = await dlRes.json()
    assert.equal(dlJson.paper, 'papers/alpha')
    assert.ok(dlJson.unavailableReasons.includes('paywalled; institution proxy not configured'))
    assert.match(dlJson.message, /paywalled/)
    assert.equal(dlJson.summary.unavailable.length, 2)

    // Backwards-compatible legacy payload without message/lines
    const legacyParsed = parseDownloadPayload({ paper: 'papers/legacy', assets: [{ id: 'pdf', outcome: 'unavailable' }] }, 'papers/legacy')
    assert.deepEqual(legacyParsed.summary.unavailableReasons, ['pdf unavailable'])

    // 3. POST /agentero/api/papers/note/fetch
    const noteFetchRes = await fetch(`${base}/agentero/api/papers/note/fetch`, {
      method: 'POST', headers, body: JSON.stringify({ ref: 'papers/alpha' }),
    })
    assert.equal(noteFetchRes.status, 200)
    const noteJson = await noteFetchRes.json()
    assert.equal(noteJson.path, 'papers/alpha/NOTES.md')
    assert.equal(noteJson.revision, 'rev-note-1')

    // Direct helper smoke checks
    const directNote = await fetchPaperNote({ vault, agenteroBin: bin }, 'papers/alpha', new Set())
    assert.equal(directNote.status, 200)
    const directDl = await downloadPaperPdf({ vault, agenteroBin: bin }, 'papers/alpha', new Set())
    assert.equal(directDl.status, 200)

    // Verify retired vault check / repair routes return 404
    const removedCheckRes = await fetch(`${base}/agentero/api/vault/check`, { headers })
    assert.equal(removedCheckRes.status, 404)
    const removedRepairRes = await fetch(`${base}/agentero/api/vault/repair`, {
      method: 'POST', headers, body: JSON.stringify({ area: 'aliases' }),
    })
    assert.equal(removedRepairRes.status, 404)

    // Verify every invoked command passed --no-input
    const loggedArgvs = (await readFile(logFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    for (const argv of loggedArgvs) {
      if (argv.includes('--help') || argv.includes('--version')) continue
      assert.ok(argv.includes('--no-input'), `expected --no-input in ${JSON.stringify(argv)}`)
    }

    // 7. Unsupported CLI (< 0.20.5) returns 501 from searchOnlinePapers
    const oldBin = await writeExecutable(
      path.join(root, 'agentero-0203.mjs'),
      `#!/usr/bin/env node
console.error("unrecognized subcommand 'search'")
process.exit(2)
`,
    )
    const unsupported = await searchOnlinePapers({ vault, agenteroBin: oldBin }, { query: 'attention' }, new Set())
    assert.equal(unsupported.status, 501)
    assert.equal(unsupported.code, 'unsupported')
  } finally {
    cleanupEffect?.()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  }
})

test('paper-list.ts dynamically probes SQLite columns so partial schemas degrade gracefully without losing available columns, and leaves readAt honest', async () => {
  const vault = await mkdtemp(path.join(tmpdir(), 'agentero-sqlite-partial-'))
  try {
    await mkdir(path.join(vault, '.agentero'), { recursive: true })
    await mkdir(path.join(vault, 'papers', 'p1'), { recursive: true })

    // Table intentionally omits many optional columns (`zotero_item_type`, `creators_json`, `custom_props_json`, `pmid`, `volume`, `issue`, etc.)
    const db = new DatabaseSync(path.join(vault, '.agentero', 'catalog.sqlite'))
    db.exec(`
      CREATE TABLE papers (
        path TEXT PRIMARY KEY,
        citation_count INTEGER,
        added_at TEXT,
        updated_at TEXT,
        bibtex_key TEXT
      );
      INSERT INTO papers (path, citation_count, added_at, updated_at, bibtex_key)
      VALUES ('papers/p1', 77, '2026-02-01T00:00:00Z', '2026-06-15T12:00:00Z', 'smith2026partial');
    `)
    db.close()

    const supps = readCatalogSupplements(vault)
    const rowSupp = supps.get('papers/p1')
    assert.ok(rowSupp)
    assert.equal(rowSupp.citationCount, 77)
    assert.equal(rowSupp.addedAt, '2026-02-01T00:00:00Z')
    assert.equal(rowSupp.updatedAt, '2026-06-15T12:00:00Z')
    assert.equal(rowSupp.bibtexKey, 'smith2026partial')

    // Verify queryEnrichedPapers keeps SQLite supplements AND does NOT fake readAt from updated_at when state==='read'!
    const call = async (args) => {
      if (args[0] === 'paper' && args[1] === 'list') {
        return {
          ok: true,
          raw: '{}',
          data: {
            items: [{ id: 'p1', path: 'papers/p1', title: 'Partial Schema Paper', state: 'read', tags: [], revision: 'rev-p1' }],
            next_cursor: null,
          },
        }
      }
      if (args[0] === 'paper' && args[1] === 'get') {
        return {
          ok: true,
          raw: '{}',
          data: { authors: ['Alice'], date: '2026', venue: 'ICML', doi: '', arxiv: '', status: '', abstract: '' },
        }
      }
      return { ok: true, raw: '{}', data: { items: [], next_cursor: null } }
    }

    const enriched = await queryEnrichedPapers(call, vault)
    assert.ok(enriched.ok)
    const row = enriched.rows[0]
    assert.equal(row.citationCount, 77)
    assert.equal(row.addedAt, '2026-02-01T00:00:00Z')
    assert.equal(row.updatedAt, '2026-06-15T12:00:00Z')
    assert.equal(row.readAt, undefined, 'readAt must remain undefined instead of fabricating from updated_at')
    assert.equal(enriched.exportRecords[0].bibtexKey, 'smith2026partial')
  } finally {
    await rm(vault, { recursive: true, force: true })
  }
})

test('readCatalogSupplements checks schema_meta.schema_version and min_compatible_version before querying papers', async () => {
  assert.equal(SUPPORTED_CATALOG_SCHEMA_VERSION, 15)

  const cases = [
    { name: 'no schema_meta table (legacy default 0)', meta: undefined, expectSupp: true },
    { name: 'empty schema_meta table (missing schema_version yields 0)', meta: [], expectSupp: true },
    { name: 'exact supported v15', meta: [['schema_version', '15'], ['min_compatible_version', '15']], expectSupp: true },
    { name: 'newer v16 with min_compatible_version=15', meta: [['schema_version', '16'], ['min_compatible_version', '15']], expectSupp: true },
    { name: 'newer v16 without min_compatible_version', meta: [['schema_version', '16']], expectSupp: false },
    { name: 'newer v17 with min_compatible_version=16', meta: [['schema_version', '17'], ['min_compatible_version', '16']], expectSupp: false },
    { name: 'newer v16 with out-of-range min_compatible_version=0', meta: [['schema_version', '16'], ['min_compatible_version', '0']], expectSupp: false },
    { name: 'newer v16 with out-of-range min_compatible_version=99', meta: [['schema_version', '16'], ['min_compatible_version', '99']], expectSupp: false },
    { name: 'newer v16 with invalid min_compatible_version', meta: [['schema_version', '16'], ['min_compatible_version', 'abc']], expectSupp: false },
    { name: 'invalid schema_version string', meta: [['schema_version', '15abc']], expectSupp: false },
    { name: 'negative schema_version', meta: [['schema_version', '-1']], expectSupp: false },
  ]

  for (const tc of cases) {
    const vault = await mkdtemp(path.join(tmpdir(), 'agentero-sqlite-schema-'))
    try {
      await mkdir(path.join(vault, '.agentero'), { recursive: true })
      const db = new DatabaseSync(path.join(vault, '.agentero', 'catalog.sqlite'))
      db.exec(`
        CREATE TABLE papers (
          path TEXT PRIMARY KEY,
          authors_json TEXT,
          date TEXT,
          publication TEXT,
          doi TEXT,
          arxiv_id TEXT,
          status TEXT,
          abstract TEXT,
          citation_count INTEGER
        );
        INSERT INTO papers (path, authors_json, date, publication, doi, arxiv_id, status, abstract, citation_count)
        VALUES ('papers/p1', '["SQLite Author"]', '2026', 'NeurIPS', '', '', '', 'SQLite abstract', 42);
      `)
      if (tc.meta !== undefined) {
        db.exec('CREATE TABLE schema_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);')
        const insert = db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        for (const [key, value] of tc.meta) insert.run(key, value)
      }
      db.close()

      const supps = readCatalogSupplements(vault)
      assert.equal(supps.has('papers/p1'), tc.expectSupp, tc.name)

      // When incompatible, queryEnrichedPapers must fall back cleanly to CLI `paper get`
      if (!tc.expectSupp) {
        let getCalls = 0
        const call = async (args) => {
          if (args[0] === 'paper' && args[1] === 'list') {
            return {
              ok: true,
              raw: '{}',
              data: {
                items: [{ id: 'p1', path: 'papers/p1', title: 'Fallback Paper', state: 'unread', tags: [], revision: 'rev-1' }],
                next_cursor: null,
              },
            }
          }
          if (args[0] === 'paper' && args[1] === 'get') {
            getCalls += 1
            return {
              ok: true,
              raw: '{}',
              data: { authors: ['CLI Author'], date: '2025', venue: 'ICLR', doi: '', arxiv: '', status: '', abstract: 'CLI abstract' },
            }
          }
          return { ok: true, raw: '{}', data: { items: [], next_cursor: null } }
        }
        const enriched = await queryEnrichedPapers(call, vault)
        assert.ok(enriched.ok, tc.name)
        assert.equal(getCalls, 1, `${tc.name}: expected CLI paper get fallback`)
        assert.deepEqual(enriched.rows[0].authors, ['CLI Author'], tc.name)
        assert.equal(enriched.rows[0].venue, 'ICLR', tc.name)
        assert.equal(enriched.rows[0].citationCount, undefined, tc.name)
      }
    } finally {
      await rm(vault, { recursive: true, force: true })
    }
  }
})

test('updatePaperFrontmatter & analyzePaperAssets handle UTF-8 BOM, preserve nested YAML maps/comments losslessly, and report partial failures accurately', async () => {
  // 1. BOM + nested YAML maps + comments in updatePaperFrontmatter
  const bomDoc = '\ufeff---\n# preserve comment\nnested:\n  level1:\n    items:\n      - alpha\n      - beta\nexisting: keep\n---\nBody text\n'
  const parsedBom = parsePaperFrontmatter(bomDoc)
  assert.equal(parsedBom.hasFrontmatter, true)
  assert.equal(parsedBom.fields.existing, 'keep')
  assert.deepEqual(parsedBom.fields.nested, { level1: { items: ['alpha', 'beta'] } })

  const updatedBom = updatePaperFrontmatter(bomDoc, { customProperties: { score: 9 } })
  assert.ok(!updatedBom.startsWith('\ufeff'), 'BOM should be stripped cleanly')
  assert.ok(updatedBom.includes('# preserve comment'))
  assert.ok(updatedBom.includes('existing: keep'))
  assert.ok(updatedBom.includes('level1:'))
  assert.ok(updatedBom.includes('- alpha'))
  assert.ok(updatedBom.includes('score: 9'))
  assert.ok(updatedBom.endsWith('---\nBody text\n'))

  // 2. analyzePaperAssets preserves nested YAML & comments when paper analyze overwrites PAPER.md, and reports partial layout failure
  const root = await mkdtemp(path.join(tmpdir(), 'agentero-analyze-fm-'))
  try {
    const vault = path.join(root, 'vault')
    const paperDir = path.join(vault, 'papers', 'bom-paper')
    await mkdir(path.join(vault, '.agentero'), { recursive: true })
    await mkdir(paperDir, { recursive: true })
    const paperMd = path.join(paperDir, 'PAPER.md')
    await writeFile(
      paperMd,
      '\ufeff---\n# user note\nmeta:\n  dataset: OC20\n  tags:\n    - catalyst\n    - dft\n---\n',
      'utf8',
    )

    const bin = await writeExecutable(
      path.join(root, 'fake-analyze.mjs'),
      `#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
const args = process.argv.slice(2)
const vault = args[args.indexOf('--vault') + 1]
if (args.includes('analyze')) {
  // Simulate unified CLI overwriting PAPER.md while reporting partial layout failure
  fs.writeFileSync(path.join(vault, 'papers', 'bom-paper', 'PAPER.md'), '# Extracted Body\\n\\nFresh PDF text.\\n', 'utf8')
  console.log(JSON.stringify({
    paper: 'papers/bom-paper',
    partial: true,
    assets: [
      { id: 'body', path: 'papers/bom-paper/PAPER.md', outcome: 'available' },
      { id: 'layout', outcome: 'failed', message: 'MinerU token missing' },
    ],
  }))
  process.exit(0)
}
process.exit(1)
`,
    )

    const res = await analyzePaperAssets({ vault, agenteroBin: bin }, 'papers/bom-paper', false, new Set())
    assert.equal(res.status, 200)
    assert.equal(res.payload.partial, true)
    assert.equal(res.payload.extractError, undefined)
    assert.match(res.payload.analyzeError ?? '', /MinerU token missing/)

    const after = await readFile(paperMd, 'utf8')
    assert.ok(!after.startsWith('\ufeff'))
    assert.ok(after.includes('# user note'))
    assert.ok(after.includes('dataset: OC20'))
    assert.ok(after.includes('- catalyst'))
    assert.ok(after.includes('# Extracted Body'))
    assert.ok(after.includes('Fresh PDF text.'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('migrateReadingLogPaths preserves readAt across movePapersToFolder and managePaperFolder rename', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agentero-readlog-move-'))
  try {
    const vault = path.join(root, 'vault')
    await mkdir(path.join(vault, '.agentero'), { recursive: true })
    await mkdir(path.join(vault, 'papers', 'alpha'), { recursive: true })
    const ts = '2026-11-20T08:30:00.000Z'
    await recordPaperReadTimestamp(vault, 'papers/alpha', true, ts)

    // Direct helper check
    const migratedDirect = await migrateReadingLogPaths(vault, [{ from: 'papers/alpha', to: 'papers/tmp/alpha' }])
    assert.equal(migratedDirect, true)
    assert.deepEqual(await readPaperReadingLog(vault), { 'papers/tmp/alpha': ts })
    await migrateReadingLogPaths(vault, [{ from: 'papers/tmp/alpha', to: 'papers/alpha' }])

    // End-to-end through movePapersToFolder and managePaperFolder('rename')
    const stateFile = path.join(root, 'papers.json')
    await writeFile(stateFile, JSON.stringify([{ id: 'alpha', path: 'papers/alpha', title: 'Alpha', state: 'read', tags: [], revision: 'r1' }]))
    const bin = await writeExecutable(
      path.join(root, 'move-cli.mjs'),
      `#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
const args = process.argv.slice(2)
const vault = args[args.indexOf('--vault') + 1]
const stateFile = ${JSON.stringify(stateFile)}
const papers = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
if (args.includes('paper') && args.includes('list')) {
  console.log(JSON.stringify({ items: papers, next_cursor: null }))
  process.exit(0)
}
if (args.includes('file') && args.includes('move')) {
  const sep = args.indexOf('--')
  const from = args[sep + 1]
  const to = args[sep + 2]
  const src = path.join(vault, ...from.split('/'))
  const dst = path.join(vault, ...to.split('/'))
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  if (fs.existsSync(src)) fs.renameSync(src, dst)
  for (const p of papers) if (p.path === from) p.path = to
  fs.writeFileSync(stateFile, JSON.stringify(papers))
  console.log(JSON.stringify({ changed: true, items: [{ from, to }] }))
  process.exit(0)
}
process.exit(1)
`,
    )

    const settings = { vault, agenteroBin: bin }
    const moved = await movePapersToFolder(settings, { refs: ['papers/alpha'], targetFolder: 'papers/nlp' }, new Set())
    assert.equal(moved.status, 200)
    assert.deepEqual(await readPaperReadingLog(vault), { 'papers/nlp/alpha': ts })

    const renamed = await managePaperFolder(settings, { op: 'rename', path: 'papers/nlp', to: 'papers/llm' }, new Set())
    assert.equal(renamed.status, 200)
    assert.deepEqual(await readPaperReadingLog(vault), { 'papers/llm/alpha': ts })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('relations preserve match_by/coverage/cache_state, skip OpenAlex on warm empty cache, honor 7-day dsh-relations TTL, use real UA version, and extract tier-4 arxivId in pdf-citations', async () => {
  assert.equal(RECOMMENDED_CLI_VERSION, '0.20.5')
  assert.equal(hostUserAgent(), `Agentero-DSH/${HOST_PACKAGE_VERSION} (https://github.com/poco-ai/Agentero)`)
  assert.equal(HOST_PACKAGE_VERSION, JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version)

  const root = await mkdtemp(path.join(tmpdir(), 'agentero-relations-ttl-'))
  try {
    const vault = path.join(root, 'vault')
    await mkdir(path.join(vault, '.agentero'), { recursive: true })
    await mkdir(path.join(vault, 'papers', 'seed'), { recursive: true })
    const modeFile = path.join(root, 'rel-mode.json')
    await writeFile(modeFile, JSON.stringify({ cacheState: 'available', items: [] }))

    const bin = await writeExecutable(
      path.join(root, 'rel-cli.mjs'),
      `#!/usr/bin/env node
import fs from 'node:fs'
const args = process.argv.slice(2)
const mode = JSON.parse(fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8'))
if (args.includes('paper') && args.includes('list')) {
  console.log(JSON.stringify({
    items: [{ id: 'seed', path: 'papers/seed', title: 'Seed Paper', state: 'unread', tags: [], revision: 'r1' }],
    next_cursor: null,
  }))
  process.exit(0)
}
if (args.includes('paper') && args.includes('get')) {
  console.log(JSON.stringify({ authors: ['Alice'], date: '2024', venue: 'NeurIPS', doi: '10.1000/seed', arxiv: '2401.12345', status: '', abstract: '' }))
  process.exit(0)
}
if (args.includes('paper') && args.includes('tag')) {
  console.log(JSON.stringify({ items: [], next_cursor: null }))
  process.exit(0)
}
if (args.includes('paper') && args.includes('relations')) {
  console.log(JSON.stringify({
    items: mode.items,
    next_cursor: null,
    coverage: 'local-cache',
    cache_state: mode.cacheState,
  }))
  process.exit(0)
}
if (args.includes('read')) {
  console.log(JSON.stringify({ text: 'No references section here.', next_cursor: null }))
  process.exit(0)
}
process.exit(1)
`,
    )

    const settings = { vault, agenteroBin: bin }
    let fetchCalls = 0
    let seenUa = ''
    const mockFetch = async (url, init) => {
      fetchCalls += 1
      seenUa = init?.headers?.['user-agent'] ?? ''
      if (String(url).includes('referenced_works') || String(url).includes('openalex_id:')) {
        return new Response(JSON.stringify({
          results: [{
            display_name: 'OpenAlex Ref Paper',
            doi: 'https://doi.org/10.1000/oa-ref',
            publication_year: 2023,
            cited_by_count: 15,
            authorships: [{ author: { display_name: 'Bob' } }],
            primary_location: { source: { display_name: 'ICLR' } },
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        id: 'https://openalex.org/W1',
        referenced_works: ['https://openalex.org/W2'],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    // 1. Warm CLI cache (`cache_state: 'available'`) with 0 items MUST NOT fall back to OpenAlex
    const warmEmpty = await getPaperRelations(settings, 'papers/seed', 'references', new Set(), mockFetch)
    assert.equal(warmEmpty.status, 200)
    assert.equal(fetchCalls, 0, 'OpenAlex must not be queried when CLI cache_state is available')
    assert.equal(warmEmpty.payload.coverage, 'local-cache')
    assert.equal(warmEmpty.payload.cache_state, 'available')
    assert.deepEqual(warmEmpty.payload.items, [])

    // 2. CLI items preserve `match_by`, `coverage`, and `cache_state`, and pdf-citations tier-4 extracts non-DOI arxivId
    await writeFile(modeFile, JSON.stringify({
      cacheState: 'available',
      items: [{ direction: 'references', title: 'ArXiv Only Ref', identifier: '1706.03762', paper: 'papers/seed', match_by: 'arxiv' }],
    }))
    const cliHits = await getPaperRelations(settings, 'papers/seed', 'references', new Set(), mockFetch)
    assert.equal(cliHits.status, 200)
    assert.equal(cliHits.payload.items[0].arxivId, '1706.03762')
    assert.equal(cliHits.payload.items[0].match_by, 'arxiv')
    assert.equal(cliHits.payload.coverage, 'local-cache')
    assert.equal(cliHits.payload.cache_state, 'available')

    const tier4Refs = await getPaperReferences(settings, 'papers/seed', new Set())
    assert.equal(tier4Refs.status, 200)
    assert.equal(tier4Refs.payload.items.length, 1)
    assert.equal(tier4Refs.payload.items[0].arxivId, '1706.03762')
    assert.equal(tier4Refs.payload.items[0].doi, undefined)
    assert.equal(tier4Refs.payload.items[0].inVault, true)

    // 3. Cold CLI cache (`cache_state: 'missing'`) falls back to OpenAlex, writes TTL cache, reuses fresh cache, and expires > 7d cache
    await writeFile(modeFile, JSON.stringify({ cacheState: 'missing', items: [] }))
    const coldHit = await getPaperRelations(settings, 'papers/seed', 'references', new Set(), mockFetch)
    assert.equal(coldHit.status, 200)
    assert.equal(coldHit.payload.items.length, 1)
    assert.equal(coldHit.payload.items[0].title, 'OpenAlex Ref Paper')
    assert.equal(seenUa, hostUserAgent())
    const callsAfterFirst = fetchCalls
    assert.ok(callsAfterFirst >= 2)

    // Fresh cache hit makes 0 additional network calls
    const cachedHit = await getPaperRelations(settings, 'papers/seed', 'references', new Set(), mockFetch)
    assert.equal(cachedHit.status, 200)
    assert.equal(cachedHit.payload.items.length, 1)
    assert.equal(fetchCalls, callsAfterFirst, 'fresh dsh-relations cache should avoid network')

    // Expire the cache file (> 7 days old) and verify it refetches
    const cacheKey = createHash('sha256').update('v1:references:10.1000/seed:2401.12345').digest('hex')
    const cacheFile = path.join(vault, '.agentero', 'cache', 'dsh-relations', `${cacheKey}.json`)
    const expired = JSON.parse(await readFile(cacheFile, 'utf8'))
    expired.cachedAt = Date.now() - (8 * 86_400_000)
    await writeFile(cacheFile, JSON.stringify(expired), 'utf8')
    const oldTime = new Date(Date.now() - (8 * 86_400_000))
    await utimes(cacheFile, oldTime, oldTime)

    const refreshed = await getPaperRelations(settings, 'papers/seed', 'references', new Set(), mockFetch)
    assert.equal(refreshed.status, 200)
    assert.ok(fetchCalls > callsAfterFirst, 'expired dsh-relations cache must refetch from OpenAlex')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
