import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { updatePaperWithCall } from '../lib/catalog.js'
import { cliStatus, supportsPaperProperty } from '../lib/cli-install.js'
import { queryEnrichedPapers } from '../lib/paper-list.js'
import {
  readSyncedPropertiesSchema,
  saveSyncedPropertiesSchema,
} from '../lib/paper-properties.js'
import { registerAgenteroTools } from '../lib/tools.js'

async function writeExecutable(file, body) {
  await writeFile(file, body, 'utf8')
  await chmod(file, 0o755)
  return file
}

function createRegistryCtx() {
  const registered = new Map()
  const ctx = {
    tools: {
      register(def) {
        registered.set(def.name, def)
        return () => { registered.delete(def.name) }
      },
    },
  }
  return { ctx, registered }
}

test('supportsPaperProperty probes paper property set --help, caches by stat stamp, and exposes paperProperty in cliStatus', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-prop-probe-'))
  try {
    const countFile = path.join(dir, 'calls.txt')
    const bin = await writeExecutable(
      path.join(dir, 'cli.mjs'),
      `#!/usr/bin/env node
import fs from 'node:fs'
fs.appendFileSync(${JSON.stringify(countFile)}, process.argv.slice(2).join(' ') + '\\n')
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('agentero 0.22.0'); process.exit(0) }
if (a[0] === 'paper' && a[1] === 'export' && a[2] === '--help') { console.log('--folder --style --flat'); process.exit(0) }
if (a[0] === 'paper' && a[1] === 'search' && a[2] === '--help') { console.log('--scope --limit'); process.exit(0) }
if (a[0] === 'paper' && a[1] === 'property' && a[2] === 'set' && a[3] === '--help') {
  console.log('Usage: agentero paper property set [OPTIONS] <paper> <property> [value]\\n  --create-option\\n  --clear\\n  --if-revision <rev>\\n  --request-id <key>')
  process.exit(0)
}
process.exit(2)
`,
    )

    assert.equal(await supportsPaperProperty(bin), true)
    assert.equal(await supportsPaperProperty(bin), true)
    const calls = (await readFile(countFile, 'utf8')).trim().split('\n')
    assert.equal(calls.filter(line => line.startsWith('paper property set')).length, 1, 'second probe should hit cache')

    const status = await cliStatus({ agenteroBin: bin })
    assert.equal(status.available, true)
    assert.equal(status.version, '0.22.0')
    assert.equal(status.paperProperty, true)

    // Replace binary to simulate older CLI (<0.22.0) without `paper property`
    await new Promise(resolve => setTimeout(resolve, 20))
    await writeExecutable(
      bin,
      `#!/usr/bin/env node
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('agentero 0.20.5'); process.exit(0) }
if (a[0] === 'paper' && a[1] === 'property') { console.error("error: unrecognized subcommand 'property'"); process.exit(2) }
process.exit(0)
`,
    )
    assert.equal(await supportsPaperProperty(bin), false)
    const oldStatus = await cliStatus({ agenteroBin: bin })
    assert.equal(oldStatus.paperProperty, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('agentero_paper_property_* tools forward exact CLI flags, positionals, --if-revision, --request-id, and gate unsupported CLIs', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-prop-tools-'))
  try {
    const logFile = path.join(dir, 'log.json')
    await writeFile(logFile, '[]', 'utf8')
    const bin = await writeExecutable(
      path.join(dir, 'cli.mjs'),
      `#!/usr/bin/env node
import fs from 'node:fs'
const args = process.argv.slice(2)
const log = JSON.parse(fs.readFileSync(${JSON.stringify(logFile)}, 'utf8'))
log.push(args)
fs.writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(log))
const rest = []
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--vault') { i += 1; continue }
  if (args[i] === '--json' || args[i] === '--no-input') continue
  rest.push(args[i])
}
if (rest[0] === 'paper' && rest[1] === 'property' && rest[2] === 'set' && rest.includes('--help')) {
  console.log('--create-option --clear --if-revision --request-id')
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'property' && rest[2] === 'list') {
  console.log(JSON.stringify({ items: [{ id: 'prop_dir', name: 'Direction', type: 'select', order_index: 0, options: [{ id: 'opt_1', name: 'Planning', color: 'blue' }], value: 'opt_1' }] }))
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'property' && rest[2] === 'create') {
  console.log(JSON.stringify({ id: 'prop_new', name: rest[rest.length - 1], type: 'select', order_index: 1, options: [{ id: 'o1', name: 'RL', color: null }] }))
  process.exit(0)
}
if (rest[0] === 'paper' && rest[1] === 'property' && rest[2] === 'set') {
  console.log(JSON.stringify({ paper: 'papers/saycan', property_id: 'prop_dir', property_name: 'Direction', type: 'select', value: 'opt_2', value_label: 'Benchmark', revision: 'r9' }))
  process.exit(0)
}
process.exit(2)
`,
    )

    const { ctx, registered } = createRegistryCtx()
    registerAgenteroTools(ctx, { vault: path.join(dir, 'vault'), agenteroBin: bin }, new Set())

    const listTool = registered.get('agentero_paper_property_list')
    const createTool = registered.get('agentero_paper_property_create')
    const setTool = registered.get('agentero_paper_property_set')

    await listTool.execute({ paper: 'papers/saycan' })
    await createTool.execute({ name: 'Direction', type: 'select', options: ['Planning', 'Benchmark'], requestId: 'req-create-1' })
    await assert.rejects(() => createTool.execute({ name: 'Notes', type: 'text', options: ['bad'] }), /only supported for select/)

    await setTool.execute({
      paper: 'papers/saycan',
      property: 'Direction',
      value: 'LM Planning',
      createOption: true,
      ifRevision: 'r4',
      requestId: 'req-set-1',
    })
    await setTool.execute({
      paper: 'papers/saycan',
      property: 'Direction',
      clear: true,
      ifRevision: 'r9',
      requestId: 'req-clear-1',
    })
    await assert.rejects(() => setTool.execute({ paper: 'papers/saycan', property: 'Direction', value: 'X', clear: true }), /Cannot pass value and clear together/)
    await assert.rejects(() => setTool.execute({ paper: 'papers/saycan', property: 'Direction' }), /value or clear=true/)

    const logged = JSON.parse(await readFile(logFile, 'utf8')).filter(a => !a.includes('--help'))
    assert.deepEqual(logged, [
      ['--vault', path.join(dir, 'vault'), '--json', '--no-input', 'paper', 'property', 'list', '--paper', 'papers/saycan'],
      ['--vault', path.join(dir, 'vault'), '--json', '--no-input', 'paper', 'property', 'create', '--type', 'select', '--options', 'Planning', '--options', 'Benchmark', '--request-id', 'req-create-1', '--', 'Direction'],
      ['--vault', path.join(dir, 'vault'), '--json', '--no-input', 'paper', 'property', 'set', '--create-option', '--if-revision', 'r4', '--request-id', 'req-set-1', '--', 'papers/saycan', 'Direction', 'LM Planning'],
      ['--vault', path.join(dir, 'vault'), '--json', '--no-input', 'paper', 'property', 'set', '--clear', '--if-revision', 'r9', '--request-id', 'req-clear-1', '--', 'papers/saycan', 'Direction'],
    ])

    // Older CLI without `paper property` fails clearly instead of silently falling back
    const oldBin = await writeExecutable(
      path.join(dir, 'old-cli.mjs'),
      `#!/usr/bin/env node\nprocess.exit(2)\n`,
    )
    const oldCtx = createRegistryCtx()
    registerAgenteroTools(oldCtx.ctx, { vault: path.join(dir, 'vault'), agenteroBin: oldBin }, new Set())
    await assert.rejects(
      () => oldCtx.registered.get('agentero_paper_property_list').execute({}),
      /not supported by this CLI version/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('readSyncedPropertiesSchema / saveSyncedPropertiesSchema merge CLI and local properties without destroying legacy data', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-prop-schema-'))
  try {
    const vault = path.join(dir, 'vault')
    await mkdir(path.join(vault, '.agentero'), { recursive: true })
    const legacyFile = path.join(vault, '.agentero', 'dsh-custom-properties.json')
    await writeFile(legacyFile, JSON.stringify({
      properties: [
        { id: 'rating', name: 'Rating', type: 'number' },
        { id: 'direction', name: 'Direction', type: 'select', options: ['Old'] },
      ],
    }, null, 2), 'utf8')

    const calls = []
    const call = async (args) => {
      calls.push([...args])
      if (args[2] === 'list') {
        return {
          ok: true,
          raw: '{}',
          data: {
            items: [
              { id: 'prop_dir', name: 'Direction', type: 'select', options: [{ id: 'opt_1', name: 'Planning', color: 'blue' }], value: null },
            ],
          },
        }
      }
      if (args[2] === 'create') {
        return {
          ok: true,
          raw: '{}',
          data: { id: 'prop_topic', name: args[args.length - 1], type: 'text', options: [], order_index: 1 },
        }
      }
      return { ok: false, failure: { code: 'unexpected', message: 'unexpected' } }
    }

    // CLI mode: CLI wins on duplicate name "Direction", legacy "Rating" retained as source:'local'
    const readCli = await readSyncedPropertiesSchema(call, vault, true)
    assert.equal(readCli.mode, 'cli')
    assert.deepEqual(readCli.properties, [
      { id: 'prop_dir', name: 'Direction', type: 'select', options: ['Planning'], source: 'cli' },
      { id: 'rating', name: 'Rating', type: 'number', source: 'local' },
    ])

    // Save: new `text` property goes through `paper property create` with requestId; legacy file untouched
    const saved = await saveSyncedPropertiesSchema(call, vault, true, {
      requestId: 'req-schema-1',
      properties: [
        { id: 'prop_dir', name: 'Direction', type: 'select', options: ['Planning'], source: 'cli' },
        { id: 'rating', name: 'Rating', type: 'number', source: 'local' },
        { id: 'topic', name: 'Topic', type: 'text' },
      ],
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.payload.mode, 'cli')
    assert.deepEqual(calls.find(c => c[2] === 'create'), [
      'paper', 'property', 'create', '--type', 'text', '--request-id', 'req-schema-1', '--', 'Topic',
    ])
    assert.ok(saved.payload.properties.some(p => p.id === 'prop_topic' && p.source === 'cli'))
    assert.ok(saved.payload.properties.some(p => p.id === 'rating' && p.source === 'local'))

    // Legacy file still contains original entries (non-destructive)
    const legacyAfter = JSON.parse(await readFile(legacyFile, 'utf8'))
    assert.equal(legacyAfter.properties.length, 2)

    // Older CLI fallback mode: reads/writes dsh-custom-properties.json directly
    const legacyRead = await readSyncedPropertiesSchema(call, vault, false)
    assert.equal(legacyRead.mode, 'legacy')
    assert.equal(legacyRead.properties.length, 2)
    assert.ok(legacyRead.properties.every(p => p.source === 'local'))

    const legacySave = await saveSyncedPropertiesSchema(call, vault, false, {
      properties: [
        ...legacyRead.properties,
        { id: 'code_url', name: 'Code URL', type: 'url' },
      ],
    })
    assert.equal(legacySave.status, 200)
    assert.equal(legacySave.payload.mode, 'legacy')
    assert.equal((JSON.parse(await readFile(legacyFile, 'utf8'))).properties.length, 3)

    // New vault with no legacy file and CLI mode: creating a select property does NOT create dsh-custom-properties.json
    const freshVault = path.join(dir, 'fresh-vault')
    await mkdir(path.join(freshVault, '.agentero'), { recursive: true })
    const freshSaved = await saveSyncedPropertiesSchema(call, freshVault, true, {
      properties: [{ id: 'stage', name: 'Stage', type: 'select', options: ['Draft'] }],
    })
    assert.equal(freshSaved.status, 200)
    await assert.rejects(stat(path.join(freshVault, '.agentero', 'dsh-custom-properties.json')), { code: 'ENOENT' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('updatePaperWithCall routes shared properties via paper property set, chains revisions, maps 409 conflicts, and preserves PAPER.md', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-prop-update-'))
  try {
    const vault = path.join(dir, 'vault')
    const paperDir = path.join(vault, 'papers', 'p1')
    await mkdir(paperDir, { recursive: true })
    const paperMdPath = path.join(paperDir, 'PAPER.md')
    const originalPaperMd = '---\ntitle: Test\nkeepMe: yes\nrating: 8\n---\n\nBody text.\n'
    await writeFile(paperMdPath, originalPaperMd, 'utf8')

    const calls = []
    let simulateConflict = false
    const call = async (args) => {
      calls.push([...args])
      if (args[0] === 'paper' && args[1] === 'update') {
        return { ok: true, raw: '{}', data: { id: 'p1', path: 'papers/p1', revision: 'rev-after-update' } }
      }
      if (args[0] === 'paper' && args[1] === 'property' && args[2] === 'list') {
        return {
          ok: true,
          raw: '{}',
          data: {
            items: [
              { id: 'prop_dir', name: 'Direction', type: 'select', options: [{ id: 'opt_1', name: 'Planning', color: 'blue' }, { id: 'opt_2', name: 'Benchmark', color: 'green' }], value: 'opt_1' },
              { id: 'prop_note', name: 'Summary', type: 'text', options: [], value: null },
            ],
          },
        }
      }
      if (args[0] === 'paper' && args[1] === 'property' && args[2] === 'set') {
        if (simulateConflict) {
          return { ok: false, failure: { code: 'revision_conflict', message: 'stale revision' } }
        }
        return {
          ok: true,
          raw: '{}',
          data: { paper: 'papers/p1', property_id: 'prop_dir', property_name: 'Direction', type: 'select', value: 'opt_2', value_label: 'Benchmark', revision: 'rev-after-prop' },
        }
      }
      return { ok: false, failure: { code: 'unexpected', message: args.join(' ') } }
    }

    // 1. CLI-only property edit does NOT modify PAPER.md, skips unchanged select value, forwards --if-revision and --request-id
    const res1 = await updatePaperWithCall(call, vault, {
      ref: 'papers/p1',
      revision: 'rev-1',
      requestId: 'req-p1',
      createOption: true,
      customProperties: {
        prop_dir: 'Planning', // unchanged! must be skipped
        prop_note: 'Great read',
      },
    }, { supportsPaperProperty: true })
    assert.equal(res1.status, 200)
    assert.equal(await readFile(paperMdPath, 'utf8'), originalPaperMd, 'PAPER.md must stay untouched for CLI-only property edits')
    assert.deepEqual(
      calls.filter(c => c[2] === 'set'),
      [['paper', 'property', 'set', '--if-revision', 'rev-1', '--request-id', 'req-p1', '--', 'papers/p1', 'prop_note', 'Great read']],
    )

    // 2. Combined paper update + CLI select change + local number change: chains rev-after-update, writes only local key to PAPER.md
    calls.length = 0
    const res2 = await updatePaperWithCall(call, vault, {
      ref: 'papers/p1',
      revision: 'rev-1',
      title: 'Updated Title',
      createOption: true,
      requestId: 'req-p2',
      customProperties: {
        prop_dir: 'Benchmark',
        rating: 10,
      },
    }, { supportsPaperProperty: true })
    assert.equal(res2.status, 200)
    assert.equal(res2.payload.revision, 'rev-after-prop')
    assert.deepEqual(
      calls.filter(c => c[2] === 'set'),
      [['paper', 'property', 'set', '--create-option', '--if-revision', 'rev-after-update', '--request-id', 'req-p2', '--', 'papers/p1', 'prop_dir', 'Benchmark']],
    )
    const updatedMd = await readFile(paperMdPath, 'utf8')
    assert.match(updatedMd, /keepMe:\s*yes/)
    assert.match(updatedMd, /rating:\s*10/)
    assert.doesNotMatch(updatedMd, /prop_dir/)

    // 3. Revision conflict maps to HTTP 409
    simulateConflict = true
    const res3 = await updatePaperWithCall(call, vault, {
      ref: 'papers/p1',
      revision: 'stale-rev',
      customProperties: { prop_dir: 'Benchmark' },
    }, { supportsPaperProperty: true })
    assert.equal(res3.status, 409)

    // 4. Fallback mode writes directly to PAPER.md frontmatter
    simulateConflict = false
    calls.length = 0
    const res4 = await updatePaperWithCall(call, vault, {
      ref: 'papers/p1',
      customProperties: { legacyKey: 'hello' },
    }, { supportsPaperProperty: false })
    assert.equal(res4.status, 200)
    assert.equal(calls.filter(c => c[1] === 'property').length, 0)
    assert.match(await readFile(paperMdPath, 'utf8'), /legacyKey:\s*hello/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('queryEnrichedPapers merges CLI-resolved desktop property values into customProperties while preserving legacy frontmatter', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-prop-list-'))
  try {
    const vault = path.join(dir, 'vault')
    await mkdir(path.join(vault, '.agentero'), { recursive: true })
    await mkdir(path.join(vault, 'papers', 'p1'), { recursive: true })
    await writeFile(
      path.join(vault, 'papers', 'p1', 'PAPER.md'),
      '---\nprop_dir: Stale Frontmatter\nrating: 9\n---\n\nBody\n',
      'utf8',
    )
    const db = new DatabaseSync(path.join(vault, '.agentero', 'catalog.sqlite'))
    db.exec(`
      CREATE TABLE papers (
        path TEXT,
        custom_props_json TEXT,
        authors_json TEXT,
        date TEXT,
        publication TEXT,
        doi TEXT,
        arxiv_id TEXT,
        status TEXT,
        abstract TEXT
      );
      INSERT INTO papers VALUES (
        'papers/p1',
        '{"prop_dir":"opt_2","prop_note":"Synced text"}',
        '["Alice"]',
        '2026-01',
        'ICLR',
        '',
        '',
        'published',
        'Abs'
      );
    `)
    db.close()

    const call = async (args) => {
      if (args[0] === 'paper' && args[1] === 'list') {
        return {
          ok: true,
          raw: '{}',
          data: {
            items: [{ id: 'p1', path: 'papers/p1', title: 'Synced Paper', tags: [], state: 'read', revision: 'r1' }],
            next_cursor: null,
          },
        }
      }
      if (args[0] === 'paper' && args[1] === 'tag' && args[2] === 'list') {
        return { ok: true, raw: '{}', data: { items: [], next_cursor: null } }
      }
      if (args[0] === 'paper' && args[1] === 'property' && args[2] === 'list') {
        return {
          ok: true,
          raw: '{}',
          data: {
            items: [
              { id: 'prop_dir', name: 'Direction', type: 'select', options: [{ id: 'opt_2', name: 'Benchmark', color: 'green' }], value: null },
              { id: 'prop_note', name: 'Note', type: 'text', options: [], value: null },
            ],
          },
        }
      }
      return { ok: false, failure: { code: 'unexpected', message: args.join(' ') } }
    }

    const enriched = await queryEnrichedPapers(call, vault, { supportsPaperProperty: true })
    assert.equal(enriched.ok, true)
    assert.equal(enriched.rows.length, 1)
    assert.deepEqual(enriched.rows[0].customProperties, {
      prop_dir: 'Benchmark',
      prop_note: 'Synced text',
      rating: 9,
    })

    // Fallback mode keeps frontmatter values intact without calling `paper property list`
    let propListCalled = false
    const fallbackCall = async (args) => {
      if (args[1] === 'property') { propListCalled = true; return { ok: false, failure: { code: 'err', message: 'nope' } } }
      return call(args)
    }
    const fallback = await queryEnrichedPapers(fallbackCall, vault, { supportsPaperProperty: false })
    assert.equal(fallback.ok, true)
    assert.equal(propListCalled, false)
    assert.deepEqual(fallback.rows[0].customProperties, {
      prop_dir: 'Stale Frontmatter',
      rating: 9,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
