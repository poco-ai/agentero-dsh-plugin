import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import {
  buildChildFolderPath,
  buildReadingHeatmap,
  buildRenamedFolderPath,
  clampColumnWidth,
  createPropertyId,
  customPropertiesFrom,
  directChildFolders,
  discoverItems,
  encodeBase64,
  extractTrashId,
  formatCustomPropertyValue,
  formatVenueBadges,
  inferVenueMetrics,
  isBibFileName,
  isPdfFileName,
  isValidFolderName,
  libraryFolders,
  loadColumnWidths,
  loadVenueMetricPrefs,
  loadViewMode,
  papersFrom,
  parseAuthorsInput,
  parseDownloadOutcome,
  parseOptionsInput,
  relationImportId,
  relationItemsFrom,
  requestOnlineSearch,
  saveColumnWidths,
  saveVenueMetricPrefs,
  saveViewMode,
  trashItemsFrom,
  vaultDisplayName,
  withWorkspaceHeader,
} from '../src/client/papers.ts'

function memoryStorage() {
  const store = new Map()
  return {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => { store.set(key, value) },
  }
}

test('workspace header attaches encoded cwd and preserves existing headers', () => {
  assert.equal(withWorkspaceHeader(undefined, '   '), undefined)
  const init = withWorkspaceHeader({ headers: { 'x-custom': '1' } }, '/Users/alice/My Project')
  const headers = new Headers(init?.headers)
  assert.equal(headers.get('x-custom'), '1')
  assert.equal(headers.get('x-agentero-workspace'), encodeURIComponent('/Users/alice/My Project'))
  assert.equal(decodeURIComponent(headers.get('x-agentero-workspace') ?? ''), '/Users/alice/My Project')

  assert.equal(vaultDisplayName({ path: '/tmp/ws-a', name: 'Workspace A', scope: 's', recentVaults: [], canPick: false }), 'Workspace A')
  assert.equal(vaultDisplayName({ path: '/tmp/dsh-workspace-fresh/', name: '', scope: 's', recentVaults: [], canPick: false }), 'dsh-workspace-fresh')
  assert.equal(vaultDisplayName(null, '/Users/bob/lab-notes'), 'lab-notes')
})

test('chunked base64 encoder handles large multi-chunk PDF buffers without stack overflow', () => {
  assert.equal(encodeBase64(new Uint8Array(0)), '')
  const large = new Uint8Array(100_003)
  for (let i = 0; i < large.length; i += 1) large[i] = (i * 31 + 7) & 0xff
  assert.equal(encodeBase64(large), Buffer.from(large).toString('base64'))

  assert.equal(isPdfFileName('paper.PDF'), true)
  assert.equal(isPdfFileName('blob', 'application/pdf'), true)
  assert.equal(isPdfFileName('notes.md'), false)
  assert.equal(isBibFileName('refs.bib'), true)
  assert.equal(isBibFileName('refs.BIBTEX'), true)
  assert.equal(isBibFileName('refs.txt'), false)
})

test('venue metrics infer top conferences/journals, merge host overrides, and respect badge order/visibility', () => {
  assert.deepEqual(inferVenueMetrics('NeurIPS 2023'), { ccf: 'A' })
  assert.equal(inferVenueMetrics('Nature Catalysis')?.jcr, 'Q1')
  assert.equal(inferVenueMetrics('Nature Catalysis')?.cas, '1区')

  const [neurips, cat, overrideRow] = papersFrom({
    items: [
      { id: '1', venue: 'NeurIPS 2024' },
      { id: '2', venue: 'Nature Catalysis' },
      { id: '3', venue: 'Custom Conf', venueMetrics: { ccf: 'ccf-b', jcr: '2', cas: '中科院2区', impactFactor: '12.34' } },
    ],
  })
  assert.deepEqual(neurips.venueMetrics, { ccf: 'A' })
  assert.equal(cat.venueMetrics?.jcr, 'Q1')
  assert.deepEqual(overrideRow.venueMetrics, { ccf: 'B', jcr: 'Q2', cas: '2区', impactFactor: 12.3 })

  const badges = formatVenueBadges(
    overrideRow.venueMetrics,
    { order: ['jcr', 'ccf', 'cas', 'if'], hidden: ['cas'] },
    tier => `CAS ${tier}`,
  )
  assert.deepEqual(badges.map(b => b.label), ['JCR Q2', 'CCF-B', 'IF 12.3'])
})

test('custom properties parse schema, generate safe unique ids, and format inline values', () => {
  const props = customPropertiesFrom({
    ok: true,
    data: {
      properties: [
        { id: 'priority', name: 'Priority', type: 'select', options: ['High', ' Low ', ''] },
        { id: 'priority', name: 'Duplicate', type: 'text' },
        { id: 'done', name: 'Reproduced', type: 'checkbox' },
        { id: 'score', name: 'Score', type: 'number' },
        { id: 'weird', name: 'Weird', type: 'unknown' },
      ],
    },
  })
  assert.deepEqual(props, [
    { id: 'priority', name: 'Priority', type: 'select', options: ['High', 'Low'] },
    { id: 'done', name: 'Reproduced', type: 'checkbox' },
    { id: 'score', name: 'Score', type: 'number' },
    { id: 'weird', name: 'Weird', type: 'text' },
  ])

  assert.equal(createPropertyId('Reading Stage', ['reading_stage']), 'reading_stage_2')
  assert.deepEqual(parseOptionsInput('High, Medium\nLow，high'), ['High', 'Medium', 'Low'])
  assert.equal(formatCustomPropertyValue(props[1], true), '1')
  assert.equal(formatCustomPropertyValue(props[1], false), '0')
  assert.equal(formatCustomPropertyValue(props[2], 9.5), '9.5')

  const [row] = papersFrom({ items: [{ id: 'p1', customProperties: { priority: 'High', done: true } }] })
  assert.deepEqual(row.customProperties, { priority: 'High', done: true })

  const synced = customPropertiesFrom({
    mode: 'cli',
    properties: [
      { id: 'prop_dir', name: 'Direction', type: 'select', options: ['Planning'], source: 'cli' },
      { id: 'rating', name: 'Rating', type: 'number', source: 'local' },
      { id: 'legacy', name: 'Legacy', type: 'text', source: 'bogus' },
    ],
  })
  assert.deepEqual(synced, [
    { id: 'prop_dir', name: 'Direction', type: 'select', options: ['Planning'], source: 'cli' },
    { id: 'rating', name: 'Rating', type: 'number', source: 'local' },
    { id: 'legacy', name: 'Legacy', type: 'text' },
  ])
})

test('author input parser supports comma, newline, semicolon, and CJK separators', () => {
  assert.deepEqual(
    parseAuthorsInput('Ashish Vaswani, Noam Shazeer\nNiki Parmar； Jakob Uszkoreit，Llion Jones'),
    ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar', 'Jakob Uszkoreit', 'Llion Jones'],
  )
})

test('folder validation, child/rename path builders, and direct child listing are confined under papers/', () => {
  assert.equal(isValidFolderName('Transformers'), true)
  assert.equal(isValidFolderName('深度催化 2026'), true)
  assert.equal(isValidFolderName(''), false)
  assert.equal(isValidFolderName('..'), false)
  assert.equal(isValidFolderName('a/b'), false)
  assert.equal(isValidFolderName('a\\b'), false)
  assert.equal(isValidFolderName('foo..bar'), false)

  assert.equal(buildChildFolderPath(null, 'Transformers'), 'papers/Transformers')
  assert.equal(buildChildFolderPath('papers/nlp', 'RLHF'), 'papers/nlp/RLHF')
  assert.equal(buildRenamedFolderPath('papers/nlp/RLHF', 'Alignment'), 'papers/nlp/Alignment')

  const folders = libraryFolders([], ['papers/nlp', 'papers/nlp/rlhf', 'papers/catalysis'])
  assert.deepEqual(directChildFolders(folders, null).map(f => f.path), ['papers/catalysis', 'papers/nlp'])
  assert.deepEqual(directChildFolders(folders, 'papers/nlp').map(f => f.path), ['papers/nlp/rlhf'])
})

test('trash receipts and trash listings tolerate CLI envelope variations', () => {
  assert.equal(extractTrashId({ id: 'tr_01' }), 'tr_01')
  assert.equal(extractTrashId({ ok: true, data: { receipt: { id: 'tr_02' } } }), 'tr_02')
  assert.equal(extractTrashId({ trashId: 'tr_03' }), 'tr_03')
  assert.equal(extractTrashId({ ok: true }), '')

  const items = trashItemsFrom({
    items: [
      { id: 't1', title: 'Attention', originalPath: 'papers/nlp/attn', deletedAt: '2026-12-12T10:00:00Z' },
      { trash_id: 't2', path: 'papers/cat/co2' },
    ],
  })
  assert.deepEqual(items, [
    { id: 't1', title: 'Attention', originalPath: 'papers/nlp/attn', deletedAt: '2026-12-12T10:00:00Z' },
    { id: 't2', title: 'co2', originalPath: 'papers/cat/co2', deletedAt: '' },
  ])
})

test('citation relations cross-match local vault papers by path, DOI, arXiv ID, and title', () => {
  const vault = papersFrom({
    items: [
      { id: '1', path: 'papers/attn', title: 'Attention Is All You Need', doi: '10.48550/arXiv.1706.03762', arxivId: '1706.03762' },
      { id: '2', path: 'papers/resnet', title: 'Deep Residual Learning for Image Recognition', arxivId: '1512.03385v1' },
    ],
  })
  const relations = relationItemsFrom({
    items: [
      { title: 'Other Title', doi: 'https://doi.org/10.48550/ARXIV.1706.03762', year: '2017' },
      { title: 'ResNet', arxivId: 'arXiv:1512.03385v2', citationCount: 200000 },
      { title: 'External Paper', arxivId: '2401.99999', doi: '10.1000/ext', authors: ['Jane Doe'], year: '2024' },
    ],
  }, vault)

  assert.equal(relations[0].inVault, true)
  assert.equal(relations[0].vaultPath, 'papers/attn')
  assert.equal(relations[1].inVault, true)
  assert.equal(relations[1].vaultPath, 'papers/resnet')
  assert.equal(relations[2].inVault, false)
  assert.equal(relationImportId(relations[2]), '2401.99999')
})

test('view mode, column widths, and venue metric preferences round-trip safely', () => {
  const storage = memoryStorage()
  assert.equal(loadViewMode(storage), 'table')
  saveViewMode('card', storage)
  assert.equal(loadViewMode(storage), 'card')
  saveViewMode('graph', storage)
  assert.equal(loadViewMode(storage), 'graph')

  assert.equal(clampColumnWidth(2), 4.5)
  assert.equal(clampColumnWidth(999), 60)
  saveColumnWidths({ title: 22.5, year: 1.2 }, storage)
  assert.deepEqual(loadColumnWidths(storage), { title: 22.5, year: 4.5 })

  saveVenueMetricPrefs({ order: ['cas', 'ccf'], hidden: ['if'] }, storage)
  assert.deepEqual(loadVenueMetricPrefs(storage), { order: ['cas', 'ccf', 'jcr', 'if'], hidden: ['if'] })
})

test('reading heatmap builds 12x7 grid with accurate read/added counts and intensity levels', () => {
  const now = new Date(2026, 11, 12) // 2026-12-12
  const papers = papersFrom({
    items: [
      { id: '1', state: 'read', addedAt: '2026-12-10T09:00:00Z', readAt: '2026-12-12T10:00:00Z' },
      { id: '2', state: 'read', addedAt: '2026-12-12T08:00:00Z', readAt: '2026-12-12T11:00:00Z' },
      { id: '3', state: 'unread', addedAt: '2026-12-01T12:00:00Z' },
    ],
  })
  const heat = buildReadingHeatmap(papers, 12, now)
  assert.equal(heat.weeks.length, 12)
  assert.ok(heat.weeks.every(week => week.length === 7))
  assert.equal(heat.totalPapers, 3)
  assert.equal(heat.readPapers, 2)
  assert.equal(heat.recentAdded, 3)
  assert.equal(heat.recentRead, 2)
  assert.equal(heat.activeDays, 3)

  const allDays = heat.weeks.flat()
  const dec12 = allDays.find(d => d.date === '2026-12-12')
  assert.ok(dec12)
  assert.equal(dec12.added, 1)
  assert.equal(dec12.read, 2)
  assert.equal(dec12.level, 4)
})

test('requestOnlineSearch uses /api/search/online with rich fields and falls back to /api/discover on 501/404', async () => {
  const calls = []
  const multiRes = await requestOnlineSearch('attention', 'scholarly', async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) })
    return Response.json({
      items: [{
        identifier: '1706.03762',
        title: 'Attention Is All You Need',
        authors: ['Ashish Vaswani'],
        year: 2017,
        venue: 'NeurIPS',
        citationCount: 140000,
        source: 's2',
      }],
    })
  }, 12)
  assert.deepEqual(calls[0], { url: '/agentero/api/search/online', body: { query: 'attention', scope: 'scholarly', limit: 12 } })
  assert.equal(multiRes.fallback, undefined)
  assert.equal(multiRes.scope, 'scholarly')
  assert.equal(multiRes.items[0].venue, 'NeurIPS')
  assert.equal(multiRes.items[0].source, 's2')
  assert.equal(multiRes.items[0].citationCount, 140000)

  const fallbackCalls = []
  const fallbackRes = await requestOnlineSearch('diffusion', 'all', async (url, init) => {
    fallbackCalls.push({ url, body: JSON.parse(init.body) })
    if (url === '/agentero/api/search/online') {
      return Response.json({ error: 'paper search requires 0.20.5', code: 'unsupported' }, { status: 501 })
    }
    return Response.json({ items: [{ identifier: '2006.11239', title: 'DDPM', authors: ['Ho'] }] })
  })
  assert.equal(fallbackCalls.length, 2)
  assert.equal(fallbackCalls[1].url, '/agentero/api/discover')
  assert.equal(fallbackRes.fallback, 'discover')
  assert.equal(fallbackRes.items[0].id, '2006.11239')

  // discoverItems preserves DOI fallback id when identifier absent
  const doiItems = discoverItems({ items: [{ doi: '10.1038/s41586-021-03819-2', title: 'AlphaFold', source: 'openalex' }] })
  assert.equal(doiItems[0].id, '10.1038/s41586-021-03819-2')
  assert.equal(doiItems[0].source, 'openalex')
})

test('parseDownloadOutcome surfaces v0.20.5 PDF unavailability hints without false-alarming when PDF succeeds and TeX is unavailable', () => {
  const paywalled = parseDownloadOutcome({
    paper: 'papers/nature-1',
    assets: [
      { id: 'pdf', outcome: 'unavailable', message: 'paywalled; institution proxy not configured' },
      { id: 'tex', outcome: 'unavailable', message: 'not an arXiv paper' },
    ],
    lines: ['pdf  unavailable — paywalled; institution proxy not configured'],
  })
  assert.equal(paywalled.ok, false)
  assert.equal(paywalled.message, 'paywalled; institution proxy not configured')

  const pdfOkTexMissing = parseDownloadOutcome({
    paper: 'papers/nature-2',
    assets: [
      { id: 'pdf', outcome: 'available', message: '' },
      { id: 'tex', outcome: 'unavailable', message: 'not an arXiv paper' },
    ],
  })
  assert.equal(pdfOkTexMissing.ok, true)
  assert.deepEqual(pdfOkTexMissing.available, ['pdf'])
})
