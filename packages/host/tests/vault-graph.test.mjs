import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { chmod, mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { vaultScope } from '../src/vault.ts'

let bundledPromise

async function loadModules() {
  if (bundledPromise !== undefined) return bundledPromise
  bundledPromise = (async () => {
    const { build } = await import('esbuild')
    const dir = await mkdtemp(path.join(tmpdir(), 'agentero-vault-graph-test-'))
    after(() => rm(dir, { recursive: true, force: true }))
    const testsDir = path.dirname(fileURLToPath(import.meta.url))
    const graphOut = path.join(dir, 'vault-graph.mjs')
    const indexOut = path.join(dir, 'index.mjs')
    await Promise.all([
      build({
        entryPoints: [path.resolve(testsDir, '../src/vault-graph.ts')],
        outfile: graphOut,
        bundle: true,
        platform: 'node',
        format: 'esm',
        banner: { js: "import { createRequire as nodeRequire } from 'node:module'; const require = nodeRequire(import.meta.url)" },
        logLevel: 'error',
      }),
      build({
        entryPoints: [path.resolve(testsDir, '../src/index.ts')],
        outfile: indexOut,
        bundle: true,
        platform: 'node',
        format: 'esm',
        banner: { js: "import { createRequire as nodeRequire } from 'node:module'; const require = nodeRequire(import.meta.url)" },
        logLevel: 'error',
      }),
    ])
    const [graphMod, indexMod] = await Promise.all([
      import(pathToFileURL(graphOut).href),
      import(pathToFileURL(indexOut).href),
    ])
    return {
      buildVaultGraphSnapshot: graphMod.buildVaultGraphSnapshot,
      apply: indexMod.apply,
    }
  })()
  return bundledPromise
}

async function writeVaultFile(root, relPath, content) {
  const full = path.join(root, ...relPath.split('/'))
  await mkdir(path.dirname(full), { recursive: true })
  await writeFile(full, content, 'utf8')
}

function seedCatalogDb(vaultRoot, papers) {
  const dbDir = path.join(vaultRoot, '.agentero')
  const db = new DatabaseSync(path.join(dbDir, 'catalog.sqlite'))
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS papers (
        path TEXT PRIMARY KEY NOT NULL,
        id TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'article',
        title TEXT NOT NULL,
        authors_json TEXT NOT NULL DEFAULT '[]',
        year INTEGER,
        abstract TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        arxiv_id TEXT,
        doi TEXT,
        citation_count INTEGER,
        summary TEXT,
        publication TEXT,
        date TEXT
      );
    `)
    const stmt = db.prepare(`
      INSERT INTO papers (
        path, id, type, title, authors_json, year, abstract,
        tags_json, arxiv_id, doi, citation_count, summary, publication, date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    for (const p of papers) {
      stmt.run(
        p.path,
        p.id ?? p.path,
        'article',
        p.title,
        JSON.stringify(p.authors ?? []),
        p.year ?? null,
        p.abstract ?? null,
        JSON.stringify(p.tags ?? []),
        p.arxivId ?? null,
        p.doi ?? null,
        p.citationCount ?? null,
        p.summary ?? null,
        p.venue ?? null,
        p.date ?? (p.year ? String(p.year) : null),
      )
    }
  } finally {
    db.close()
  }
}

function sendHttp(port, reqPath, method = 'GET', headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: reqPath, method, headers },
      (res) => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json
          try { json = JSON.parse(text) } catch { json = undefined }
          resolve({ status: res.statusCode, text, json })
        })
      },
    )
    req.on('error', reject)
    req.end()
  })
}

test('buildVaultGraphSnapshot builds papers, notes, paper sub-notes, wikilinks, bridges, and weight accumulation', async () => {
  const { buildVaultGraphSnapshot } = await loadModules()
  const vault = await realpath(await mkdtemp(path.join(tmpdir(), 'agentero-graph-unit-')))

  try {
    await mkdir(path.join(vault, '.agentero'), { recursive: true })
    await mkdir(path.join(vault, 'papers', 'transformer'), { recursive: true })
    await mkdir(path.join(vault, 'papers', 'flash2'), { recursive: true })

    const longSummary = 'This paper introduces FlashAttention-2 with improved work partitioning across thread blocks and warps for substantially faster attention kernels on modern GPUs and reduced shared memory communication overhead in practice.'
    seedCatalogDb(vault, [
      {
        path: 'papers/transformer',
        id: '1706.03762',
        title: 'Attention Is All You Need',
        authors: ['Ashish Vaswani', 'Noam Shazeer'],
        year: 2017,
        venue: 'NeurIPS',
        doi: 'https://doi.org/10.5555/3295222',
        arxivId: 'arXiv:1706.03762v5',
        citationCount: 120000,
        tags: ['foundation', 'state:unread', '@zotero:imported'],
        abstract: 'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks.',
      },
      {
        path: 'papers/flash2',
        id: '2307.08691',
        title: 'FlashAttention-2: Faster Attention with Better Parallelism',
        authors: ['Tri Dao'],
        year: 2023,
        venue: 'ICLR',
        arxivId: '2307.08691',
        citationCount: 950,
        tags: ['kernel', 'state:read'],
        summary: longSummary,
      },
    ])

    await writeVaultFile(vault, 'papers/flash2/flash2.pdf', '%PDF-1.4')
    await writeVaultFile(
      vault,
      'papers/flash2/NOTES.md',
      [
        '---',
        'tags: [implementation, cuda]',
        '---',
        '# FlashAttention-2 Reading Notes',
        '',
        'See [[Roofline]] and [[papers/flash2/repro]] and [[papers/flash2/flash2.pdf]].',
      ].join('\n'),
    )
    await writeVaultFile(
      vault,
      'papers/flash2/repro.md',
      '# Triton Repro\n\nKernel benchmark notes for warp specialization.\n',
    )
    // Derived & internal files that must NOT become paper_note nodes
    await writeVaultFile(vault, 'papers/flash2/PAPER.md', '# Derived Full Body\n\n[[Roofline]]\n')
    await writeVaultFile(vault, 'papers/flash2/translated.md', '# Translated Body\n\n[[Roofline]]\n')
    await writeVaultFile(vault, 'papers/flash2/source/README.md', '# Source README\n')
    await writeVaultFile(vault, 'papers/flash2/marks/m1.md', '# Mark Scratch\n')
    await writeVaultFile(vault, 'papers/flash2/.agentero/internal.md', '# Internal\n')

    await writeVaultFile(
      vault,
      'notes/Survey.md',
      [
        '---',
        'title: Attention Survey',
        'tags: [survey, attention]',
        '---',
        '',
        'Overview of [[Roofline|HBM Roofline]] and again [[Roofline]] with #systems.',
        'Links to [[papers/flash2/NOTES@ann_1|Warp split]], [[papers/flash2/flash2.pdf@ann_2]], [[1706.03762]], and [[10.5555/3295222]].',
        '',
        'Inline code `[[IgnoredInline]]` must not create an edge.',
        '```md',
        '[[IgnoredFenced]]',
        '```',
      ].join('\n'),
    )
    await writeVaultFile(
      vault,
      'notes/Roofline.md',
      '# GPU Roofline\n\nMemory bandwidth analysis for attention kernels and HBM transfers.\n',
    )
    await writeVaultFile(
      vault,
      'notes/IgnoredInline.md',
      '# Ignored Inline Target\n\nShould have zero incoming edges.\n',
    )
    await writeVaultFile(
      vault,
      'notes/IgnoredFenced.md',
      '# Ignored Fenced Target\n\nShould have zero incoming edges.\n',
    )

    const snapshot = await buildVaultGraphSnapshot(
      vault,
      { vault, agenteroBin: 'nonexistent-cli-bin-for-fallback-test' },
      new Set(),
    )

    const papers = snapshot.nodes.filter(n => n.kind === 'paper')
    const notes = snapshot.nodes.filter(n => n.kind === 'note')
    const paperNotes = snapshot.nodes.filter(n => n.kind === 'paper_note')

    assert.equal(papers.length, 2)
    assert.equal(notes.length, 4)
    assert.equal(paperNotes.length, 2)

    const transformer = papers.find(p => p.id === 'papers/transformer')
    assert.ok(transformer)
    assert.deepEqual(transformer.tags, ['foundation'])
    assert.equal(transformer.doi, '10.5555/3295222')
    assert.equal(transformer.arxivId, '1706.03762')
    assert.equal(transformer.citationCount, 120000)

    const flash2 = papers.find(p => p.id === 'papers/flash2')
    assert.ok(flash2)
    assert.deepEqual(flash2.tags, ['kernel'])
    assert.equal(flash2.paperNotesCount, 2)
    assert.equal(flash2.mainNotePath, 'papers/flash2/NOTES.md')
    assert.equal(flash2.pdfPath, 'papers/flash2/flash2.pdf')
    assert.ok(flash2.excerpt && flash2.excerpt.length <= 200)
    assert.ok(flash2.excerpt.endsWith('…'))

    const survey = notes.find(n => n.id === 'notes/Survey.md')
    assert.ok(survey)
    assert.equal(survey.title, 'Attention Survey')
    assert.deepEqual(survey.tags, ['survey', 'attention', 'systems'])
    assert.ok(survey.excerpt && survey.excerpt.length <= 180)

    const mainPn = paperNotes.find(pn => pn.id === 'papers/flash2/NOTES.md')
    assert.ok(mainPn)
    assert.equal(mainPn.isMainNote, true)
    assert.equal(mainPn.parentPaperId, 'papers/flash2')
    assert.equal(mainPn.title, 'FlashAttention-2 Reading Notes')
    assert.deepEqual(mainPn.tags, ['implementation', 'cuda'])

    // paper_note_link edges
    assert.ok(snapshot.edges.some(e =>
      e.kind === 'paper_note_link'
      && e.source === 'papers/flash2/NOTES.md'
      && e.target === 'papers/flash2'
      && e.viaPaperNote === null,
    ))
    assert.ok(snapshot.edges.some(e =>
      e.kind === 'paper_note_link'
      && e.source === 'papers/flash2/repro.md'
      && e.target === 'papers/flash2',
    ))

    // Wikilink edge deduplication accumulates weight
    const surveyToRoofline = snapshot.edges.find(e =>
      e.kind === 'wikilink'
      && e.source === 'notes/Survey.md'
      && e.target === 'notes/Roofline.md',
    )
    assert.ok(surveyToRoofline)
    assert.equal(surveyToRoofline.weight, 2)
    assert.equal(surveyToRoofline.label, 'HBM Roofline')

    // Intra-paper sub-note wikilink
    assert.ok(snapshot.edges.some(e =>
      e.kind === 'wikilink'
      && e.source === 'papers/flash2/NOTES.md'
      && e.target === 'papers/flash2/repro.md',
    ))

    // Bridge via paper sub-note preserves `viaPaperNote`
    assert.ok(snapshot.edges.some(e =>
      e.kind === 'bridge'
      && e.source === 'notes/Survey.md'
      && e.target === 'papers/flash2'
      && e.viaPaperNote === 'papers/flash2/NOTES.md'
      && e.label === '@ann_1 · Warp split',
    ))

    // Direct bridge to paper PDF has `viaPaperNote: null`
    assert.ok(snapshot.edges.some(e =>
      e.kind === 'bridge'
      && e.source === 'notes/Survey.md'
      && e.target === 'papers/flash2'
      && e.viaPaperNote === null
      && e.label === '@ann_2',
    ))

    // Paper identifier bridges (`[[1706.03762]]` + `[[10.5555/3295222]]`) accumulate weight
    const surveyToTransformer = snapshot.edges.find(e =>
      e.kind === 'bridge'
      && e.source === 'notes/Survey.md'
      && e.target === 'papers/transformer'
      && e.viaPaperNote === null,
    )
    assert.ok(surveyToTransformer)
    assert.equal(surveyToTransformer.weight, 2)

    // Outgoing link from paper NOTES.md -> Vault note canonicalizes as `note -> paper` with `viaPaperNote`
    assert.ok(snapshot.edges.some(e =>
      e.kind === 'bridge'
      && e.source === 'notes/Roofline.md'
      && e.target === 'papers/flash2'
      && e.viaPaperNote === 'papers/flash2/NOTES.md',
    ))

    // No self-bridge from paper to itself and no ignored code-block links
    assert.equal(snapshot.edges.some(e => e.source === 'papers/flash2' && e.target === 'papers/flash2'), false)
    assert.equal(snapshot.edges.some(e => e.target === 'notes/IgnoredInline.md'), false)
    assert.equal(snapshot.edges.some(e => e.target === 'notes/IgnoredFenced.md'), false)
  } finally {
    await rm(vault, { recursive: true, force: true })
  }
})

test('buildVaultGraphSnapshot emits local citation edges and co-cited ghost nodes across sidecar formats', async () => {
  const { buildVaultGraphSnapshot } = await loadModules()
  const vault = await realpath(await mkdtemp(path.join(tmpdir(), 'agentero-graph-cite-')))

  try {
    await mkdir(path.join(vault, '.agentero'), { recursive: true })
    for (const dir of ['papers/p1', 'papers/p2', 'papers/p3', 'papers/target']) {
      await mkdir(path.join(vault, dir), { recursive: true })
    }

    seedCatalogDb(vault, [
      { path: 'papers/target', id: 'target', title: 'Attention Is All You Need', year: 2017, arxivId: '1706.03762', doi: '10.5555/3295222' },
      { path: 'papers/p1', id: 'p1', title: 'Paper One', year: 2022 },
      { path: 'papers/p2', id: 'p2', title: 'Paper Two', year: 2023 },
      { path: 'papers/p3', id: 'p3', title: 'Paper Three', year: 2024 },
    ])

    // p1 uses `source/agentero-cite.json`
    await writeVaultFile(
      vault,
      'papers/p1/source/agentero-cite.json',
      JSON.stringify({
        citations: [
          {
            id: 'c1',
            display: '[1]',
            metadata: { title: 'Attention Is All You Need', arxivId: '1706.03762v3' },
          },
          {
            id: 'c2',
            display: '[19]',
            metadata: {
              title: 'Online normalizer calculation for softmax',
              authors: ['Maxim Milakov'],
              year: 2018,
            },
          },
          {
            id: 'c3',
            display: '[23]',
            metadata: {
              title: 'Self-attention Does Not Need O(n^2) Memory',
              year: 2021,
            },
          },
          {
            id: 'c4',
            display: '[99]',
            metadata: {
              title: 'Only Cited Once Should Not Appear By Default',
              doi: '10.1000/single-only',
              year: 2020,
            },
          },
          {
            id: 'c5',
            display: '[77]',
            metadata: { title: 'Stale Deleted Paper Reference' },
            localMatch: { paperPath: 'papers/deleted' },
          },
        ],
      }),
    )

    // p2 uses `source/citations.json`
    await writeVaultFile(
      vault,
      'papers/p2/source/citations.json',
      JSON.stringify({
        items: [
          {
            display: '[14]',
            title: 'Online normalizer calculation for softmax',
            arxivId: '1805.02867v1',
            authors: ['Maxim Milakov', 'Natalia Gimelshein'],
            year: 2018,
            venue: 'arXiv',
          },
          {
            display: '[8]',
            title: 'Self-attention Does Not Need O(n^2) Memory!',
            arxivId: '2112.05682',
            year: 2021,
          },
        ],
      }),
    )

    // p3 uses `.agentero/references.json`
    await writeVaultFile(
      vault,
      'papers/p3/.agentero/references.json',
      JSON.stringify([
        {
          display: '[11]',
          doi: 'https://doi.org/10.48550/arXiv.1805.02867',
          arxivId: 'arXiv:1805.02867v3',
        },
      ]),
    )

    const defaultSnap = await buildVaultGraphSnapshot(
      vault,
      { vault, agenteroBin: 'nonexistent-cli-bin' },
      new Set(),
    )

    // Local citation edge from p1 -> target; stale localMatch to papers/deleted excluded
    assert.ok(defaultSnap.edges.some(e =>
      e.kind === 'citation'
      && e.source === 'papers/p1'
      && e.target === 'papers/target'
      && e.label === '[1]',
    ))
    assert.equal(defaultSnap.edges.some(e => e.target === 'papers/deleted'), false)

    // 2 qualifying ghost papers (>= 2 co-citations)
    assert.equal(defaultSnap.totalGhostCandidates, 2)
    const ghosts = defaultSnap.nodes.filter(n => n.kind === 'ghost')
    assert.equal(ghosts.length, 2)

    const milakov = ghosts.find(g => g.title === 'Online normalizer calculation for softmax')
    assert.ok(milakov)
    assert.equal(milakov.id, 'ghost:doi:10.48550/arxiv.1805.02867')
    assert.deepEqual(milakov.coCitedBy, ['papers/p1', 'papers/p2', 'papers/p3'])
    assert.equal(milakov.authors.length, 2)

    const milakovEdges = defaultSnap.edges.filter(e => e.kind === 'citation' && e.target === milakov.id)
    assert.equal(milakovEdges.length, 3)

    // maxGhostNodes = 1 caps ghosts while reporting totalGhostCandidates = 2
    const cappedSnap = await buildVaultGraphSnapshot(
      vault,
      { vault, agenteroBin: 'nonexistent-cli-bin' },
      new Set(),
      { minGhostCoCitations: 2, maxGhostNodes: 1 },
    )
    assert.equal(cappedSnap.totalGhostCandidates, 2)
    const cappedGhosts = cappedSnap.nodes.filter(n => n.kind === 'ghost')
    assert.equal(cappedGhosts.length, 1)
    assert.equal(cappedGhosts[0].id, milakov.id)

    // minGhostCoCitations = 1 includes single-cited ghosts (c4 + unmatched stale c5)
    const minOneSnap = await buildVaultGraphSnapshot(
      vault,
      { vault, agenteroBin: 'nonexistent-cli-bin' },
      new Set(),
      { minGhostCoCitations: 1 },
    )
    assert.equal(minOneSnap.totalGhostCandidates, 4)
    assert.ok(minOneSnap.nodes.some(n => n.kind === 'ghost' && n.id === 'ghost:doi:10.1000/single-only'))
  } finally {
    await rm(vault, { recursive: true, force: true })
  }
})

test('GET /agentero/api/graph serves VaultGraphSnapshot over HTTP via handleApi', async () => {
  const { apply } = await loadModules()
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agentero-graph-http-')))
  const vaultDir = path.join(root, 'vault')
  await mkdir(path.join(vaultDir, '.agentero'), { recursive: true })
  await mkdir(path.join(vaultDir, 'papers', 'p1'), { recursive: true })
  await mkdir(path.join(vaultDir, 'papers', 'p2'), { recursive: true })
  await mkdir(path.join(vaultDir, 'notes'), { recursive: true })

  // Stub CLI returning p1 & p2 so CLI-backed `listEnrichedPapers` path is also exercised
  const cliPath = path.join(root, 'fake-agentero.mjs')
  await writeFile(
    cliPath,
    `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args.includes('list') && args.includes('tag')) {
  console.log(JSON.stringify({ items: [{ name: 'systems', color: 'blue' }], next_cursor: null }))
} else if (args.includes('list')) {
  console.log(JSON.stringify({
    items: [
      { id: 'p1', path: 'papers/p1', title: 'Paper One', tags: ['systems', 'state:read'], state: 'read', revision: 'r1' },
      { id: 'p2', path: 'papers/p2', title: 'Paper Two', tags: [], state: 'unread', revision: 'r2' },
    ],
    next_cursor: null,
  }))
} else if (args.includes('get')) {
  const ref = args[args.length - 1]
  console.log(JSON.stringify({
    path: ref,
    authors: ['Alice'],
    date: '2024',
    venue: 'SOSP',
    abstract: 'Abstract for ' + ref,
    assets: {},
  }))
} else {
  console.log(JSON.stringify({}))
}
`,
    'utf8',
  )
  await chmod(cliPath, 0o755)

  await writeVaultFile(vaultDir, 'notes/Index.md', '# Index\n\nReads [[papers/p1]].\n')
  await writeVaultFile(
    vaultDir,
    'papers/p1/source/references.json',
    JSON.stringify({
      references: [{ display: '[1]', title: 'Shared Unimported Foundation Paper', doi: '10.1000/shared' }],
    }),
  )
  await writeVaultFile(
    vaultDir,
    'papers/p2/source/references.json',
    JSON.stringify({
      references: [
        { display: '[1]', title: 'Shared Unimported Foundation Paper', doi: '10.1000/shared' },
        { display: '[2]', title: 'Single Citation Ghost Paper', doi: '10.1000/only-one' },
      ],
    }),
  )

  let registeredRoute
  let cleanup
  let activeVault = ''

  const fakeCtx = {
    agents: { get: () => undefined },
    tools: { register: () => () => {} },
    webServer: {
      host: '127.0.0.1',
      register(route) {
        registeredRoute = route
        return () => {}
      },
    },
    get: () => undefined,
    effect(fn) { cleanup = fn() },
  }

  apply(fakeCtx, {
    followWorkspace: false,
    vault: { get: () => activeVault },
    agenteroBin: cliPath,
  })

  const server = createServer((req, res) => registeredRoute.handler(req, res))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  try {
    // 1. Vault not configured -> 503
    const noVaultRes = await sendHttp(port, '/agentero/api/graph', 'GET', {
      host: `127.0.0.1:${port}`,
      'x-agentero-vault': vaultScope(''),
    })
    assert.equal(noVaultRes.status, 503)

    // 2. Method not allowed -> 405
    activeVault = vaultDir
    const scope = vaultScope(vaultDir)
    const postRes = await sendHttp(port, '/agentero/api/graph', 'POST', {
      host: `127.0.0.1:${port}`,
      'x-agentero-vault': scope,
    })
    assert.equal(postRes.status, 405)

    // 3. Default GET /agentero/api/graph -> 200 VaultGraphSnapshot
    const okRes = await sendHttp(port, '/agentero/api/graph', 'GET', {
      host: `127.0.0.1:${port}`,
      'x-agentero-vault': scope,
    })
    assert.equal(okRes.status, 200)
    assert.equal(okRes.json.totalGhostCandidates, 1)
    assert.ok(okRes.json.nodes.some(n => n.kind === 'paper' && n.id === 'papers/p1' && n.tags.includes('systems') && !n.tags.includes('state:read')))
    assert.ok(okRes.json.nodes.some(n => n.kind === 'note' && n.id === 'notes/Index.md'))
    assert.ok(okRes.json.nodes.some(n => n.kind === 'ghost' && n.id === 'ghost:doi:10.1000/shared'))
    assert.ok(okRes.json.edges.some(e => e.kind === 'bridge' && e.source === 'notes/Index.md' && e.target === 'papers/p1'))

    // 4. Query params ?minGhostCoCitations=1&maxGhostNodes=1
    const paramRes = await sendHttp(port, '/agentero/api/graph?minGhostCoCitations=1&maxGhostNodes=1', 'GET', {
      host: `127.0.0.1:${port}`,
      'x-agentero-vault': scope,
    })
    assert.equal(paramRes.status, 200)
    assert.equal(paramRes.json.totalGhostCandidates, 2)
    assert.equal(paramRes.json.nodes.filter(n => n.kind === 'ghost').length, 1)
  } finally {
    cleanup?.()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  }
})
