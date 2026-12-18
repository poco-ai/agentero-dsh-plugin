import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..')

function createObservable(initial) {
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
    listenerCount: () => listeners.size,
  }
}

async function loadPdfClient() {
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
        build.onResolve({
          filter: /^[^./]/,
        }, args => ({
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

function createPdfContext({ activePanelId = null, mounted = createObservable('session-1'), openResourceImpl } = {}) {
  const openers = new Map()
  const selectPanelCalls = []
  const openedResources = []
  const panelInfo = createObservable({ activePanelId })

  const layout = {
    panelInfo,
    selectPanel(panelId) {
      selectPanelCalls.push(panelId)
      panelInfo.set({ activePanelId: panelId })
    },
  }

  const agentero = {
    getVault: async () => ({ path: '/ws/vault', scope: 's1' }),
    request: async () => new Response('{}', { status: 200 }),
    registerOpener(kind, opener) {
      openers.set(kind, opener)
      return () => { openers.delete(kind) }
    },
    open(kind, id) {
      const opener = openers.get(kind)
      if (!opener) return false
      opener(id)
      return true
    },
  }

  const sidebarRight = {
    ...(mounted ? { mounted } : {}),
    openResource(address) {
      if (openResourceImpl) openResourceImpl(address)
      openedResources.push(address)
    },
  }

  const ctx = {
    agentero,
    sidebarRight,
    sidebarRightTabs: { register: () => () => {} },
    sessions: { list: createObservable({ byId: {} }) },
    slots: {
      inject: (_name, factory) => factory(),
      register: () => () => {},
      entries: () => [],
      subscribe: () => () => {},
    },
    locale: {
      register: () => () => {},
      bind: () => key => key,
    },
    effect(fn) {
      return fn() ?? (() => {})
    },
    get(key) {
      if (key === 'layout') return layout
      return undefined
    },
  }

  return { ctx, agentero, layout, sidebarRight, selectPanelCalls, openedResources }
}

test('open("paper", id) switches away from left-sidebar agentero-library and waits for sidebarRight.mounted', async () => {
  const mod = await loadPdfClient()
  const mounted = createObservable(undefined)
  const { ctx, agentero, selectPanelCalls, openedResources } = createPdfContext({
    activePanelId: 'agentero-library',
    mounted,
  })

  mod.apply(ctx)

  const ok = agentero.open('paper', 'papers/1706.03762')
  assert.equal(ok, true)
  assert.deepEqual(selectPanelCalls, [null])
  assert.deepEqual(openedResources, [], 'must wait until sidebarRight.mounted becomes truthy')
  assert.equal(mounted.listenerCount(), 1)

  // Setting mounted to a truthy sessionId triggers openResource and unsubscribes.
  mounted.set('session-1')
  assert.deepEqual(openedResources, ['dsh-resource://agentero-paper/papers/1706.03762'])
  assert.equal(mounted.listenerCount(), 0)
})

test('open("paper", id) opens immediately without selectPanel when already in conversation', async () => {
  const mod = await loadPdfClient()
  const mounted = createObservable('session-1')
  const { ctx, agentero, selectPanelCalls, openedResources } = createPdfContext({
    activePanelId: null,
    mounted,
  })

  mod.apply(ctx)

  assert.equal(agentero.open('paper', 'papers/1706.03762#page=4'), true)
  assert.deepEqual(selectPanelCalls, [])
  assert.deepEqual(openedResources, ['dsh-resource://agentero-paper/papers/1706.03762#page=4'])
  assert.equal(mounted.listenerCount(), 0)
})

test('open("paper", id) cleans up mounted subscription after 1500ms timeout if never mounted', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const mod = await loadPdfClient()
  const mounted = createObservable(undefined)
  const { ctx, agentero, selectPanelCalls, openedResources } = createPdfContext({
    activePanelId: 'agentero-library',
    mounted,
  })

  mod.apply(ctx)
  agentero.open('paper', 'papers/1706.03762')
  assert.deepEqual(selectPanelCalls, [null])
  assert.equal(mounted.listenerCount(), 1)

  t.mock.timers.tick(1500)
  assert.equal(mounted.listenerCount(), 0)
  assert.deepEqual(openedResources, [])
})

test('open("paper", id) falls back to try/catch openResource when sidebarRight.mounted is absent', async () => {
  const mod = await loadPdfClient()
  const { ctx, agentero } = createPdfContext({
    activePanelId: null,
    mounted: null,
    openResourceImpl: () => { throw new Error('unmounted in legacy mock') },
  })

  mod.apply(ctx)
  assert.doesNotThrow(() => agentero.open('paper', 'papers/1706.03762'))
})
