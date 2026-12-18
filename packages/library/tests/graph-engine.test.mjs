import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { en, zh } from '../src/client/locale.ts'

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..')

async function loadGraphModule() {
  const result = await esbuild.build({
    absWorkingDir: pkgDir,
    entryPoints: ['src/client/graph/index.ts'],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    write: false,
    logLevel: 'silent',
    plugins: [{
      name: 'stub-react',
      setup(build) {
        build.onResolve({ filter: /^react$/ }, args => ({
          path: args.path,
          external: true,
        }))
      },
    }],
  })
  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', result.outputFiles[0].text)
  fn(id => id === 'react' ? { useSyncExternalStore: (_sub, snap) => snap() } : {}, mod, mod.exports)
  return mod.exports
}

async function loadLibraryClient() {
  const result = await esbuild.build({
    absWorkingDir: pkgDir,
    entryPoints: ['src/client/index.ts'],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    plugins: [{
      name: 'stub-externals',
      setup(build) {
        build.onResolve({ filter: /^[^./]/ }, args => ({
          path: args.path,
          external: true,
        }))
      },
    }],
  })
  const reactStub = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    forwardRef: fn => fn,
    memo: fn => fn,
    Fragment: 'Fragment',
    useCallback: fn => fn,
    useEffect: () => {},
    useImperativeHandle: () => {},
    useMemo: fn => fn(),
    useRef: initial => ({ current: initial }),
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useSyncExternalStore: (_sub, snap) => snap(),
  }
  const genericStub = new Proxy(() => null, {
    get: (_t, prop) => (prop === '__esModule' ? true : prop === 'default' ? genericStub : genericStub),
  })
  const customRequire = (id) => {
    if (id === 'react') return reactStub
    if (id === 'react/jsx-runtime') return { jsx: (t, p) => ({ type: t, props: p }), jsxs: (t, p) => ({ type: t, props: p }), Fragment: 'Fragment' }
    if (id === '@deepseek-ai/dsh-client-store') return { createSnapshotStore: initial => ({ getSnapshot: () => initial, set: () => {}, subscribe: () => () => {} }) }
    if (id === 'lucide-react') return new Proxy({}, { get: (_, prop) => props => ({ type: String(prop), props }) })
    if (id === 'radix-ui') {
      const comp = ({ children }) => children ?? null
      const group = new Proxy({}, { get: () => comp })
      return new Proxy({}, { get: () => group })
    }
    if (id === 'clsx') {
      const clsx = (...args) => args.filter(Boolean).join(' ')
      return { clsx, default: clsx }
    }
    if (id === 'tailwind-merge') return { twMerge: (...args) => args.filter(Boolean).join(' ') }
    if (id === 'class-variance-authority') return { cva: () => () => '' }
    return genericStub
  }
  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', result.outputFiles[0].text)
  fn(customRequire, mod, mod.exports)
  return mod.exports
}

function makeSnapshot() {
  return {
    nodes: [
      {
        kind: 'paper',
        id: 'papers/vaswani17',
        path: 'papers/vaswani17',
        title: 'Attention Is All You Need',
        authors: ['Ashish Vaswani'],
        year: 2017,
        venue: 'NeurIPS',
        citationCount: 120000,
        paperNotesCount: 1,
        mainNotePath: 'papers/vaswani17/NOTES.md',
        pdfPath: 'papers/vaswani17/paper.pdf',
        tags: ['transformer'],
        doi: '10.48550/arXiv.1706.03762',
        arxivId: '1706.03762',
        excerpt: 'The dominant sequence transduction models...',
      },
      {
        kind: 'paper',
        id: 'papers/devlin19',
        path: 'papers/devlin19',
        title: 'BERT: Pre-training of Deep Bidirectional Transformers',
        authors: ['Jacob Devlin'],
        year: 2019,
        venue: 'NAACL',
        citationCount: 90000,
        paperNotesCount: 0,
        mainNotePath: null,
        pdfPath: 'papers/devlin19/paper.pdf',
        tags: ['pretraining'],
        doi: null,
        arxivId: '1810.04805',
        excerpt: null,
      },
      {
        kind: 'paper',
        id: 'papers/brown20',
        path: 'papers/brown20',
        title: 'Language Models are Few-Shot Learners',
        authors: ['Tom Brown'],
        year: 2020,
        venue: 'NeurIPS',
        citationCount: 45000,
        paperNotesCount: 0,
        mainNotePath: null,
        pdfPath: null,
        tags: [],
        doi: null,
        arxivId: '2005.14165',
        excerpt: null,
      },
      {
        kind: 'paper_note',
        id: 'papers/vaswani17/NOTES.md',
        path: 'papers/vaswani17/NOTES.md',
        parentPaperId: 'papers/vaswani17',
        title: 'Reading Notes',
        isMainNote: true,
        tags: ['attention'],
        excerpt: 'Self-attention scales quadratically.',
      },
      {
        kind: 'note',
        id: 'notes/transformers.md',
        path: 'notes/transformers.md',
        title: 'Transformers Overview',
        tags: ['architecture'],
        excerpt: 'Notes on self-attention.',
      },
      {
        kind: 'note',
        id: 'notes/scaling.md',
        path: 'notes/scaling.md',
        title: 'Scaling Laws',
        tags: [],
        excerpt: null,
      },
      {
        kind: 'ghost',
        id: 'ghost:bahdanau14',
        title: 'Neural Machine Translation by Jointly Learning to Align and Translate',
        authors: ['Dzmitry Bahdanau'],
        year: 2014,
        venue: 'ICLR',
        doi: null,
        arxivId: '1409.0473',
        url: null,
        identifier: '1409.0473',
        coCitedBy: ['papers/vaswani17', 'papers/devlin19'],
      },
    ],
    edges: [
      {
        source: 'papers/devlin19',
        target: 'papers/vaswani17',
        kind: 'citation',
        label: null,
        viaPaperNote: null,
        weight: 1,
      },
      {
        source: 'papers/brown20',
        target: 'papers/devlin19',
        kind: 'citation',
        label: null,
        viaPaperNote: null,
        weight: 1,
      },
      {
        source: 'papers/vaswani17',
        target: 'ghost:bahdanau14',
        kind: 'citation',
        label: null,
        viaPaperNote: null,
        weight: 1,
      },
      {
        source: 'papers/devlin19',
        target: 'ghost:bahdanau14',
        kind: 'citation',
        label: null,
        viaPaperNote: null,
        weight: 1,
      },
      {
        source: 'papers/vaswani17/NOTES.md',
        target: 'papers/vaswani17',
        kind: 'paper_note_link',
        label: null,
        viaPaperNote: null,
        weight: 1,
      },
      {
        source: 'notes/transformers.md',
        target: 'papers/vaswani17',
        kind: 'bridge',
        label: '[[vaswani17/NOTES]]',
        viaPaperNote: 'papers/vaswani17/NOTES.md',
        weight: 1,
      },
      {
        source: 'notes/scaling.md',
        target: 'notes/transformers.md',
        kind: 'wikilink',
        label: '[[transformers]]',
        viaPaperNote: null,
        weight: 1,
      },
    ],
    totalGhostCandidates: 1,
  }
}

test('computeActiveGraph supports global vs local BFS depth 1/2, layer toggles, and paper-note folding', async () => {
  const { computeActiveGraph, DEFAULT_GRAPH_FILTERS } = await loadGraphModule()
  const snapshot = makeSnapshot()

  // Default global: only papers (showNotes=false, showGhosts=false, expandPaperNotes=false)
  const defaultGlobal = computeActiveGraph(snapshot, {
    filters: DEFAULT_GRAPH_FILTERS,
    scope: 'global',
    focusNodeId: null,
    depth: 1,
    searchQuery: '',
  })
  assert.deepEqual(
    defaultGlobal.nodes.map(n => n.id),
    ['papers/vaswani17', 'papers/devlin19', 'papers/brown20'],
  )
  assert.equal(defaultGlobal.edges.length, 2)

  // Local BFS depth 1 around vaswani17 excludes brown20 (2 hops away)
  const localDepth1 = computeActiveGraph(snapshot, {
    filters: DEFAULT_GRAPH_FILTERS,
    scope: 'local',
    focusNodeId: 'papers/vaswani17',
    depth: 1,
    searchQuery: '',
  })
  assert.deepEqual(
    localDepth1.nodes.map(n => n.id),
    ['papers/vaswani17', 'papers/devlin19'],
  )

  // Local BFS depth 2 around vaswani17 reaches brown20
  const localDepth2 = computeActiveGraph(snapshot, {
    filters: DEFAULT_GRAPH_FILTERS,
    scope: 'local',
    focusNodeId: 'papers/vaswani17',
    depth: 2,
    searchQuery: '',
  })
  assert.deepEqual(
    localDepth2.nodes.map(n => n.id),
    ['papers/vaswani17', 'papers/devlin19', 'papers/brown20'],
  )

  // Folded paper_note bridge targets parent paper when showNotes=true and expandPaperNotes=false
  const foldedBridge = computeActiveGraph(snapshot, {
    filters: { ...DEFAULT_GRAPH_FILTERS, showNotes: true, expandPaperNotes: false },
    scope: 'global',
    focusNodeId: null,
    depth: 1,
    searchQuery: '',
  })
  const foldedEdge = foldedBridge.edges.find(e => e.kind === 'bridge')
  assert.ok(foldedEdge)
  assert.equal(foldedEdge.source, 'notes/transformers.md')
  assert.equal(foldedEdge.target, 'papers/vaswani17')

  // Unfolded paper_note rewires viaPaperNote bridge to paper_note and reveals paper_note_link
  const unfoldedBridge = computeActiveGraph(snapshot, {
    filters: { ...DEFAULT_GRAPH_FILTERS, showNotes: true, expandPaperNotes: true, showGhosts: true },
    scope: 'global',
    focusNodeId: null,
    depth: 1,
    searchQuery: '',
  })
  assert.ok(unfoldedBridge.nodeMap.has('papers/vaswani17/NOTES.md'))
  assert.ok(unfoldedBridge.nodeMap.has('ghost:bahdanau14'))
  const rewiredEdge = unfoldedBridge.edges.find(e => e.kind === 'bridge')
  assert.ok(rewiredEdge)
  assert.equal(rewiredEdge.target, 'papers/vaswani17/NOTES.md')
  assert.ok(unfoldedBridge.edges.some(e => e.kind === 'paper_note_link'))

  // Edge filter toggles + search query matching
  const searchAndNoCitations = computeActiveGraph(snapshot, {
    filters: { ...DEFAULT_GRAPH_FILTERS, showNotes: true, showCitations: false },
    scope: 'global',
    focusNodeId: null,
    depth: 1,
    searchQuery: 'vaswani',
  })
  assert.equal(searchAndNoCitations.edges.some(e => e.kind === 'citation'), false)
  assert.equal(searchAndNoCitations.searchMatches.has('papers/vaswani17'), true)
  assert.equal(searchAndNoCitations.searchMatches.has('papers/devlin19'), false)
})

test('computeLineageLayout orders years asc/desc and splits dense year bands into sub-rows', async () => {
  const {
    computeActiveGraph,
    computeLineageLayout,
    DEFAULT_GRAPH_FILTERS,
    parsePaperMonth,
  } = await loadGraphModule()

  const papers = []
  for (let i = 0; i < 9; i += 1) {
    const month = String((i % 9) + 1).padStart(2, '0')
    papers.push({
      kind: 'paper',
      id: `papers/p2024_${i}`,
      path: `papers/p2024_${i}`,
      title: `Paper 2024-${i}`,
      authors: ['Author'],
      year: 2024,
      venue: null,
      citationCount: 100 - i,
      paperNotesCount: 0,
      mainNotePath: null,
      pdfPath: null,
      tags: [],
      doi: null,
      arxivId: `24${month}.0000${i}`,
      excerpt: null,
    })
  }
  papers.push(
    {
      kind: 'paper',
      id: 'papers/p2018',
      path: 'papers/p2018',
      title: 'Older Paper',
      authors: ['Author'],
      year: 2018,
      venue: null,
      citationCount: 500,
      paperNotesCount: 0,
      mainNotePath: null,
      pdfPath: null,
      tags: [],
      doi: null,
      arxivId: null,
      excerpt: null,
    },
    {
      kind: 'paper',
      id: 'papers/unknown',
      path: 'papers/unknown',
      title: 'Undated Paper',
      authors: ['Author'],
      year: null,
      venue: null,
      citationCount: 1,
      paperNotesCount: 0,
      mainNotePath: null,
      pdfPath: null,
      tags: [],
      doi: null,
      arxivId: null,
      excerpt: null,
    },
    {
      kind: 'note',
      id: 'notes/idea.md',
      path: 'notes/idea.md',
      title: 'Idea Note',
      tags: [],
      excerpt: null,
    },
  )

  const snapshot = {
    nodes: papers,
    edges: [
      {
        source: 'notes/idea.md',
        target: 'papers/p2018',
        kind: 'bridge',
        label: null,
        viaPaperNote: null,
        weight: 1,
      },
    ],
    totalGhostCandidates: 0,
  }

  const active = computeActiveGraph(snapshot, {
    filters: { ...DEFAULT_GRAPH_FILTERS, showNotes: true },
    scope: 'global',
    focusNodeId: null,
    depth: 1,
    searchQuery: '',
  })

  // Narrow viewport forces adaptive row splitting and month bucketing inside 2024
  const ascLayout = computeLineageLayout(active, null, 640, 500, {
    direction: 'asc',
    nodeStyle: 'year-bubble',
  })
  assert.equal(ascLayout.hasPapers, true)
  assert.equal(ascLayout.hasNotes, true)
  assert.ok(ascLayout.yearBands.length >= 3)
  assert.ok(ascLayout.targets.get('papers/p2018').y < ascLayout.targets.get('papers/p2024_0').y)
  assert.ok(ascLayout.targets.get('papers/p2024_8').y < ascLayout.targets.get('papers/unknown').y)
  // Note track is placed to the right of the widest paper row
  assert.ok(ascLayout.targets.get('notes/idea.md').x > ascLayout.targets.get('papers/p2018').x)

  const descLayout = computeLineageLayout(active, null, 640, 500, {
    direction: 'desc',
    nodeStyle: 'compact-pill',
  })
  assert.ok(descLayout.targets.get('papers/p2024_0').y < descLayout.targets.get('papers/p2018').y)
  assert.ok(descLayout.targets.get('papers/p2018').y < descLayout.targets.get('papers/unknown').y)

  assert.equal(parsePaperMonth('2024-06-15', null), 6)
  assert.equal(parsePaperMonth(null, 'arXiv:2311.01234'), 11)
  assert.equal(parsePaperMonth('2024', null), null)
})

test('node style persistence round-trips cleanly without zustand', async () => {
  const { readGraphNodeStyle, writeGraphNodeStyle, DEFAULT_GRAPH_NODE_STYLE } = await loadGraphModule()
  const store = new Map()
  const storage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => { store.set(key, value) },
  }
  assert.equal(readGraphNodeStyle(storage), DEFAULT_GRAPH_NODE_STYLE)
  writeGraphNodeStyle('compact-pill', storage)
  assert.equal(readGraphNodeStyle(storage), 'compact-pill')
})

test('LibraryFace wires loadGraph and translateText with envelope support', async () => {
  const mod = await loadLibraryClient()
  const registeredSlots = []
  const requests = []
  const agentero = {
    open: () => true,
    getActiveWorkspace: () => '/ws/graph',
    getVault: async () => ({ path: '/ws/graph', name: 'graph', scope: 's', recentVaults: [], canPick: false }),
    request: async (url, init) => {
      requests.push({ url, method: init?.method ?? 'GET', body: init?.body })
      if (url === '/agentero/api/graph') {
        return new Response(JSON.stringify({ nodes: [], edges: [], totalGhostCandidates: 0 }), { status: 200 })
      }
      if (url === '/agentero/api/translate') {
        return new Response(JSON.stringify({ data: { text: '你好' } }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    },
  }
  const ctx = {
    effect: fn => fn() ?? (() => {}),
    get: key => (key === 'agentero' ? agentero : undefined),
    locale: { register: () => () => {}, bind: () => k => en[k] ?? k },
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_name, factory) => factory(),
      register: (options, component) => { registeredSlots.push({ options, component }); return () => {} },
    },
  }
  mod.apply(ctx)
  const mainEntry = registeredSlots.find(s => s.options.name === 'main')
  const face = mainEntry.options.inject()

  const snapshot = await face.loadGraph()
  assert.deepEqual(snapshot, { nodes: [], edges: [], totalGhostCandidates: 0 })

  const translated = await face.translateText('Hello')
  assert.equal(translated, '你好')
  assert.equal(requests[0].url, '/agentero/api/graph')
  assert.equal(requests[1].url, '/agentero/api/translate')
  assert.equal(requests[1].method, 'POST')
})

test('zh and en graph locale keys stay synchronized with Motif terminology', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  assert.equal(zh.viewGraph, '图谱')
  assert.equal(zh.graphLayoutLineage, '时间轴')
  assert.equal(zh.graphScopeLocal, '局部')
  assert.equal(zh.graphScopeGlobal, '全局')
  assert.equal(zh.graphSizeDegree, '关联数')
  assert.equal(zh.graphSizeCitations, '被引次数')
  assert.equal(zh.graphStyleYearBubble, '学术气泡')
  assert.equal(zh.graphStyleCompactPill, '一体胶囊')
  assert.equal(zh.graphRelatedPapers, '最相关论文')
})
