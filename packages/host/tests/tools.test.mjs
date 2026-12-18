import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { registerAgenteroTools, registerTools } from '../lib/tools.js'

const EXPECTED_TOOLS = [
  // Existing 11 (upgraded)
  'agentero_list_papers',
  'agentero_import_paper',
  'agentero_export_citations',
  'agentero_list_paper_notes',
  'agentero_read_note',
  'agentero_write_note',
  'agentero_search_notes',
  'agentero_discover_arxiv',
  'agentero_search',
  'agentero_read_paper',
  'agentero_paper_annotations',
  // Paper Discovery, Metadata & Assets (11)
  'agentero_paper_search',
  'agentero_get_paper',
  'agentero_update_paper',
  'agentero_tag_paper',
  'agentero_paper_relations',
  'agentero_paper_regions',
  'agentero_download_paper',
  'agentero_extract_paper',
  'agentero_analyze_paper',
  'agentero_import_bib',
  'agentero_import_pdf',
  // Paper Notes, Files & Trash (6)
  'agentero_fetch_paper_note',
  'agentero_append_paper_note',
  'agentero_list_files',
  'agentero_move_file',
  'agentero_remove_file',
  'agentero_trash',
  // Annotations Write (3)
  'agentero_add_annotation',
  'agentero_update_annotation',
  'agentero_remove_annotation',
  // Research Tables & DuckDB Analytics (5)
  'agentero_table_query',
  'agentero_table_upsert',
  'agentero_table_patch',
  'agentero_analytics_query',
  'agentero_analytics_export',
  // Feeds (5)
  'agentero_feed_list',
  'agentero_feed_add',
  'agentero_feed_refresh',
  'agentero_feed_items',
  'agentero_feed_mark',
  // Vault Diagnostics & Translate (4)
  'agentero_vault_info',
  'agentero_vault_check',
  'agentero_vault_repair',
  'agentero_translate',
]

function createRegistryCtx() {
  const registered = new Map()
  const ctx = {
    tools: {
      register(def) {
        assert.ok(!registered.has(def.name), `duplicate tool name: ${def.name}`)
        registered.set(def.name, def)
        return () => { registered.delete(def.name) }
      },
    },
  }
  return { ctx, registered }
}

/**
 * Create a stub CLI script that logs every invocation (`args` and `stdin`) to `logFile`
 * and responds with realistic JSON payloads for every Phase 4 command.
 */
async function createRecordingStubCli(dir, behavior = {}) {
  const cliPath = path.join(dir, 'stub-agentero.mjs')
  const logFile = path.join(dir, 'cli-log.json')
  await writeFile(logFile, '[]', 'utf8')

  const script = `#!/usr/bin/env node
import fs from 'node:fs'

const logFile = ${JSON.stringify(logFile)}
const behavior = ${JSON.stringify(behavior)}
const args = process.argv.slice(2)
const stdin = fs.readFileSync(0, 'utf8')
const log = JSON.parse(fs.readFileSync(logFile, 'utf8'))
log.push({ args, stdin })
fs.writeFileSync(logFile, JSON.stringify(log, null, 2))

const rest = []
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--vault') { i += 1; continue }
  if (args[i] === '--json' || args[i] === '--no-input' || args[i] === '--quiet') continue
  rest.push(args[i])
}

if (rest[0] === '--version' || rest[0] === '-V') {
  console.log('agentero 0.20.5')
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'search' && rest.includes('--help')) {
  console.log('Usage: agentero paper search [OPTIONS] <query>\\n  --scope <scope>\\n  --limit <limit>')
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'export' && rest.includes('--help')) {
  console.log('Usage: agentero paper export [OPTIONS]\\n  --format <format>\\n  --style <style>\\n  --paper <paper>\\n  --folder <folder>\\n  --flat\\n  --tag <tag>\\n  --output <output>')
  process.exit(0)
}
if (rest[0] === 'search' && behavior.failSearch) {
  console.error(JSON.stringify({ error: { code: 'search_failed', message: 'search index unavailable' } }))
  process.exit(1)
}
if (rest[0] === 'vault' && rest[1] === 'check' && behavior.doctorIssues) {
  console.error(JSON.stringify({
    error: {
      code: 'doctor_issues',
      message: 'found 2 vault issues',
      details: {
        findings: [
          { area: 'links', severity: 'warning', path: 'notes/a.md', message: 'broken wikilink' },
          { area: 'catalog', severity: 'error', path: 'papers/orphan', message: 'missing record' },
        ],
      },
    },
  }))
  process.exit(1)
}
if (rest[0] === 'paper' && rest[1] === 'list') {
  console.log(JSON.stringify({
    items: [
      { id: 'p1', path: 'papers/nlp/p1', title: 'Attention Paper', tags: ['NLP'], state: 'read', revision: 'r1' },
      { id: 'p2', path: 'papers/cv/p2', title: 'Vision Paper', tags: ['CV'], state: 'unread', revision: 'r2' },
    ],
    next_cursor: null,
  }))
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'tag' && rest[2] === 'list') {
  console.log(JSON.stringify({ items: [{ name: 'NLP', color: 'blue', count: 1 }], next_cursor: null }))
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'get') {
  const ref = rest[rest.length - 1]
  console.log(JSON.stringify({
    id: ref.replace(/^papers\\//, ''),
    path: ref.startsWith('papers/') ? ref : 'papers/' + ref,
    title: 'Paper ' + ref,
    authors: ['Alice'],
    date: '2025-01',
    venue: 'ICLR',
    doi: '',
    arxiv: '2501.00001',
    status: 'active',
    state: 'read',
    tags: ['NLP'],
    abstract: 'Abstract',
    revision: 'r1',
  }))
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'download') {
  console.log(JSON.stringify({
    paper: 'papers/nlp/p1',
    assets: [
      { id: 'pdf', outcome: 'available' },
      { id: 'tex', outcome: 'unavailable', message: 'No arXiv TeX source found', lines: ['tex unavailable — No arXiv TeX source found'] },
    ],
    lines: ['pdf  available', 'tex  unavailable — No arXiv TeX source found'],
  }))
  process.exit(0)
}
if (rest[0] === 'annotation' && rest[1] === 'list') {
  console.log(JSON.stringify({
    items: [
      { id: 'ann-1', kind: 'region', page: 3, quote: 'Fig. 1', comment: 'Region crop' },
      { id: 'ann-2', kind: 'highlight', page: 3, quote: 'attention', comment: 'Key phrase' },
    ],
    next_cursor: 'cur-2',
  }))
  process.exit(0)
}
if (rest[0] === 'search') {
  console.log(JSON.stringify({
    items: [
      { path: 'notes/idea.md', title: 'Idea Note', snippet: 'Matched keyword in idea note' },
    ],
    next_cursor: 'note-cur-2',
  }))
  process.exit(0)
}
if (rest[0] === 'translate') {
  console.log(JSON.stringify({ text: '已翻译:' + stdin.trim(), from: 'en', to: 'zh-CN' }))
  process.exit(0)
}
if (rest[0] === 'vault' && rest[1] === 'info') {
  console.log(JSON.stringify({ id: 'v1', path: '/tmp/v', name: 'demo', current: true, catalog_state: 'ready', paper_count: 2 }))
  process.exit(0)
}
if (rest[0] === 'vault' && rest[1] === 'repair') {
  console.log(JSON.stringify({ applied: rest.includes('--apply'), items: [{ path: 'notes/a.md', action: 'fix' }] }))
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'export') {
  console.log(JSON.stringify({ content: '@article{p1, title={Attention}}', count: 1 }))
  process.exit(0)
}

console.log(JSON.stringify({ ok: true, cmd: rest, stdin }))
`

  await writeFile(cliPath, script, 'utf8')
  await chmod(cliPath, 0o755)
  const readLog = async () => JSON.parse(await readFile(logFile, 'utf8'))
  const clearLog = async () => { await writeFile(logFile, '[]', 'utf8') }
  return { cliPath, readLog, clearLog }
}

test('registers all 45 tools with unique names, valid JSON schemas, alias export, and clean disposal', () => {
  assert.equal(registerAgenteroTools, registerTools)
  const { ctx, registered } = createRegistryCtx()
  const dispose = registerAgenteroTools(ctx, { vault: '/tmp/vault', agenteroBin: 'agentero' }, new Set())

  assert.equal(registered.size, EXPECTED_TOOLS.length)
  assert.equal(registered.size, 45)
  for (const name of EXPECTED_TOOLS) {
    assert.ok(registered.has(name), `missing expected tool: ${name}`)
    const def = registered.get(name)
    assert.equal(typeof def.description, 'string')
    assert.ok(def.description.trim().length > 10, `tool ${name} needs a clear description`)
    assert.equal(def.parameters.type, 'object', `tool ${name} schema must be object`)
    assert.equal(def.parameters.additionalProperties, false, `tool ${name} must disallow additionalProperties`)
    assert.equal(typeof def.parameters.properties, 'object')
    if (Array.isArray(def.parameters.required)) {
      for (const reqKey of def.parameters.required) {
        assert.ok(
          Object.hasOwn(def.parameters.properties, reqKey),
          `tool ${name} required key ${reqKey} missing from properties`,
        )
      }
    }
    assert.equal(typeof def.execute, 'function')
    assert.equal(typeof def.output.render, 'function')
  }

  dispose()
  assert.equal(registered.size, 0)
})

test('upgraded core tools: list filters, import --into, read --lines, write_note revision, search_notes CLI+fallback, unified annotations, and discover options', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-tools-core-'))
  try {
    const vault = path.join(dir, 'vault')
    await mkdir(path.join(vault, '.agentero'), { recursive: true })
    await mkdir(path.join(vault, 'notes'), { recursive: true })
    await mkdir(path.join(vault, 'papers', 'nlp', 'p1', 'marks'), { recursive: true })
    await writeFile(path.join(vault, 'notes', 'local.md'), '# Local Note\n\nContains quantum catalysis details.\n', 'utf8')
    await writeFile(
      path.join(vault, 'papers', 'nlp', 'p1', 'marks', 'm1.json'),
      JSON.stringify({
        id: 'm1',
        kind: 'region',
        page: 2,
        rects: [{ x: 0.1, y: 0.1, w: 0.5, h: 0.2 }],
        note: 'Figure crop',
        quote: 'Fig. 1',
      }),
      'utf8',
    )

    const { cliPath, readLog, clearLog } = await createRecordingStubCli(dir)
    const { ctx, registered } = createRegistryCtx()
    const dispose = registerAgenteroTools(ctx, { vault, agenteroBin: cliPath }, new Set())

    try {
      // 1. agentero_list_papers with tag, state, limit
      const listOut = await registered.get('agentero_list_papers').execute({ tag: 'NLP', state: 'read', limit: 5 })
      assert.equal(listOut.papers.length, 1)
      assert.equal(listOut.papers[0].id, 'p1')
      const listLog = await readLog()
      const paperListCall = listLog.find((c) => c.args.includes('paper') && c.args.includes('list'))
      assert.ok(paperListCall.args.includes('--tag') && paperListCall.args.includes('NLP'))
      assert.ok(paperListCall.args.includes('--state') && paperListCall.args.includes('read'))

      // 2. agentero_import_paper with --into
      await clearLog()
      await registered.get('agentero_import_paper').execute({ text: '1706.03762', into: 'papers/transformers' })
      const impCall = (await readLog())[0]
      assert.deepEqual(impCall.args, [
        '--vault', vault, '--json', '--no-input',
        'paper', 'import', 'id', '--into', 'papers/transformers', '--', '1706.03762',
      ])

      // 3. agentero_read_paper with --lines
      await clearLog()
      await registered.get('agentero_read_paper').execute({ source: 'papers/nlp/p1', lines: '10-30', page: '2' })
      const readCall = (await readLog())[0]
      assert.ok(readCall.args.includes('--lines') && readCall.args.includes('10-30'))
      assert.ok(readCall.args.includes('--page') && readCall.args.includes('2'))
      assert.equal(readCall.args[readCall.args.length - 2], '--')
      assert.equal(readCall.args[readCall.args.length - 1], 'papers/nlp/p1')

      // 4. agentero_discover_arxiv with extended options
      await clearLog()
      await registered.get('agentero_discover_arxiv').execute({
        keyword: 'diffusion',
        categories: ['cs.CV', 'cs.LG'],
        since: '2025-01-01',
        until: '2025-12-31',
        limit: 12,
        rank: 'hybrid',
        includeKnown: true,
      })
      const discCall = (await readLog())[0]
      assert.deepEqual(discCall.args, [
        '--vault', vault, '--json', '--no-input',
        'paper', 'discover',
        '--keyword', 'diffusion',
        '--category', 'cs.CV',
        '--category', 'cs.LG',
        '--since', '2025-01-01',
        '--until', '2025-12-31',
        '--limit', '12',
        '--rank', 'hybrid',
        '--include-known',
      ])

      // 5. agentero_write_note returns { path, revision } enabling sequential write without extra read
      const firstWrite = await registered.get('agentero_write_note').execute({
        path: 'notes/seq.md',
        text: '# First Version\n',
      })
      assert.equal(firstWrite.path, 'notes/seq.md')
      assert.equal(typeof firstWrite.revision, 'string')
      assert.ok(firstWrite.revision.length > 0)

      const secondWrite = await registered.get('agentero_write_note').execute({
        path: 'notes/seq.md',
        revision: firstWrite.revision,
        text: '# Second Version\n',
      })
      assert.equal(secondWrite.path, 'notes/seq.md')
      assert.notEqual(secondWrite.revision, firstWrite.revision)

      // 6. agentero_search_notes uses CLI `search --kind note` first
      await clearLog()
      const searchNotesCli = await registered.get('agentero_search_notes').execute({
        query: 'idea',
        includePaperNotes: false,
        limit: 10,
        cursor: 'c1',
      })
      assert.equal(searchNotesCli.notes.length, 1)
      assert.equal(searchNotesCli.notes[0].path, 'notes/idea.md')
      assert.equal(searchNotesCli.next_cursor, 'note-cur-2')
      const searchNoteCall = (await readLog())[0]
      assert.deepEqual(searchNoteCall.args, [
        '--vault', vault, '--json', '--no-input',
        'search', '--kind', 'note', '--limit', '10', '--in', 'notes', '--cursor', 'c1', '--', 'idea',
      ])

      // 7. agentero_paper_annotations unified schema on fast disk path (`region` -> `visual`)
      const diskAnn = await registered.get('agentero_paper_annotations').execute({
        ref: 'papers/nlp/p1',
        kind: 'region',
      })
      assert.equal(diskAnn.ref, 'papers/nlp/p1')
      assert.equal(diskAnn.paperPath, 'papers/nlp/p1')
      assert.equal(diskAnn.count, 1)
      assert.equal(diskAnn.annotations.length, 1)
      assert.equal(diskAnn.items.length, 1)
      assert.equal(diskAnn.annotations[0].kind, 'visual')
      assert.equal(diskAnn.next_cursor, null)

      // 8. agentero_paper_annotations unified schema on CLI fallback (catalog ID not on disk, or cursor present)
      await clearLog()
      const cliAnn = await registered.get('agentero_paper_annotations').execute({
        ref: 'catalog-only-id',
        page: 3,
        kind: 'region',
        cursor: 'cur-1',
      })
      assert.equal(cliAnn.ref, 'catalog-only-id')
      assert.equal(cliAnn.paperPath, 'catalog-only-id')
      assert.equal(cliAnn.count, 1)
      assert.equal(cliAnn.annotations[0].kind, 'visual')
      assert.equal(cliAnn.items[0].id, 'ann-1')
      assert.equal(cliAnn.next_cursor, 'cur-2')
      const annCall = (await readLog())[0]
      assert.deepEqual(annCall.args, [
        '--vault', vault, '--json', '--no-input',
        'annotation', 'list', '--page', '3', '--kind', 'visual', '--cursor', 'cur-1', '--', 'catalog-only-id',
      ])
    } finally {
      dispose()
    }

    // 9. agentero_search_notes falls back to local FS scan when CLI search fails
    const failStub = await createRecordingStubCli(path.join(dir, 'fail-sub').replace(/fail-sub$/, ''), { failSearch: true })
    const { ctx: ctx2, registered: reg2 } = createRegistryCtx()
    const dispose2 = registerAgenteroTools(ctx2, { vault, agenteroBin: failStub.cliPath }, new Set())
    try {
      const fallbackOut = await reg2.get('agentero_search_notes').execute({
        query: 'quantum catalysis',
        includePaperNotes: false,
      })
      assert.equal(fallbackOut.notes.length, 1)
      assert.equal(fallbackOut.notes[0].path, 'notes/local.md')
      assert.equal(fallbackOut.next_cursor, null)
    } finally {
      dispose2()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('all new CLI-backed tools emit exact flags, stdin, --json-input, reading-log migration, doctor_issues, vault-free calls, translate, and AbortSignal', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-tools-new-'))
  try {
    const vault = path.join(dir, 'vault')
    await mkdir(path.join(vault, '.agentero'), { recursive: true })
    await writeFile(
      path.join(vault, '.agentero', 'dsh-reading-log.json'),
      JSON.stringify({ 'papers/old': '2026-01-01T00:00:00Z' }),
      'utf8',
    )

    const { cliPath, readLog, clearLog } = await createRecordingStubCli(dir, { doctorIssues: true })
    const { ctx, registered } = createRegistryCtx()
    const dispose = registerAgenteroTools(ctx, { vault, agenteroBin: cliPath }, new Set())

    try {
      // Paper get / update / tag / relations / regions / download / extract / analyze / import bib / import pdf
      await clearLog()
      await registered.get('agentero_get_paper').execute({ paper: 'papers/nlp/p1' })
      assert.deepEqual((await readLog())[0].args, ['--vault', vault, '--json', '--no-input', 'paper', 'get', '--', 'papers/nlp/p1'])

      await clearLog()
      await registered.get('agentero_update_paper').execute({
        paper: 'papers/nlp/p1',
        ifRevision: 'r1',
        title: 'New Title',
        authors: ['Alice', 'Bob'],
        state: 'read',
        clear: ['venue'],
        dryRun: true,
      })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'paper', 'update', '--if-revision', 'r1',
        '--title', 'New Title', '--author', 'Alice', '--author', 'Bob',
        '--state', 'read', '--clear', 'venue', '--dry-run',
        '--', 'papers/nlp/p1',
      ])

      await clearLog()
      await registered.get('agentero_tag_paper').execute({ action: 'list', limit: 25, cursor: 'tc1' })
      await registered.get('agentero_tag_paper').execute({ action: 'add', paper: 'papers/nlp/p1', tags: ['survey', 'llm'] })
      await registered.get('agentero_tag_paper').execute({ action: 'remove', paper: 'papers/nlp/p1', tags: ['survey'] })
      await registered.get('agentero_tag_paper').execute({ action: 'set', paper: 'papers/nlp/p1', ifRevision: 'r2', clear: true })
      const tagCalls = await readLog()
      assert.deepEqual(tagCalls[0].args, ['--vault', vault, '--json', '--no-input', 'paper', 'tag', 'list', '--limit', '25', '--cursor', 'tc1'])
      assert.deepEqual(tagCalls[1].args, ['--vault', vault, '--json', '--no-input', 'paper', 'tag', 'add', '--', 'papers/nlp/p1', 'survey', 'llm'])
      assert.deepEqual(tagCalls[2].args, ['--vault', vault, '--json', '--no-input', 'paper', 'tag', 'remove', '--', 'papers/nlp/p1', 'survey'])
      assert.deepEqual(tagCalls[3].args, ['--vault', vault, '--json', '--no-input', 'paper', 'tag', 'set', '--if-revision', 'r2', '--clear', '--', 'papers/nlp/p1'])

      await clearLog()
      await registered.get('agentero_paper_relations').execute({ paper: 'papers/nlp/p1', direction: 'cited-by', localOnly: true, limit: 15, cursor: 'rc1' })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'paper', 'relations', '--direction', 'cited-by', '--local-only', '--limit', '15', '--cursor', 'rc1', '--', 'papers/nlp/p1',
      ])

      await clearLog()
      await registered.get('agentero_paper_regions').execute({ paper: 'papers/nlp/p1', kind: ['figure', 'table'], page: 4, minScore: 0.5, limit: 20 })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'paper', 'regions', '--kind', 'figure', '--kind', 'table', '--page', '4', '--min-score', '0.5', '--limit', '20', '--', 'papers/nlp/p1',
      ])

      await clearLog()
      const dlOut = await registered.get('agentero_download_paper').execute({ paper: 'papers/nlp/p1', asset: ['pdf', 'tex'], refresh: true })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'paper', 'download', '--asset', 'pdf', '--asset', 'tex', '--refresh', '--', 'papers/nlp/p1',
      ])
      assert.deepEqual(dlOut.unavailableReasons, ['No arXiv TeX source found'])
      assert.equal(dlOut.assets[1].message, 'No arXiv TeX source found')

      await clearLog()
      await registered.get('agentero_extract_paper').execute({ paper: 'papers/nlp/p1', refresh: true })
      assert.deepEqual((await readLog())[0].args, ['--vault', vault, '--json', '--no-input', 'paper', 'extract', '--refresh', '--', 'papers/nlp/p1'])

      await clearLog()
      await registered.get('agentero_analyze_paper').execute({ paper: 'papers/nlp/p1', provider: 'mineru', page: '1-3', profile: 'fast', refresh: true })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'paper', 'analyze', '--provider', 'mineru', '--page', '1-3', '--profile', 'fast', '--refresh', '--', 'papers/nlp/p1',
      ])

      await clearLog()
      const bibText = '@article{k2025, title={Sample}}\n'
      await registered.get('agentero_import_bib').execute({ content: bibText, format: 'bibtex', into: 'papers/bib' })
      const bibCall = (await readLog())[0]
      assert.deepEqual(bibCall.args, ['--vault', vault, '--json', '--no-input', 'paper', 'import', 'bib', '--format', 'bibtex', '--into', 'papers/bib', '--', '-'])
      assert.equal(bibCall.stdin, bibText)

      await clearLog()
      await registered.get('agentero_import_pdf').execute({ paths: ['/tmp/a.pdf', '/tmp/b.pdf'], into: 'papers/pdfs', noRecognize: true, analyze: true })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'paper', 'import', 'pdf', '--into', 'papers/pdfs', '--no-recognize', '--analyze', '--', '/tmp/a.pdf', '/tmp/b.pdf',
      ])

      // Paper notes, files, trash (no purge), and reading-log migration on move
      await clearLog()
      await registered.get('agentero_fetch_paper_note').execute({ paper: 'papers/nlp/p1' })
      assert.deepEqual((await readLog())[0].args, ['--vault', vault, '--json', '--no-input', 'paper', 'note', 'fetch', '--', 'papers/nlp/p1'])

      await clearLog()
      await registered.get('agentero_append_paper_note').execute({ paper: 'papers/nlp/p1', content: '## Summary\nGood paper.', requestId: 'req-1' })
      const appendCall = (await readLog())[0]
      assert.deepEqual(appendCall.args, ['--vault', vault, '--json', '--no-input', 'paper', 'note', 'append', '--input', '-', '--request-id', 'req-1', '--', 'papers/nlp/p1'])
      assert.equal(appendCall.stdin, '## Summary\nGood paper.')

      await clearLog()
      await registered.get('agentero_list_files').execute({ path: 'notes', hidden: true, limit: 30, cursor: 'fc1' })
      assert.deepEqual((await readLog())[0].args, ['--vault', vault, '--json', '--no-input', 'file', 'list', '--hidden', '--limit', '30', '--cursor', 'fc1', '--', 'notes'])

      await clearLog()
      await registered.get('agentero_move_file').execute({ source: 'papers/old', destination: 'papers/archive/old' })
      assert.deepEqual((await readLog())[0].args, ['--vault', vault, '--json', '--no-input', 'file', 'move', '--', 'papers/old', 'papers/archive/old'])
      const migratedLog = JSON.parse(await readFile(path.join(vault, '.agentero', 'dsh-reading-log.json'), 'utf8'))
      assert.equal(migratedLog['papers/archive/old'], '2026-01-01T00:00:00Z')
      assert.equal(migratedLog['papers/old'], undefined)

      await clearLog()
      await registered.get('agentero_remove_file').execute({ paths: ['notes/a.md', 'notes/b.md'], dryRun: true })
      assert.deepEqual((await readLog())[0].args, ['--vault', vault, '--json', '--no-input', 'file', 'remove', '--dry-run', '--', 'notes/a.md', 'notes/b.md'])

      await clearLog()
      await registered.get('agentero_trash').execute({ action: 'list', limit: 10 })
      await registered.get('agentero_trash').execute({ action: 'restore', id: 't-42' })
      await assert.rejects(() => registered.get('agentero_trash').execute({ action: 'purge', id: 't-42' }), /action must be one of/)
      const trashCalls = await readLog()
      assert.deepEqual(trashCalls[0].args, ['--vault', vault, '--json', '--no-input', 'file', 'trash', 'list', '--limit', '10'])
      assert.deepEqual(trashCalls[1].args, ['--vault', vault, '--json', '--no-input', 'file', 'trash', 'restore', '--', 't-42'])

      // Annotations write
      await clearLog()
      await assert.rejects(() => registered.get('agentero_add_annotation').execute({ paper: 'papers/nlp/p1' }), /one of cite, quote, or region is required/)
      await registered.get('agentero_add_annotation').execute({
        paper: 'papers/nlp/p1',
        quote: 'batch size',
        page: 8,
        occurrence: 2,
        kind: 'ask',
        question: 'Why 256?',
        markColor: 'blue',
        requestId: 'mark-1',
      })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'annotation', 'add',
        '--quote', 'batch size', '--page', '8', '--occurrence', '2',
        '--kind', 'ask', '--question', 'Why 256?', '--mark-color', 'blue', '--request-id', 'mark-1',
        '--', 'papers/nlp/p1',
      ])

      await clearLog()
      await registered.get('agentero_update_annotation').execute({ paper: 'papers/nlp/p1', id: 'm1', ifRevision: 'r2', comment: 'Checked', markColor: 'green' })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'annotation', 'update', '--if-revision', 'r2', '--comment', 'Checked', '--mark-color', 'green', '--', 'papers/nlp/p1', 'm1',
      ])

      await clearLog()
      await registered.get('agentero_remove_annotation').execute({ paper: 'papers/nlp/p1', id: 'm1', ifRevision: 'r3' })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'annotation', 'remove', '--if-revision', 'r3', '--', 'papers/nlp/p1', 'm1',
      ])

      // Research tables & DuckDB analytics
      await clearLog()
      await registered.get('agentero_table_query').execute({ path: 'data/exp.table.json', field: 'split', equals: '"test"', archived: true, limit: 25 })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'table', 'query', '--field', 'split', '--equals', '"test"', '--archived', '--limit', '25', '--', 'data/exp.table.json',
      ])

      await clearLog()
      const rows = [{ id: 'r1', acc: 0.92 }]
      await registered.get('agentero_table_upsert').execute({ path: 'data/exp.table.json', rows, ifRevision: '4', requestId: 'u1', dryRun: true })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'table', 'upsert', '--json-input', JSON.stringify(rows), '--if-revision', '4', '--request-id', 'u1', '--dry-run', '--', 'data/exp.table.json',
      ])

      await clearLog()
      const cells = [{ row: 'r1', field: 'acc', value: 0.95 }]
      await registered.get('agentero_table_patch').execute({ path: 'data/exp.table.json', cells, ifRevision: '5' })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'table', 'patch', '--json-input', JSON.stringify(cells), '--if-revision', '5', '--', 'data/exp.table.json',
      ])

      await clearLog()
      await registered.get('agentero_analytics_query').execute({ sql: 'SELECT COUNT(*) FROM exp', limit: 100 })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'analytics', 'query', '--limit', '100', '--', 'SELECT COUNT(*) FROM exp',
      ])

      await clearLog()
      await registered.get('agentero_analytics_export').execute({ path: 'data/exp.table.json', dest: 'data/exp.parquet' })
      assert.deepEqual((await readLog())[0].args, [
        '--vault', vault, '--json', '--no-input',
        'analytics', 'export', '--', 'data/exp.table.json', 'data/exp.parquet',
      ])

      // Vault diagnostics (`vault info`, `vault check` with `doctor_issues`, `vault repair` dry-run vs apply)
      await clearLog()
      const vInfo = await registered.get('agentero_vault_info').execute({})
      assert.equal(vInfo.paper_count, 2)
      assert.deepEqual((await readLog())[0].args, ['--vault', vault, '--json', '--no-input', 'vault', 'info'])

      await clearLog()
      const vCheck = await registered.get('agentero_vault_check').execute({ areas: ['links'], under: 'notes' })
      assert.equal(vCheck.ok, false)
      assert.equal(vCheck.findings.length, 2)
      assert.deepEqual((await readLog())[0].args, ['--vault', vault, '--json', '--no-input', 'vault', 'check', '--area', 'links', '--under', 'notes'])

      await clearLog()
      const vRepairPreview = await registered.get('agentero_vault_repair').execute({ area: 'aliases' })
      assert.equal(vRepairPreview.applied, false)
      const vRepairApply = await registered.get('agentero_vault_repair').execute({ area: 'duplicate-records', apply: true })
      assert.equal(vRepairApply.applied, true)
      const repairCalls = await readLog()
      assert.deepEqual(repairCalls[0].args, ['--vault', vault, '--json', '--no-input', 'vault', 'repair', '--dry-run', '--', 'aliases'])
      assert.deepEqual(repairCalls[1].args, ['--vault', vault, '--json', '--no-input', 'vault', 'repair', '--apply', '--', 'duplicate-records'])

      // AbortSignal propagation (pre-aborted signal fails immediately without hanging)
      const ac = new AbortController()
      ac.abort()
      await assert.rejects(
        () => registered.get('agentero_get_paper').execute({ paper: 'papers/nlp/p1' }, { signal: ac.signal }),
        /aborted/i,
      )
      await assert.rejects(
        () => registered.get('agentero_search_notes').execute({ query: 'abc' }, { signal: ac.signal }),
        /aborted/i,
      )
      await assert.rejects(
        () => registered.get('agentero_export_citations').execute({ format: 'bibtex' }, { signal: ac.signal }),
        /aborted/i,
      )
    } finally {
      dispose()
    }

    // Vault-free tools: `agentero_paper_search`, `agentero_feed_*`, and `agentero_translate` (CLI fallback + host translator)
    const { ctx: noVaultCtx, registered: noVaultTools } = createRegistryCtx()
    const disposeNoVault = registerAgenteroTools(noVaultCtx, { vault: '', agenteroBin: cliPath }, new Set())
    try {
      await clearLog()
      await noVaultTools.get('agentero_paper_search').execute({ query: 'attention', scope: 'scholarly', limit: 15 })
      const searchLog = await readLog()
      const psCall = searchLog.find((c) => c.args.includes('paper') && c.args.includes('search') && !c.args.includes('--help'))
      assert.ok(!psCall.args.includes('--vault'), 'vault-free paper search must not pass --vault')
      assert.deepEqual(psCall.args, ['--json', '--no-input', 'paper', 'search', '--scope', 'scholarly', '--limit', '15', '--', 'attention'])

      await clearLog()
      await noVaultTools.get('agentero_feed_list').execute({ limit: 20 })
      await noVaultTools.get('agentero_feed_add').execute({ url: 'https://export.arxiv.org/rss/cs.CL', title: 'arXiv CL' })
      await noVaultTools.get('agentero_feed_refresh').execute({ feed: 'f1', stale: true })
      await noVaultTools.get('agentero_feed_items').execute({ feed: 'f1', state: 'unread', kind: 'paper', full: true, limit: 10 })
      await noVaultTools.get('agentero_feed_mark').execute({ id: 'i3', state: 'read' })
      const feedCalls = await readLog()
      for (const call of feedCalls) {
        assert.ok(!call.args.includes('--vault'), 'vault-free feed calls must not pass --vault')
      }
      assert.deepEqual(feedCalls[0].args, ['--json', '--no-input', 'feed', 'list', '--limit', '20'])
      assert.deepEqual(feedCalls[1].args, ['--json', '--no-input', 'feed', 'add', '--title', 'arXiv CL', '--', 'https://export.arxiv.org/rss/cs.CL'])
      assert.deepEqual(feedCalls[2].args, ['--json', '--no-input', 'feed', 'refresh', '--feed', 'f1', '--stale'])
      assert.deepEqual(feedCalls[3].args, ['--json', '--no-input', 'feed', 'item', 'list', '--feed', 'f1', '--state', 'unread', '--kind', 'paper', '--full', '--limit', '10'])
      assert.deepEqual(feedCalls[4].args, ['--json', '--no-input', 'feed', 'item', 'mark', '--', 'i3', 'read'])

      // agentero_translate CLI fallback (when no host translator is supplied)
      await clearLog()
      const cliTrans = await noVaultTools.get('agentero_translate').execute({ text: 'Hello world', to: 'zh-CN', from: 'en' })
      assert.equal(cliTrans.text, '已翻译:Hello world')
      const transCall = (await readLog())[0]
      assert.deepEqual(transCall.args, ['--json', '--no-input', 'translate', '--to', 'zh-CN', '--from', 'en', '--input', '-'])
      assert.equal(transCall.stdin, 'Hello world')
    } finally {
      disposeNoVault()
    }

    // agentero_translate prefers host-provided translator when wired
    const { ctx: hostTransCtx, registered: hostTransTools } = createRegistryCtx()
    let hostTransCalled = false
    const disposeHostTrans = registerAgenteroTools(
      hostTransCtx,
      { vault: '', agenteroBin: cliPath },
      new Set(),
      undefined,
      {
        async translate(text, opts) {
          hostTransCalled = true
          return { text: `[host:${opts.to ?? 'zh-CN'}] ${text}`, from: opts.from ?? 'auto', to: opts.to ?? 'zh-CN', provider: 'harness', cached: false }
        },
      },
    )
    try {
      const hostRes = await hostTransTools.get('agentero_translate').execute({ text: 'Transformer', to: 'ja', noCache: true })
      assert.equal(hostTransCalled, true)
      assert.equal(hostRes.text, '[host:ja] Transformer')
      assert.equal(hostRes.provider, 'harness')
    } finally {
      disposeHostTrans()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
