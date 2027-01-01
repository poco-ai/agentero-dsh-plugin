import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { chmod, mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isAllowedApiHost } from '../src/api-host.ts'

let hostModulePromise

async function loadHostModule() {
  if (hostModulePromise !== undefined) return hostModulePromise
  hostModulePromise = (async () => {
    const { build } = await import('esbuild')
    const dir = await mkdtemp(path.join(tmpdir(), 'agentero-host-api-test-'))
    after(() => rm(dir, { recursive: true, force: true }))
    const outfile = path.join(dir, 'index.mjs')
    const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/index.ts')
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      banner: { js: "import { createRequire as nodeRequire } from 'node:module'; const require = nodeRequire(import.meta.url)" },
      logLevel: 'error',
    })
    return import(pathToFileURL(outfile).href)
  })()
  return hostModulePromise
}

function sendHttpRequest(port, reqPath, headers = {}, options = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: reqPath,
        method: options.method ?? 'GET',
        headers,
      },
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
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

test('accepts loopback host headers', () => {
  for (const host of ['127.0.0.1', '127.0.0.1:3080', 'localhost', 'LocalHost:3080', '[::1]', '[::1]:3080']) {
    assert.equal(isAllowedApiHost(host, '127.0.0.1'), true, host)
  }
})

test('accepts the configured bind host', () => {
  assert.equal(isAllowedApiHost('192.168.1.20:3080', '192.168.1.20'), true)
  assert.equal(isAllowedApiHost('10.0.0.8', '10.0.0.8'), true)
  assert.equal(isAllowedApiHost('[fe80::1]:3080', 'fe80::1'), true)
})

test('rejects other hosts and wildcard binds', () => {
  assert.equal(isAllowedApiHost('192.168.1.21:3080', '192.168.1.20'), false)
  assert.equal(isAllowedApiHost('evil.example', '192.168.1.20'), false)
  assert.equal(isAllowedApiHost('192.168.1.20:3080', '0.0.0.0'), false)
  assert.equal(isAllowedApiHost('192.168.1.20', '::'), false)
  assert.equal(isAllowedApiHost('nas.local:3080', '192.168.1.20'), false)
  assert.equal(isAllowedApiHost(undefined, '192.168.1.20'), false)
})

test('HTTP admission supports DSH 0.3 peer, DSH 0.2 connection.requestRejection, and loopback fallback', async () => {
  const { apply } = await loadHostModule()
  let registeredRoute
  let cleanup
  let nextPeer
  let nextConnection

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
    get(service) {
      if (service === 'connection') return nextConnection
      return undefined
    },
    effect(fn) {
      cleanup = fn()
    },
  }

  apply(fakeCtx, { followWorkspace: true, vault: '', agenteroBin: 'nonexistent-agentero-bin-for-test' })
  const server = createServer((req, res) => registeredRoute.handler(req, res, nextPeer))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  try {
    // 1. Loopback fallback when neither peer nor connection.requestRejection is present
    nextPeer = undefined
    nextConnection = undefined
    const loopbackOk = await sendHttpRequest(port, '/agentero/api/vault', { host: `127.0.0.1:${port}` })
    assert.equal(loopbackOk.status, 200)

    const nonLoopbackRejected = await sendHttpRequest(port, '/agentero/api/vault', { host: 'proxy.example.com' })
    assert.equal(nonLoopbackRejected.status, 403)

    // 2. DSH 0.3 peer admission bypasses loopback-only Host check (e.g., behind reverse proxy / trustedHosts)
    nextPeer = { principal: { kind: 'owner' } }
    nextConnection = {
      requestRejection() {
        throw new Error('requestRejection should not run when peer is already authenticated')
      },
    }
    const peerAllowed = await sendHttpRequest(port, '/agentero/api/vault', { host: 'proxy.example.com' })
    assert.equal(peerAllowed.status, 200)

    // 3. DSH 0.2 connection.requestRejection delegates 401/403 and skips isAllowedApiHost when admitted
    nextPeer = undefined
    nextConnection = {
      requestRejection: () => 401,
    }
    const dsh02Unauth = await sendHttpRequest(port, '/agentero/api/vault', { host: `127.0.0.1:${port}` })
    assert.equal(dsh02Unauth.status, 401)
    assert.equal(dsh02Unauth.json?.error, 'unauthorized')

    nextConnection = {
      requestRejection: () => 403,
    }
    const dsh02Forbidden = await sendHttpRequest(port, '/agentero/api/vault', { host: `127.0.0.1:${port}` })
    assert.equal(dsh02Forbidden.status, 403)
    assert.equal(dsh02Forbidden.json?.error, 'forbidden')

    nextConnection = {
      requestRejection: () => undefined,
    }
    const dsh02Admitted = await sendHttpRequest(port, '/agentero/api/vault', { host: 'proxy.example.com' })
    assert.equal(dsh02Admitted.status, 200)
  } finally {
    cleanup?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('cold sessions keep their own directory when the DSH 0.4 workspace changes', async () => {
  const { resolveSessionWorkspaceCwd } = await loadHostModule()
  let disposed = false
  const services = {
    workspaceRegistry: {
      list: () => [{ defaultEnvironmentId: 'env', sessionIds: ['s'] }],
      environments: { mainDirectory: () => '/work/new' },
    },
    sessionQuery: {
      observeSession: async () => ({ header: { cwd: '/work/original' }, [Symbol.dispose]() { disposed = true } }),
    },
  }
  const ctx = { get: key => services[key] }
  assert.equal(await resolveSessionWorkspaceCwd(ctx, undefined, 's'), '/work/original')
  assert.ok(disposed)
})

test('host resolves session summaries, legacy and DSH 0.4 workspaces, and workspaceInitError', async () => {
  const { apply } = await loadHostModule()
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agentero-host-dsh03-')))
  const wsSessionsObj = path.join(root, 'ws-sessions-obj')
  const wsBareArray = path.join(root, 'ws-bare-array')
  const wsRegistryFallback = path.join(root, 'ws-registry')
  const wsUninitialized = path.join(root, 'ws-uninit')
  for (const dir of [wsSessionsObj, wsBareArray, wsRegistryFallback]) {
    await mkdir(path.join(dir, '.agentero'), { recursive: true })
    await writeFile(path.join(dir, '.agentero', 'catalog.sqlite'), '')
  }
  await mkdir(wsUninitialized, { recursive: true })

  let registeredRoute
  let cleanup
  let scListImpl = async () => ({ sessions: [{ sessionId: 's1', cwd: wsSessionsObj, running: true, updatedAt: 10 }] })
  let registryEntries = []
  const directories = new Map([['env-a', wsSessionsObj], ['env-b', wsRegistryFallback]])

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
    get(service) {
      if (service === 'sessionController') return { list: () => scListImpl() }
      if (service === 'workspaceRegistry') return {
        list: () => registryEntries,
        environments: { mainDirectory: id => directories.get(id) },
      }
      return undefined
    },
    effect(fn) {
      cleanup = fn()
    },
  }

  apply(fakeCtx, { followWorkspace: true, vault: '', agenteroBin: path.join(root, 'missing-agentero-cli') })
  const server = createServer((req, res) => registeredRoute.handler(req, res, { principal: { kind: 'owner' } }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  try {
    // 1. `{ sessions: [...] }` with `sessionId`
    const res1 = await sendHttpRequest(port, '/agentero/api/vault?sessionId=s1', { host: `127.0.0.1:${port}` })
    assert.equal(res1.status, 200)
    assert.equal(res1.json?.path, wsSessionsObj)
    assert.equal(res1.json?.source, 'workspace')

    // 2. Bare `SessionSummary[]` array
    scListImpl = async () => [{ id: 's2', cwd: wsBareArray, running: false, updatedAt: 20 }]
    const res2 = await sendHttpRequest(port, '/agentero/api/vault', { host: `127.0.0.1:${port}` })
    assert.equal(res2.status, 200)
    assert.equal(res2.json?.path, wsBareArray)

    // 3. `workspaceRegistry.list()` fallback when sessionController returns no sessions with cwd
    scListImpl = async () => ({ items: [{ id: 's3' }] })
    registryEntries = [{ path: wsRegistryFallback, sessionIds: ['s3'] }]
    const res3 = await sendHttpRequest(port, '/agentero/api/vault', { host: `127.0.0.1:${port}` })
    assert.equal(res3.status, 200)
    assert.equal(res3.json?.path, wsRegistryFallback)

    // DSH 0.4 stores directories on environments. A named session must use its own workspace.
    registryEntries = [
      { defaultEnvironmentId: 'env-a', sessionIds: ['s1'] },
      { defaultEnvironmentId: 'env-b', sessionIds: ['s3'] },
    ]
    const vaultFor = async (sid = '') => {
      const response = await sendHttpRequest(port, '/agentero/api/vault', {
        host: `127.0.0.1:${port}`,
        'x-agentero-session': sid,
      })
      assert.equal(response.status, 200)
      assert.equal(response.json.source, 'workspace')
      return response.json.path
    }
    assert.equal(await vaultFor('s3'), wsRegistryFallback)
    assert.equal(await vaultFor(), wsSessionsObj)
    directories.set('env-b', wsBareArray)
    assert.equal(await vaultFor('s3'), wsBareArray)

    // A session can remain in its original directory after the workspace is edited.
    scListImpl = async () => ({ items: [{ id: 's3', cwd: wsSessionsObj }] })
    assert.equal(await vaultFor('s3'), wsSessionsObj)

    // 4. `workspaceInitError` surfaced on GET /agentero/api/vault when initVault fails
    const res4 = await sendHttpRequest(
      port,
      `/agentero/api/vault?workspace=${encodeURIComponent(wsUninitialized)}`,
      { host: `127.0.0.1:${port}` },
    )
    assert.equal(res4.status, 200)
    assert.equal(res4.json?.path, '')
    assert.equal(res4.json?.source, 'none')
    assert.equal(typeof res4.json?.workspaceInitError, 'string')
    assert.ok(res4.json.workspaceInitError.length > 0)
  } finally {
    cleanup?.()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  }
})

test('client resolves active workspace without sidebarRight, subscribes to switches, and avoids stale empty vault cache', async () => {
  const { build } = await import('esbuild')
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'agentero-host-client-test-')))
  const outfile = path.join(dir, 'client.mjs')
  const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/client/index.ts')
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    banner: { js: "import { createRequire as nodeRequire } from 'node:module'; const require = nodeRequire(import.meta.url)" },
    logLevel: 'error',
    plugins: [{
      name: 'client-test-stubs',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /\.css$/ }, args => ({ path: args.path, namespace: 'css-stub' }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({ contents: '', loader: 'js' }))
        pluginBuild.onResolve({ filter: /^lucide-react$/ }, args => ({ path: args.path, namespace: 'lucide-stub' }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'lucide-stub' }, () => ({
          contents: 'const Icon = () => null; module.exports = new Proxy({}, { get: () => Icon });',
          loader: 'js',
        }))
        pluginBuild.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, args => ({ path: args.path, namespace: 'react-stub' }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'react-stub' }, () => ({
          contents: `
            const noop = () => () => null;
            export const forwardRef = noop;
            export const createElement = noop;
            export const createContext = () => ({ Provider: noop });
            export const useContext = () => ({});
            export const useLayoutEffect = () => {};
            export const flushSync = (fn) => fn?.();
            export const useEffect = () => {};
            export const useRef = (v) => ({ current: v });
            export const useState = (v) => [v, () => {}];
            export const useCallback = (fn) => fn;
            export const useMemo = (fn) => fn();
            export const Fragment = () => null;
            export const jsx = noop;
            export const jsxs = noop;
            export default { forwardRef, createElement, createContext, useContext, useEffect, useRef, useState, useCallback, useMemo, Fragment };
          `,
          loader: 'js',
        }))
        pluginBuild.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, args => ({ path: args.path, namespace: 'primitives-stub' }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'primitives-stub' }, () => ({
          contents: `
            export function settingsTextField(field) { return { field }; }
            export class SettingsFormModel {
              bind(fn) { return { getSnapshot: fn, subscribe: () => () => {} }; }
              shell() { return { available: true, writable: true, saving: false, dirty: false, invalid: false, failed: false }; }
              field() { return { text: '', overridden: false }; }
              actions() { return { edit() {}, resetField() {}, discard() {}, save() {} }; }
              dispose() {}
            }
          `,
          loader: 'js',
        }))
      },
    }],
  })

  const origFetch = globalThis.fetch
  try {
    const clientMod = await import(pathToFileURL(outfile).href)
    const createStore = (initial) => {
      let value = initial
      const listeners = new Set()
      return {
        getSnapshot: () => value,
        subscribe(fn) {
          listeners.add(fn)
          return () => listeners.delete(fn)
        },
        set(next) {
          value = next
          for (const fn of listeners) fn()
        },
      }
    }

    const sidebarMounted = createStore(undefined)
    const uiCurrent = createStore({ key: 's1' })
    const sessionsList = createStore({
      byId: {
        s1: { id: 's1', cwd: '/ws/one', origin: 'user', running: false, updatedAt: 10 },
        s2: { id: 's2', cwd: '/ws/two', origin: 'user', running: true, updatedAt: 20 },
        sub: { id: 'sub', cwd: '/ws/sub', origin: 'subagent', running: true, updatedAt: 99 },
      },
    })

    let vaultResponse = {
      path: '',
      name: '',
      scope: 'empty-scope',
      source: 'none',
      workspacePath: '/ws/one',
      workspaceInitError: 'CLI missing',
      recentVaults: [],
      canPick: false,
    }
    const vaultFetches = []
    globalThis.fetch = async (url, init) => {
      vaultFetches.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers).entries()) })
      if (String(url) === '/agentero/api/cli/install') {
        return new Response(JSON.stringify({ available: true, supported: true, installing: false }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify(vaultResponse), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    const provided = {}
    const registeredSlots = []
    const ctx = {
      locale: {
        register: () => () => {},
        bind: () => key => key,
      },
      slots: {
        inject: (_name, fn) => fn(),
        register: (def) => {
          registeredSlots.push(def)
          return () => {}
        },
      },
      configForms: {
        get: () => ({
          get: () => ({}),
          subscribe: () => () => {},
          mutate: async () => {},
        }),
      },
      effect: (fn) => fn(),
      provide: (k, v) => { provided[k] = v },
      get(name) {
        if (name === 'sidebarRight') return { mounted: sidebarMounted }
        if (name === 'uiSession') return { adapter: { current: uiCurrent } }
        if (name === 'sessions') return { list: sessionsList }
        return undefined
      },
    }

    clientMod.apply(ctx)
    const agentero = provided.agentero
    assert.ok(agentero)

    // 1. Resolves active workspace via uiSession.adapter.current when sidebarRight is unmounted
    assert.equal(agentero.getActiveWorkspace(), '/ws/one')

    // 2. Subscribes to active workspace switches across uiSession & sessions.list
    const seen = []
    const unsub = agentero.subscribeActiveWorkspace(cwd => seen.push(cwd))
    uiCurrent.set({ key: 's2' })
    assert.equal(agentero.getActiveWorkspace(), '/ws/two')
    // When uiCurrent clears, falls back to sessions.list scan (running non-subagent s2, never subagent)
    uiCurrent.set({ key: undefined })
    assert.equal(agentero.getActiveWorkspace(), '/ws/two')
    sessionsList.set({
      byId: {
        s1: { id: 's1', cwd: '/ws/one', origin: 'user', running: false, updatedAt: 30, retainedBy: { mainView: 1 } },
        s2: { id: 's2', cwd: '/ws/two', origin: 'user', running: true, updatedAt: 20 },
        sub: { id: 'sub', cwd: '/ws/sub', origin: 'subagent', running: true, updatedAt: 99 },
      },
    })
    assert.equal(agentero.getActiveWorkspace(), '/ws/one')
    assert.deepEqual(seen, ['/ws/two', '/ws/one'])
    unsub()

    // 3. Empty vault (`path === ''`) is not pinned stale in vaultByWorkspace
    const first = await agentero.getVault()
    assert.equal(first.path, '')
    assert.equal(first.workspaceInitError, 'CLI missing')

    vaultResponse = {
      path: '/ws/one',
      name: 'one',
      scope: 'scope-one',
      source: 'workspace',
      workspacePath: '/ws/one',
      recentVaults: [],
      canPick: false,
    }
    const second = await agentero.getVault()
    assert.equal(second.path, '/ws/one')

    // 4. installCli() clears vaultByWorkspace so subsequent requests re-resolve
    const settingsEntry = registeredSlots.find(s => s.name === 'settings.section')
    assert.ok(settingsEntry)
    const face = settingsEntry.inject()
    await face.installCli()
    vaultResponse = {
      path: '/ws/one-new',
      name: 'one-new',
      scope: 'scope-one-new',
      source: 'workspace',
      workspacePath: '/ws/one',
      recentVaults: [],
      canPick: false,
    }
    const afterInstall = await agentero.getVault()
    assert.equal(afterInstall.path, '/ws/one-new')
  } finally {
    globalThis.fetch = origFetch
    await rm(dir, { recursive: true, force: true })
  }
})

test('host skips vault init and falls back to CLI-discovered vault for non-empty non-vault workspaces', async () => {
  if (process.platform === 'win32') return
  const { apply } = await loadHostModule()
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agentero-nonempty-ws-test-')))
  const wsDir = path.join(root, 'existing-project')
  const vaultA = path.join(root, 'vault-alpha')
  const vaultB = path.join(root, 'vault-beta')
  const fakeBin = path.join(root, 'fake-agentero')
  const prevXdgConfig = process.env.XDG_CONFIG_HOME
  const prevXdgData = process.env.XDG_DATA_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'xdg-config')
  process.env.XDG_DATA_HOME = path.join(root, 'xdg-data')

  await mkdir(wsDir, { recursive: true })
  await writeFile(path.join(wsDir, 'README.md'), '# Existing Project\n', 'utf8')
  for (const dir of [vaultA, vaultB]) {
    await mkdir(path.join(dir, '.agentero'), { recursive: true })
    await writeFile(path.join(dir, '.agentero', 'catalog.sqlite'), '')
  }

  const cliScript = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('agentero 0.20.5\\n');
  process.exit(0);
}
if (args.includes('vault') && args.includes('list')) {
  process.stdout.write(JSON.stringify({
    items: [
      { id: ${JSON.stringify(vaultA)}, path: ${JSON.stringify(vaultA)}, name: 'Vault Alpha', current: false },
      { id: ${JSON.stringify(vaultB)}, path: ${JSON.stringify(vaultB)}, name: 'Vault Beta', current: false }
    ]
  }) + '\\n');
  process.exit(0);
}
process.exit(1);
`
  await writeFile(fakeBin, cliScript, 'utf8')
  await chmod(fakeBin, 0o755)

  let registeredRoute = null
  let cleanup = null
  const fakeCtx = {
    webServer: {
      host: '127.0.0.1',
      register(route) {
        registeredRoute = route
        return () => {}
      },
    },
    agents: { get: () => undefined },
    tools: { register: () => () => {} },
    settings: { mutate: async () => {} },
    get: () => undefined,
    effect(fn) {
      cleanup = fn()
    },
  }

  apply(fakeCtx, { followWorkspace: true, vault: '', agenteroBin: fakeBin })
  const server = createServer((req, res) => registeredRoute.handler(req, res, { principal: { kind: 'owner' } }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  try {
    const res = await sendHttpRequest(
      port,
      `/agentero/api/vault?workspace=${encodeURIComponent(wsDir)}`,
      { host: `127.0.0.1:${port}` },
    )
    assert.equal(res.status, 200)
    assert.equal(res.json?.path, vaultA)
    assert.equal(res.json?.source, 'configured')
    assert.equal('workspaceInitError' in (res.json ?? {}), false)
    assert.deepEqual(await readdir(wsDir), ['README.md'])
    const available = res.json?.availableVaults ?? []
    assert.ok(available.some(v => v.path === vaultA && v.name === 'Vault Alpha'))
    assert.ok(available.some(v => v.path === vaultB && v.name === 'Vault Beta'))
  } finally {
    if (prevXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = prevXdgConfig
    if (prevXdgData === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = prevXdgData
    cleanup?.()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  }
})

test('GET /agentero/api/vault exposes all CLI vaults and PUT switches cleanly without corrupting followWorkspace', async () => {
  const { apply } = await loadHostModule()
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'agentero-host-cli-vaults-')))
  const vaultA = path.join(root, 'vault-a')
  const vaultB = path.join(root, 'vault-b')
  const fakeBin = path.join(root, 'fake-agentero.mjs')

  for (const dir of [vaultA, vaultB]) {
    await mkdir(path.join(dir, '.agentero'), { recursive: true })
    await writeFile(path.join(dir, '.agentero', 'catalog.sqlite'), '')
  }

  const cliScript = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('agentero 0.20.5\\n');
  process.exit(0);
}
if (args.includes('vault') && args.includes('list')) {
  process.stdout.write(JSON.stringify({
    items: [
      { id: ${JSON.stringify(vaultA)}, path: ${JSON.stringify(vaultA)}, name: 'Workspace Alpha', current: true },
      { id: ${JSON.stringify(vaultB)}, path: ${JSON.stringify(vaultB)}, name: 'Second Vault', current: false }
    ]
  }) + '\\n');
  process.exit(0);
}
process.exit(1);
`
  await writeFile(fakeBin, cliScript, 'utf8')
  await chmod(fakeBin, 0o755)

  let registeredRoute = null
  let cleanup = null
  const fakeCtx = {
    webServer: {
      host: '127.0.0.1',
      register(route) {
        registeredRoute = route
        return () => {}
      },
    },
    agents: { get: () => undefined },
    tools: { register: () => () => {} },
    settings: { mutate: async () => {} },
    get: () => undefined,
    effect(fn) {
      cleanup = fn()
    },
  }

  apply(fakeCtx, { followWorkspace: true, vault: '', agenteroBin: fakeBin })
  const server = createServer((req, res) => registeredRoute.handler(req, res, { principal: { kind: 'owner' } }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const wsQuery = `workspace=${encodeURIComponent(vaultA)}`

  try {
    const initial = await sendHttpRequest(port, `/agentero/api/vault?${wsQuery}`, { host: `127.0.0.1:${port}` })
    assert.equal(initial.status, 200)
    assert.equal(initial.json?.path, vaultA)
    const available = initial.json?.availableVaults ?? []
    assert.ok(available.some(v => v.path === vaultA && v.name === 'Workspace Alpha'))
    assert.ok(available.some(v => v.path === vaultB && v.name === 'Second Vault'))

    const scopeA = initial.json.scope

    // Invalid path with followWorkspace: false must reject 400 and preserve followWorkspace: true.
    const invalidPut = await sendHttpRequest(
      port,
      `/agentero/api/vault?${wsQuery}`,
      {
        host: `127.0.0.1:${port}`,
        'content-type': 'application/json',
        'x-agentero-vault': scopeA,
      },
      {
        method: 'PUT',
        body: JSON.stringify({ path: path.join(root, 'does-not-exist'), followWorkspace: false }),
      },
    )
    assert.equal(invalidPut.status, 400)
    const afterInvalid = await sendHttpRequest(port, `/agentero/api/vault?${wsQuery}`, { host: `127.0.0.1:${port}` })
    assert.equal(afterInvalid.json?.followWorkspace, true)
    assert.equal(afterInvalid.json?.path, vaultA)

    // Switch to vaultB and disable followWorkspace.
    const switched = await sendHttpRequest(
      port,
      `/agentero/api/vault?${wsQuery}`,
      {
        host: `127.0.0.1:${port}`,
        'content-type': 'application/json',
        'x-agentero-vault': scopeA,
      },
      {
        method: 'PUT',
        body: JSON.stringify({ path: vaultB, followWorkspace: false }),
      },
    )
    assert.equal(switched.status, 200)
    assert.equal(switched.json?.path, vaultB)
    assert.equal(switched.json?.source, 'configured')
    assert.equal(switched.json?.followWorkspace, false)

    // Restore followWorkspace: true -> resolves back to workspace vaultA.
    const restored = await sendHttpRequest(
      port,
      `/agentero/api/vault?${wsQuery}`,
      {
        host: `127.0.0.1:${port}`,
        'content-type': 'application/json',
        'x-agentero-vault': switched.json.scope,
      },
      {
        method: 'PUT',
        body: JSON.stringify({ followWorkspace: true }),
      },
    )
    assert.equal(restored.status, 200)
    assert.equal(restored.json?.path, vaultA)
    assert.equal(restored.json?.source, 'workspace')
    assert.equal(restored.json?.followWorkspace, true)
  } finally {
    cleanup?.()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  }
})
