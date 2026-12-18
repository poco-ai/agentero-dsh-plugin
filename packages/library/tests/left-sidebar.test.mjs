import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { en, zh } from '../src/client/locale.ts'

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..')

function createSnapshotStore(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    set(next) {
      value = next
      for (const listener of [...listeners]) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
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
  const code = result.outputFiles[0].text
  const reactStub = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    createContext: (defaultValue) => ({ Provider: 'Provider', Consumer: 'Consumer', _defaultValue: defaultValue }),
    forwardRef: fn => fn,
    memo: fn => fn,
    Fragment: 'Fragment',
    useCallback: fn => fn,
    useContext: ctx => ctx?._defaultValue,
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: fn => fn(),
    useRef: initial => ({ current: initial }),
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  }
  const genericStub = new Proxy(() => null, {
    get: (_t, prop) => {
      if (prop === '__esModule') return true
      if (prop === 'default') return genericStub
      return genericStub
    },
  })
  const customRequire = (id) => {
    if (id === 'react') return reactStub
    if (id === 'react/jsx-runtime') {
      return {
        jsx: (type, props) => ({ type, props }),
        jsxs: (type, props) => ({ type, props }),
        Fragment: 'Fragment',
      }
    }
    if (id === '@deepseek-ai/dsh-client-store') {
      return { createSnapshotStore }
    }
    if (id === 'lucide-react') {
      return new Proxy({}, { get: (_, prop) => props => ({ type: String(prop), props }) })
    }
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
  const fn = new Function('require', 'module', 'exports', code)
  fn(customRequire, mod, mod.exports)
  return mod.exports
}

function createHarnessContext(services = {}) {
  const registeredSlots = []
  const injectedSlots = []
  const rightTabs = []
  const locales = new Map()
  const effects = []

  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return dispose ?? (() => {})
    },
    get(key) {
      return services[key]
    },
    locale: {
      register(ns, dicts) {
        locales.set(ns, dicts)
        return () => { locales.delete(ns) }
      },
      bind(ns) {
        return (key, params) => {
          const raw = locales.get(ns)?.en?.[key] ?? key
          if (!params) return raw
          return raw.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? ''))
        }
      },
    },
    sidebarRightTabs: {
      register(def) {
        rightTabs.push(def)
        return () => {}
      },
    },
    slots: {
      inject(name, factory) {
        injectedSlots.push(name)
        return factory()
      },
      register(options, component) {
        const entry = { options, component }
        registeredSlots.push(entry)
        return () => {}
      },
    },
  }

  return { ctx, registeredSlots, injectedSlots, rightTabs, locales }
}

test('registers left sidebar.panellist and main panel alongside right-sidebar tab', async () => {
  const mod = await loadLibraryClient()
  const { ctx, registeredSlots, injectedSlots, rightTabs } = createHarnessContext()

  mod.apply(ctx)

  assert.equal(rightTabs.length, 1)
  assert.equal(rightTabs[0].id, 'agentero-dsh-library')
  assert.equal(rightTabs[0].kind, 'agentero.library')

  assert.ok(injectedSlots.includes('sidebar.panellist'))
  assert.ok(injectedSlots.includes('main'))
  assert.ok(injectedSlots.includes('sidebar.right.pane.tab'))

  const panelListEntry = registeredSlots.find(entry => entry.options.name === 'sidebar.panellist')
  assert.ok(panelListEntry, 'expected sidebar.panellist registration')
  assert.equal(panelListEntry.options.id, 'agentero-library')
  assert.equal(panelListEntry.options.order, 20)
  assert.equal(panelListEntry.options.locale, 'agentero.library')
  assert.equal(panelListEntry.options.label(), en.title)

  const iconEl = panelListEntry.component({ size: 18, active: true })
  assert.equal(iconEl.type, 'svg')
  assert.equal(iconEl.props.width, 18)
  assert.equal(iconEl.props.height, 18)
  assert.equal(iconEl.props.stroke, 'currentColor')
  assert.equal(iconEl.props.strokeWidth, 1.75)

  const mainEntry = registeredSlots.find(entry => entry.options.name === 'main')
  assert.ok(mainEntry, 'expected main slot registration')
  assert.equal(mainEntry.options.key, 'agentero-library')
  assert.equal(mainEntry.options.locale, 'agentero.library')
  assert.equal(typeof mainEntry.options.inject, 'function')

  const renderedMain = mainEntry.component({ t: k => en[k], ...mainEntry.options.inject() })
  assert.equal(renderedMain.props.surface, 'main')

  const rightTabEntry = registeredSlots.find(entry => entry.options.name === 'sidebar.right.pane.tab')
  assert.ok(rightTabEntry, 'expected sidebar.right.pane.tab registration')
  assert.equal(rightTabEntry.options.key, 'agentero-dsh-library')
})

test('main panel inject face prefers agentero.getActiveWorkspace and subscribeActiveWorkspace when present', async () => {
  const mod = await loadLibraryClient()
  let activeCwd = '/ws/alpha'
  const listeners = new Set()
  const requests = []
  const agentero = {
    open: () => true,
    getActiveWorkspace: () => activeCwd,
    subscribeActiveWorkspace(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getVault: async () => ({ path: activeCwd, name: 'alpha', scope: 's', recentVaults: [], canPick: false }),
    request: async (url, init) => {
      requests.push({ url, workspace: new Headers(init?.headers).get('x-agentero-workspace') })
      return new Response(JSON.stringify({ items: [] }), { status: 200 })
    },
  }
  const { ctx, registeredSlots } = createHarnessContext({ agentero })
  mod.apply(ctx)

  const mainEntry = registeredSlots.find(entry => entry.options.name === 'main')
  const face = mainEntry.options.inject()

  assert.equal(face.getWorkspace(), '/ws/alpha')
  const seen = []
  const unsub = face.subscribeWorkspace(cwd => seen.push(cwd))
  activeCwd = '/ws/beta'
  for (const listener of listeners) listener(activeCwd)
  assert.deepEqual(seen, ['/ws/beta'])
  assert.equal(face.getWorkspace(), '/ws/beta')

  await face.loadPapers()
  assert.equal(requests.length, 1)
  assert.equal(decodeURIComponent(requests[0].workspace), '/ws/beta')
  unsub()
})

test('main panel inject face falls back to uiSession and sessions.list priority and resolves addToChat dynamically', async () => {
  const mod = await loadLibraryClient()
  const uiCurrent = createSnapshotStore({ key: undefined })
  const sessionsList = createSnapshotStore({
    ids: ['s-old', 's-running', 's-subagent', 's-main'],
    byId: {
      's-old': { cwd: '/ws/old', running: false, updatedAt: 500 },
      's-running': { cwd: '/ws/running', running: true, updatedAt: 200 },
      's-subagent': { cwd: '/ws/sub', running: true, origin: 'subagent', updatedAt: 999 },
      's-main': { cwd: '/ws/main', running: false, updatedAt: 100, retainedBy: { mainView: 1 } },
    },
  })

  const posted = []
  const agentero = {
    open: () => true,
    getVault: async () => ({ path: '', name: '', scope: '', recentVaults: [], canPick: false }),
    requestForSession: async (sessionId, url, init) => {
      posted.push({ sessionId, url, body: init?.body ? JSON.parse(init.body) : undefined })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    },
    request: async () => new Response('{}', { status: 200 }),
  }

  const { ctx, registeredSlots } = createHarnessContext({
    agentero,
    uiSession: { adapter: { current: uiCurrent } },
    sessions: { list: sessionsList },
  })
  mod.apply(ctx)

  const mainEntry = registeredSlots.find(entry => entry.options.name === 'main')
  const face = mainEntry.options.inject()
  const seen = []
  const unsub = face.subscribeWorkspace(cwd => seen.push(cwd))

  // 1. retainedBy.mainView > 0 wins when uiSession.adapter.current.key is undefined.
  assert.equal(face.getWorkspace(), '/ws/main')

  // 2. Switching uiSession.adapter.current updates workspace and notifies subscriber.
  uiCurrent.set({ key: 's-running' })
  assert.equal(face.getWorkspace(), '/ws/running')
  assert.deepEqual(seen, ['/ws/running'])

  // 3. Clearing uiSession + mainView falls back to latest running non-subagent session, then latest non-subagent.
  uiCurrent.set({ key: undefined })
  sessionsList.set({
    ids: ['s-old', 's-running', 's-subagent'],
    byId: {
      's-old': { cwd: '/ws/old', running: false, updatedAt: 500 },
      's-running': { cwd: '/ws/running', running: true, updatedAt: 200 },
      's-subagent': { cwd: '/ws/sub', running: true, origin: 'subagent', updatedAt: 999 },
    },
  })
  assert.equal(face.getWorkspace(), '/ws/running')

  sessionsList.set({
    ids: ['s-old', 's-subagent'],
    byId: {
      's-old': { cwd: '/ws/old', running: false, updatedAt: 500 },
      's-subagent': { cwd: '/ws/sub', running: true, origin: 'subagent', updatedAt: 999 },
    },
  })
  assert.equal(face.getWorkspace(), '/ws/old')

  // 4. addToChat uses active session dynamically and throws t('noSession') when none exists.
  await face.addToChat('paper context')
  assert.deepEqual(posted[0], {
    sessionId: 's-old',
    url: '/agentero/api/context',
    body: { sessionId: 's-old', text: 'paper context' },
  })

  sessionsList.set({ ids: [], byId: {} })
  await assert.rejects(face.addToChat('paper context'), new RegExp(en.noSession))
  unsub()
})

test('main panel inject face exposes selectVault and subscribeVaultChange cleanly', async () => {
  const mod = await loadLibraryClient()
  const uiCurrent = createSnapshotStore({ key: 's1' })
  const sessionsList = createSnapshotStore({
    ids: ['s1'],
    byId: { s1: { cwd: '/ws/one' } },
  })
  const listeners = new Set()
  const selectedInputs = []
  const agentero = {
    open: () => true,
    getVault: async () => ({ path: '/ws/one', name: 'one', scope: 's1', recentVaults: [], availableVaults: [], canPick: false }),
    selectVault: async (input) => {
      selectedInputs.push(input)
      return { path: input.path ?? '/ws/one', name: 'two', scope: 's2', recentVaults: [], availableVaults: [], canPick: false }
    },
    subscribeVaultChange: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    requestForSession: async () => new Response('{}', { status: 200 }),
    request: async () => new Response('{}', { status: 200 }),
  }

  const { ctx, registeredSlots } = createHarnessContext({
    agentero,
    uiSession: { adapter: { current: uiCurrent } },
    sessions: { list: sessionsList },
  })
  mod.apply(ctx)

  const mainEntry = registeredSlots.find(entry => entry.options.name === 'main')
  const face = mainEntry.options.inject()
  assert.equal(typeof face.selectVault, 'function')
  assert.equal(typeof face.subscribeVaultChange, 'function')

  let changed = 0
  const unsub = face.subscribeVaultChange(() => { changed += 1 })
  const res = await face.selectVault({ path: '/ws/two', followWorkspace: false })
  assert.equal(res.path, '/ws/two')
  assert.deepEqual(selectedInputs, [{ path: '/ws/two', followWorkspace: false }])
  for (const l of listeners) l()
  assert.equal(changed, 1)
  unsub()
  assert.equal(listeners.size, 0)
})

test('zh and en locale dictionaries include synced non-empty left-sidebar and workspace empty-state keys', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  for (const key of ['workspaceInitTitle', 'workspaceInitHint', 'workspaceSelectTitle', 'workspaceSelectHint']) {
    assert.equal(typeof zh[key], 'string')
    assert.equal(typeof en[key], 'string')
    assert.notEqual(zh[key].trim(), '')
    assert.notEqual(en[key].trim(), '')
  }
})
