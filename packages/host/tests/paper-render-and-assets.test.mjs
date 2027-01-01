import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { analyzePaperAssets } from '../lib/catalog.js'
import { cliStatus, supportsPaperRender } from '../lib/cli-install.js'
import {
  isAttachmentPdfPath,
  isPaperAssetManifestPath,
  listPaperNotes,
  listVaultNoteTree,
  listVaultNotes,
  sanitizePaperMarkdownText,
} from '../lib/notes-files.js'
import { getPaperReferences, getPaperRegions, resolveSafeRegionImage } from '../lib/pdf-citations.js'
import { registerTools } from '../lib/tools.js'
import { buildVaultGraphSnapshot } from '../lib/vault-graph.js'
import { readNoteAsset, resolveWikiTarget } from '../lib/wiki-notes.js'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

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

async function writeExecutable(filePath, content) {
  await writeFile(filePath, content, 'utf8')
  await chmod(filePath, 0o755)
  return filePath
}

test('supportsPaperRender probes CLI flags, caches by stat stamp, and gates agentero_paper_render', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-paper-render-'))
  try {
    const vault = path.join(dir, 'vault')
    await mkdir(path.join(vault, 'papers', 'atlas'), { recursive: true })
    const logFile = path.join(dir, 'calls.json')
    await writeFile(logFile, '[]', 'utf8')

    const cliBin = await writeExecutable(
      path.join(dir, 'agentero.mjs'),
      `#!/usr/bin/env node
import fs from 'node:fs'
const args = process.argv.slice(2)
const log = JSON.parse(fs.readFileSync(${JSON.stringify(logFile)}, 'utf8'))
log.push(args)
fs.writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(log))
if (args.includes('--version')) { console.log('agentero 0.22.0'); process.exit(0) }
if (args.includes('paper') && args.includes('export') && args.includes('--help')) {
  console.log('--folder --style --flat'); process.exit(0)
}
if (args.includes('paper') && args.includes('search') && args.includes('--help')) {
  console.log('--scope --limit'); process.exit(0)
}
if (args.includes('paper') && args.includes('render') && args.includes('--help')) {
  console.log('Usage: agentero paper render [OPTIONS] <paper>\\n  --region <region>\\n  --page <page>\\n  --box <box>\\n  --padding <padding>\\n  --max-px <max-px>\\n  --output <output>');
  process.exit(0)
}
if (args.includes('paper') && args.includes('render')) {
  console.log(JSON.stringify({
    paper: 'papers/atlas',
    pdf: 'papers/atlas/atlas.pdf',
    page: 3,
    page_count: 10,
    width: 800,
    height: 600,
    bytes: 1234,
    mime_type: 'image/png',
    cite: 'papers/atlas#page=3',
    pdf_link: 'papers/atlas/atlas.pdf#page=3',
    ...(args.includes('--output') ? { output: args[args.indexOf('--output') + 1] } : { data_base64: 'AAAA' }),
  }))
  process.exit(0)
}
process.exit(2)
`,
    )

    assert.equal(await supportsPaperRender(cliBin), true)
    assert.equal(await supportsPaperRender(cliBin), true)
    const afterProbe = JSON.parse(await readFile(logFile, 'utf8'))
    assert.equal(afterProbe.filter(a => a.includes('render') && a.includes('--help')).length, 1)

    const status = await cliStatus({ agenteroBin: cliBin })
    assert.equal(status.paperRender, true)

    const { ctx, registered } = createRegistryCtx()
    const dispose = registerTools(ctx, { vault, agenteroBin: cliBin }, new Set())
    try {
      const renderTool = registered.get('agentero_paper_render')
      assert.ok(renderTool)

      // Validation guards
      await assert.rejects(() => renderTool.execute({ paper: 'papers/atlas' }), /one of region or page is required/)
      await assert.rejects(() => renderTool.execute({ paper: 'papers/atlas', region: 'figure-1', page: 2 }), /mutually exclusive/)
      await assert.rejects(() => renderTool.execute({ paper: 'papers/atlas', region: 'figure-1', box: [0.1, 0.1, 0.5, 0.5] }), /box requires page/)
      await assert.rejects(() => renderTool.execute({ paper: 'papers/atlas', page: 1, box: [0.8, 0.1, 0.5, 0.5] }), /normalized/)
      await assert.rejects(() => renderTool.execute({ paper: 'papers/atlas', page: 1, padding: 0.5 }), /padding/)
      await assert.rejects(() => renderTool.execute({ paper: 'papers/atlas', page: 1, maxPx: 100 }), /maxPx/)

      // Region target
      await writeFile(logFile, '[]', 'utf8')
      const regionOut = await renderTool.execute({
        paper: 'papers/atlas',
        region: 'figure-1',
        padding: 0.05,
        maxPx: 1024,
        output: 'notes/assets/fig1.png',
      })
      assert.equal(regionOut.output, 'notes/assets/fig1.png')
      const regionCalls = JSON.parse(await readFile(logFile, 'utf8'))
      assert.deepEqual(regionCalls[0], [
        '--vault', vault, '--json', '--no-input',
        'paper', 'render', '--region', 'figure-1', '--padding', '0.05', '--max-px', '1024', '--output', 'notes/assets/fig1.png',
        '--', 'papers/atlas',
      ])

      // Page + box target
      await writeFile(logFile, '[]', 'utf8')
      const boxOut = await renderTool.execute({
        paper: 'papers/atlas',
        page: 3,
        box: [0.1, 0.2, 0.5, 0.3],
      })
      assert.equal(boxOut.data_base64, 'AAAA')
      const boxCalls = JSON.parse(await readFile(logFile, 'utf8'))
      assert.deepEqual(boxCalls[0], [
        '--vault', vault, '--json', '--no-input',
        'paper', 'render', '--page', '3', '--box', '0.1,0.2,0.5,0.3',
        '--', 'papers/atlas',
      ])
    } finally {
      dispose()
    }

    // Replace binary with older CLI lacking `paper render`
    await new Promise(resolve => setTimeout(resolve, 20))
    await writeExecutable(
      cliBin,
      `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('agentero 0.20.5'); process.exit(0) }
console.error("error: unrecognized subcommand 'render'")
process.exit(2)
`,
    )
    assert.equal(await supportsPaperRender(cliBin), false)
    const oldStatus = await cliStatus({ agenteroBin: cliBin })
    assert.equal(oldStatus.paperRender, false)

    const { ctx: oldCtx, registered: oldReg } = createRegistryCtx()
    const disposeOld = registerTools(oldCtx, { vault, agenteroBin: cliBin }, new Set())
    try {
      await assert.rejects(
        () => oldReg.get('agentero_paper_render').execute({ paper: 'papers/atlas', page: 1 }),
        /not supported/,
      )
    } finally {
      disposeOld()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('categorized region images resolve safely within vault boundaries and serve via readNoteAsset', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-region-images-'))
  try {
    const vault = path.join(dir, 'vault')
    const outsidePng = path.join(dir, 'secret.png')
    await writeFile(outsidePng, TINY_PNG)

    const paperReal = path.join(vault, 'papers', 'atlas')
    const subdirs = ['figures', 'tables', 'algorithms', 'formulas']
    for (const sub of subdirs) {
      await mkdir(path.join(paperReal, 'images', sub), { recursive: true })
    }
    await mkdir(path.join(paperReal, 'source'), { recursive: true })

    await writeFile(path.join(paperReal, 'images', 'figures', 'fig-1.png'), TINY_PNG)
    await writeFile(path.join(paperReal, 'images', 'tables', 'tbl-1.png'), TINY_PNG)
    await writeFile(path.join(paperReal, 'images', 'algorithms', 'alg-1.png'), TINY_PNG)
    await writeFile(path.join(paperReal, 'images', 'formulas', 'eq-1.png'), TINY_PNG)
    await symlink(outsidePng, path.join(paperReal, 'images', 'figures', 'escape.png'))

    // Safe resolution for all 4 categories
    assert.equal(
      await resolveSafeRegionImage(vault, paperReal, 'papers/atlas', undefined, 'fig-1', 'figure'),
      'papers/atlas/images/figures/fig-1.png',
    )
    assert.equal(
      await resolveSafeRegionImage(vault, paperReal, 'papers/atlas', undefined, 'tbl-1', 'table'),
      'papers/atlas/images/tables/tbl-1.png',
    )
    assert.equal(
      await resolveSafeRegionImage(vault, paperReal, 'papers/atlas', undefined, 'alg-1', 'algorithm'),
      'papers/atlas/images/algorithms/alg-1.png',
    )
    assert.equal(
      await resolveSafeRegionImage(vault, paperReal, 'papers/atlas', undefined, 'eq-1', 'formula'),
      'papers/atlas/images/formulas/eq-1.png',
    )
    // Traversal and symlink escape rejected
    assert.equal(
      await resolveSafeRegionImage(vault, paperReal, 'papers/atlas', '../../secret.png', 'escape', 'figure'),
      undefined,
    )
    assert.equal(
      await resolveSafeRegionImage(vault, paperReal, 'papers/atlas', 'papers/atlas/images/figures/escape.png', 'escape', 'figure'),
      undefined,
    )

    // Disk sidecar enrichment via getPaperRegions
    await writeFile(
      path.join(paperReal, 'source', 'layout-index.json'),
      JSON.stringify({
        items: [
          { id: 'fig-1', kind: 'figure', page: 1, bbox: { x: 0.1, y: 0.1, w: 0.8, h: 0.3 } },
          { id: 'tbl-1', kind: 'table', page: 2, bbox: { x: 0.1, y: 0.2, w: 0.8, h: 0.3 } },
          { id: 'escape', kind: 'figure', page: 3, image: 'papers/atlas/images/figures/escape.png', bbox: { x: 0.1, y: 0.1, w: 0.5, h: 0.2 } },
        ],
      }),
      'utf8',
    )
    const missingCli = path.join(dir, 'nonexistent-agentero')
    const regionsRes = await getPaperRegions({ vault, agenteroBin: missingCli }, 'papers/atlas', new Set())
    assert.equal(regionsRes.status, 200)
    assert.equal(regionsRes.payload.items[0].image, 'papers/atlas/images/figures/fig-1.png')
    assert.equal(regionsRes.payload.items[1].image, 'papers/atlas/images/tables/tbl-1.png')
    assert.equal(regionsRes.payload.items[2].image, undefined)

    // Host image serving reads pre-materialized PNGs safely and rejects escapes
    for (const [sub, id] of [['figures', 'fig-1'], ['tables', 'tbl-1'], ['algorithms', 'alg-1'], ['formulas', 'eq-1']]) {
      const asset = await readNoteAsset(vault, `papers/atlas/images/${sub}/${id}.png`)
      assert.equal(asset.status, 200)
      assert.equal(asset.mimeType, 'image/png')
      assert.equal(asset.bytes.length, TINY_PNG.length)
    }
    const escapedAsset = await readNoteAsset(vault, 'papers/atlas/images/figures/escape.png')
    assert.equal(escapedAsset.status, 404)
    const traversalAsset = await readNoteAsset(vault, 'papers/atlas/images/figures/../../../../secret.png')
    assert.equal(traversalAsset.status, 404)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('.paper-md-assets.json is hidden from vault/note listings, file list tool, and graph scans, and untouched by paper analyze refresh', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-manifest-protect-'))
  try {
    const vault = path.join(dir, 'vault')
    const paperDir = path.join(vault, 'papers', 'atlas')
    const manifestPath = path.join(paperDir, 'source', '.paper-md-assets.json')
    const manifestBody = JSON.stringify({ version: 1, owned: ['images/figures/fig-1.png'] }, null, 2) + '\n'
    await mkdir(path.join(vault, 'notes'), { recursive: true })
    await mkdir(path.join(paperDir, 'source'), { recursive: true })
    await writeFile(path.join(vault, 'notes', 'hello.md'), '# Hello\n\nBody.\n', 'utf8')
    await writeFile(path.join(vault, 'notes', '.paper-md-assets.json'), manifestBody, 'utf8')
    await writeFile(path.join(paperDir, 'NOTES.md'), '# Atlas Notes\n', 'utf8')
    await writeFile(path.join(paperDir, 'PAPER.md'), '---\ntitle: Atlas\n---\n\nOriginal body\n', 'utf8')
    await writeFile(path.join(paperDir, '.paper-md-assets.json'), manifestBody, 'utf8')
    await writeFile(manifestPath, manifestBody, 'utf8')

    assert.equal(isPaperAssetManifestPath('.paper-md-assets.json'), true)
    assert.equal(isPaperAssetManifestPath('papers/atlas/source/.paper-md-assets.json'), true)
    assert.equal(isPaperAssetManifestPath('papers/atlas/source/layout.json'), false)

    // Note listings hide manifest
    const notes = await listVaultNotes(vault)
    assert.deepEqual(notes.map(n => n.path), ['notes/hello.md'])
    const noteTree = await listVaultNoteTree(vault)
    assert.deepEqual(noteTree.notes.map(n => n.path), ['notes/hello.md'])
    const paperNotes = await listPaperNotes(vault, 'papers/atlas')
    assert.deepEqual(paperNotes.notes.map(n => n.name), ['NOTES.md'])

    // Graph scan hides manifest
    const missingCli = path.join(dir, 'no-cli')
    const graph = await buildVaultGraphSnapshot(vault, { vault, agenteroBin: missingCli }, new Set())
    assert.ok(graph.nodes.every(n => !String(n.path ?? n.id).includes('paper-md-assets')))

    // agentero_list_files filters manifest even when hidden=true, and analyzePaperAssets leaves it untouched
    const cliBin = await writeExecutable(
      path.join(dir, 'stub.mjs'),
      `#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
const args = process.argv.slice(2)
if (args.includes('file') && args.includes('list')) {
  console.log(JSON.stringify({
    items: [
      { path: 'papers/atlas/source/layout.json', name: 'layout.json', kind: 'file' },
      { path: 'papers/atlas/source/.paper-md-assets.json', name: '.paper-md-assets.json', kind: 'file' },
      { path: 'papers/atlas/NOTES.md', name: 'NOTES.md', kind: 'file' },
    ],
    next_cursor: null,
  }))
  process.exit(0)
}
if (args.includes('paper') && args.includes('analyze')) {
  const vault = args[args.indexOf('--vault') + 1]
  fs.writeFileSync(path.join(vault, 'papers', 'atlas', 'PAPER.md'), 'Refreshed body without frontmatter\\n', 'utf8')
  console.log(JSON.stringify({ partial: false, assets: [{ id: 'body', outcome: 'available' }] }))
  process.exit(0)
}
process.exit(2)
`,
    )
    const { ctx, registered } = createRegistryCtx()
    const dispose = registerTools(ctx, { vault, agenteroBin: cliBin }, new Set())
    try {
      const listed = await registered.get('agentero_list_files').execute({ path: 'papers/atlas/source', hidden: true })
      assert.deepEqual(listed.items.map(i => i.name), ['layout.json', 'NOTES.md'])
    } finally {
      dispose()
    }

    const analyzed = await analyzePaperAssets({ vault, agenteroBin: cliBin }, 'papers/atlas', true, new Set())
    assert.equal(analyzed.status, 200)
    assert.equal(await readFile(manifestPath, 'utf8'), manifestBody)
    const refreshedPaperMd = await readFile(path.join(paperDir, 'PAPER.md'), 'utf8')
    assert.match(refreshedPaperMd, /^---\ntitle: Atlas\n---/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('NUL-byte-safe PAPER.md reads, unified citation revisions, and attachment PDF page-only citations', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agentero-citations-v22-'))
  try {
    const vault = path.join(dir, 'vault')
    const paperDir = path.join(vault, 'papers', 'atlas')
    const attachDir = path.join(paperDir, 'attachments')
    await mkdir(path.join(paperDir, 'source'), { recursive: true })
    await mkdir(attachDir, { recursive: true })
    await writeFile(path.join(attachDir, 'appendix.pdf'), '%PDF-1.4\n', 'utf8')
    await writeFile(
      path.join(paperDir, 'source', 'layout-index.json'),
      JSON.stringify({
        items: [
          { id: 'fig-1', kind: 'figure', page: 1, cite: 'papers/atlas#region=fig-1@rev-v22', revision: 'rev-v22', bbox: { x: 0.1, y: 0.1, w: 0.5, h: 0.3 } },
        ],
      }),
      'utf8',
    )
    // Embed NUL bytes matching MinerU unmapped glyphs
    await writeFile(
      path.join(paperDir, 'PAPER.md'),
      '---\ntitle: Atlas\n---\n\nBody with bad\0glyph.\n\n## References\n\n[1] Vaswani et al. "Attention Is\0All You Need". NeurIPS, 2017. arXiv:1706.03762.\n',
      'utf8',
    )

    assert.equal(sanitizePaperMarkdownText('a\0b\0c'), 'a\uFFFDb\uFFFDc')
    assert.equal(sanitizePaperMarkdownText('clean'), 'clean')
    assert.equal(isAttachmentPdfPath('papers/atlas/attachments/appendix.pdf'), true)
    assert.equal(isAttachmentPdfPath('papers/atlas/atlas.pdf'), false)

    const missingCli = path.join(dir, 'no-cli')

    // Bibliography parsing survives NUL bytes in PAPER.md
    const refs = await getPaperReferences({ vault, agenteroBin: missingCli }, 'papers/atlas', new Set())
    assert.equal(refs.status, 200)
    assert.equal(refs.payload.items.length, 1)
    assert.equal(refs.payload.items[0].arxivId, '1706.03762')

    // Attachment PDF never borrows main PDF regions
    const attachRegions = await getPaperRegions(
      { vault, agenteroBin: missingCli },
      'papers/atlas/attachments/appendix.pdf',
      new Set(),
    )
    assert.equal(attachRegions.status, 200)
    assert.deepEqual(attachRegions.payload.items, [])

    // Main paper regions preserve cite and revision
    const mainRegions = await getPaperRegions({ vault, agenteroBin: missingCli }, 'papers/atlas', new Set())
    assert.equal(mainRegions.status, 200)
    assert.equal(mainRegions.payload.items[0].cite, 'papers/atlas#region=fig-1@rev-v22')
    assert.equal(mainRegions.payload.items[0].revision, 'rev-v22')

    // Attachment PDF wiki citation resolution enforces page-only semantics
    const validAttach = await resolveWikiTarget(
      { vault, agenteroBin: missingCli },
      '[[papers/atlas/attachments/appendix.pdf#page=3]]',
      { scope: 's1' },
      new Set(),
    )
    assert.equal(validAttach.kind, 'paper')
    assert.equal(validAttach.page, 3)
    assert.equal(validAttach.path, 'papers/atlas/attachments/appendix.pdf#page=3')

    const badFragment = await resolveWikiTarget(
      { vault, agenteroBin: missingCli },
      '[[papers/atlas/attachments/appendix.pdf#region=figure-1]]',
      { scope: 's1' },
      new Set(),
    )
    assert.equal(badFragment.kind, 'missing')
    assert.equal(badFragment.code, 'citation_attachment_page_only')

    const missingAttach = await resolveWikiTarget(
      { vault, agenteroBin: missingCli },
      '[[papers/atlas/attachments/nonexistent.pdf#page=1]]',
      { scope: 's1' },
      new Set(),
    )
    assert.equal(missingAttach.kind, 'missing')
    assert.equal(missingAttach.code, 'citation_target_missing')

    const rejectingCli = await writeExecutable(path.join(dir, 'reject-nul.mjs'), `#!/usr/bin/env node
console.error(JSON.stringify({ error: { code: 'usage', message: 'binary input is not a text source' } }))
process.exit(1)
`)
    const registry = createRegistryCtx()
    const unregister = registerTools(registry.ctx, { vault, agenteroBin: rejectingCli }, new Set())
    try {
      const reader = registry.registered.get('agentero_read_paper')
      const body = await reader.execute({ source: 'papers/atlas', part: 'body' })
      assert.match(body.text, /bad�glyph/)
      assert.equal(body.source, 'papers/atlas/PAPER.md')
      assert.deepEqual(body.evidence, [])
      assert.equal((await readFile(path.join(paperDir, 'PAPER.md'), 'utf8')).includes('\0'), true)
      await assert.rejects(reader.execute({ source: 'papers/atlas', lines: '1-2' }), /binary input/)
    } finally {
      unregister()
    }

    // agentero_read_paper preserves unified revision metadata and sanitizes NUL bytes in text
    const cliBin = await writeExecutable(
      path.join(dir, 'read-stub.mjs'),
      `#!/usr/bin/env node
console.log(JSON.stringify({
  source: 'papers/atlas#page=2',
  revision: 'pdf-rev-123',
  text: 'Page text with\\0null glyph',
  evidence: [{ source: 'papers/atlas#page=2', revision: 'pdf-rev-123' }],
  next_cursor: null,
  truncated: false,
}))
`,
    )
    const { ctx, registered } = createRegistryCtx()
    const dispose = registerTools(ctx, { vault, agenteroBin: cliBin }, new Set())
    try {
      const readRes = await registered.get('agentero_read_paper').execute({
        source: 'papers/atlas',
        page: '2',
        part: 'body',
      })
      assert.equal(readRes.revision, 'pdf-rev-123')
      assert.equal(readRes.text, 'Page text with\uFFFDnull glyph')
      assert.equal(readRes.evidence[0].revision, 'pdf-rev-123')
    } finally {
      dispose()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
