import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer, IncomingMessage, request as httpRequest } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  apiRejectionMessage,
  apiRequestRejection,
  isAllowedApiHost,
  isSameOriginAsHost,
  requestHostName,
} from '../src/api-host.ts'
import { apply as applyHost } from '../lib/index.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version.trim())
  if (!match) throw new Error(`invalid semver: ${version}`)
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.').map(id => (/^\d+$/.test(id) ? Number(id) : id)) : [],
  }
}

function compareSemver(a, b) {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] - b[key]
  }
  const ap = a.prerelease
  const bp = b.prerelease
  if (ap.length === 0 && bp.length === 0) return 0
  if (ap.length === 0) return 1
  if (bp.length === 0) return -1
  const len = Math.max(ap.length, bp.length)
  for (let i = 0; i < len; i += 1) {
    if (i >= ap.length) return -1
    if (i >= bp.length) return 1
    if (ap[i] === bp[i]) continue
    const aNum = typeof ap[i] === 'number'
    const bNum = typeof bp[i] === 'number'
    if (aNum && bNum) return ap[i] - bp[i]
    if (aNum !== bNum) return aNum ? -1 : 1
    return ap[i] < bp[i] ? -1 : 1
  }
  return 0
}

function satisfiesComparatorSet(version, setText, includePrerelease) {
  const target = parseSemver(version)
  const comparators = setText.trim().split(/\s+/).filter(Boolean).map((token) => {
    const match = /^(>=|<=|>|<|=)?(.+)$/.exec(token)
    if (!match) throw new Error(`invalid comparator: ${token}`)
    return { op: match[1] ?? '=', ver: parseSemver(match[2]) }
  })
  for (const { op, ver } of comparators) {
    const cmp = compareSemver(target, ver)
    if (op === '>=' && !(cmp >= 0)) return false
    if (op === '<=' && !(cmp <= 0)) return false
    if (op === '>' && !(cmp > 0)) return false
    if (op === '<' && !(cmp < 0)) return false
    if (op === '=' && cmp !== 0) return false
  }
  if (!includePrerelease && target.prerelease.length > 0) {
    const tupleAllowed = comparators.some(({ ver }) =>
      ver.prerelease.length > 0
      && ver.major === target.major
      && ver.minor === target.minor
      && ver.patch === target.patch)
    if (!tupleAllowed) return false
  }
  return true
}

function satisfiesRange(version, range, { includePrerelease = false } = {}) {
  return range.split('||').some(part => satisfiesComparatorSet(version, part, includePrerelease))
}

function sendHttpRequest(port, { method = 'GET', reqPath = '/agentero/api/vault', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json
        try { json = JSON.parse(text) } catch { json = undefined }
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

async function withMountedHost({ bindHost = '127.0.0.1', connection, passPeer } = {}, run) {
  let registeredRoute
  let cleanupEffect
  const fakeCtx = {
    webServer: {
      host: bindHost,
      register(route) {
        registeredRoute = route
        return () => {}
      },
    },
    agents: { get: () => undefined },
    tools: { register: () => () => {} },
    get(serviceName) {
      if (serviceName === 'connection') return connection
      return undefined
    },
    effect(fn) {
      cleanupEffect = fn()
    },
  }
  applyHost(fakeCtx, { followWorkspace: false, vault: '' })
  assert.equal(registeredRoute.auth, undefined)
  const server = createServer((req, res) => {
    if (passPeer !== undefined) return registeredRoute.handler(req, res, passPeer)
    return registeredRoute.handler(req, res)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    await run(port, registeredRoute)
  } finally {
    await new Promise(resolve => server.close(resolve))
    if (typeof cleanupEffect === 'function') cleanupEffect()
  }
}

test('accepts loopback host headers', () => {
  for (const host of ['127.0.0.1', '127.0.0.1:3080', 'localhost', 'LocalHost:3080', '[::1]', '[::1]:3080', ['127.0.0.1:3080']]) {
    assert.equal(isAllowedApiHost(host, '127.0.0.1'), true, String(host))
  }
})

test('accepts the configured bind host', () => {
  assert.equal(isAllowedApiHost('192.168.1.20:3080', '192.168.1.20'), true)
  assert.equal(isAllowedApiHost('10.0.0.8', '10.0.0.8'), true)
  assert.equal(isAllowedApiHost('[fe80::1]:3080', 'fe80::1'), true)
})

test('rejects other hosts, wildcard binds, and empty or multi-value array Host headers', () => {
  assert.equal(isAllowedApiHost('192.168.1.21:3080', '192.168.1.20'), false)
  assert.equal(isAllowedApiHost('evil.example', '192.168.1.20'), false)
  assert.equal(isAllowedApiHost('192.168.1.20:3080', '0.0.0.0'), false)
  assert.equal(isAllowedApiHost('192.168.1.20', '::'), false)
  assert.equal(isAllowedApiHost('nas.local:3080', '192.168.1.20'), false)
  assert.equal(isAllowedApiHost(undefined, '192.168.1.20'), false)
  assert.equal(requestHostName([]), undefined)
  assert.equal(requestHostName(['127.0.0.1:3080', 'evil.example']), undefined)
  assert.equal(isAllowedApiHost([], '127.0.0.1'), false)
  assert.equal(isAllowedApiHost(['127.0.0.1:3080', 'evil.example'], '127.0.0.1'), false)
})

test('isSameOriginAsHost matches http/https origins and rejects malformed or multi-value headers', () => {
  assert.equal(isSameOriginAsHost(undefined, 'dsh.example.com'), true)
  assert.equal(isSameOriginAsHost('https://dsh.example.com', 'dsh.example.com'), true)
  assert.equal(isSameOriginAsHost(['https://dsh.example.com'], ['dsh.example.com']), true)
  assert.equal(isSameOriginAsHost('https://dsh.example.com', 'dsh.example.com:443'), true)
  assert.equal(isSameOriginAsHost('http://dsh.example.com', 'dsh.example.com:80'), true)
  assert.equal(isSameOriginAsHost('https://dsh.example.com:8443', 'DSH.EXAMPLE.COM:8443'), true)
  assert.equal(isSameOriginAsHost('HTTPS://DSH.EXAMPLE.COM', 'dsh.example.com'), true)
  assert.equal(isSameOriginAsHost('http://[::1]:3080', '[::1]:3080'), true)

  for (const badOrigin of [
    'https://evil.example',
    'null',
    'file:///tmp/index.html',
    'https:dsh.example.com',
    'https:///dsh.example.com',
    'https:\\\\dsh.example.com',
    'https://dsh.example.com?',
    'https://dsh.example.com#',
    'https://dsh.example.com/.',
    'https://dsh.example.com/',
    'https://dsh.example.com/path',
    'https://user@dsh.example.com',
    ' https://dsh.example.com',
    [],
    ['https://dsh.example.com', 'https://evil.example'],
  ]) {
    assert.equal(isSameOriginAsHost(badOrigin, 'dsh.example.com'), false, String(badOrigin))
  }

  assert.equal(isSameOriginAsHost('http://dsh.example.com', 'dsh.example.com:443'), false)
  assert.equal(isSameOriginAsHost('https://dsh.example.com', 'attacker@dsh.example.com'), false)
  assert.equal(isSameOriginAsHost('https://dsh.example.com', undefined), false)
  assert.equal(isSameOriginAsHost('https://dsh.example.com', []), false)
  assert.equal(isSameOriginAsHost('https://dsh.example.com', ['dsh.example.com', 'evil.example']), false)
})

test('apiRequestRejection validates DSH 0.3.x pre-admitted peer objects and aborted signals', () => {
  let admitCalled = false
  const rejection = apiRequestRejection(
    { headers: { host: 'dsh.example.com' } },
    {
      peer: { id: 'peer-1', principal: { kind: 'owner' }, signal: { aborted: false } },
      connection: {
        admit() {
          admitCalled = true
          return { rejection: 403 }
        },
      },
      bindHost: '127.0.0.1',
    },
  )
  assert.equal(rejection, undefined)
  assert.equal(admitCalled, false)

  assert.equal(
    apiRequestRejection(
      { headers: { host: 'dsh.example.com' } },
      {
        peer: { id: 'peer-aborted', signal: { aborted: true } },
        bindHost: '127.0.0.1',
      },
    ),
    401,
  )

  for (const invalidPeer of [false, true, '', 0, null, []]) {
    assert.equal(
      apiRequestRejection(
        { headers: { host: 'dsh.example.com' } },
        { peer: invalidPeer, bindHost: '127.0.0.1' },
      ),
      403,
      `non-object peer ${JSON.stringify(invalidPeer)} must not bypass admission`,
    )
  }
})

test('apiRequestRejection delegates to DSH 0.3.x connection.admit(req) and fails closed on errors/invalid values', () => {
  const req = { headers: { host: 'dsh.example.com' } }
  assert.equal(
    apiRequestRejection(req, {
      connection: { admit: () => ({ peer: { id: 'peer-1', signal: { aborted: false } } }) },
      bindHost: '127.0.0.1',
    }),
    undefined,
  )
  assert.equal(
    apiRequestRejection(req, {
      connection: { admit: () => ({ peer: { id: 'peer-aborted', signal: { aborted: true } } }) },
      bindHost: '127.0.0.1',
    }),
    401,
  )
  for (const [status, expectedMsg] of [[401, 'unauthorized'], [403, 'forbidden'], [503, 'service unavailable']]) {
    const rejection = apiRequestRejection(req, {
      connection: { admit: () => ({ rejection: status }) },
      bindHost: '127.0.0.1',
    })
    assert.equal(rejection, status)
    assert.equal(apiRejectionMessage(rejection), expectedMsg)
  }
  assert.equal(
    apiRequestRejection(req, {
      connection: {
        admit() {
          throw new Error('internal credential store failure')
        },
      },
      bindHost: '127.0.0.1',
    }),
    503,
  )
  for (const badAdmission of [{}, null, { peer: false }, { peer: true }, { peer: '' }, { peer: 0 }, { peer: null }, { peer: [] }]) {
    assert.equal(
      apiRequestRejection(req, {
        connection: { admit: () => badAdmission },
        bindHost: '127.0.0.1',
      }),
      403,
      `malformed admission ${JSON.stringify(badAdmission)} must fail closed`,
    )
  }
})

test('apiRequestRejection delegates to DSH 0.2.x connection.requestRejection(req) and fails closed on errors/unexpected values', () => {
  const req = { headers: { host: 'dsh.example.com' } }
  assert.equal(
    apiRequestRejection(req, {
      connection: { requestRejection: () => undefined },
      bindHost: '127.0.0.1',
    }),
    undefined,
  )
  assert.equal(
    apiRequestRejection(req, {
      connection: { requestRejection: () => 401 },
      bindHost: '127.0.0.1',
    }),
    401,
  )
  assert.equal(
    apiRequestRejection(req, {
      connection: { requestRejection: () => 403 },
      bindHost: '127.0.0.1',
    }),
    403,
  )
  assert.equal(
    apiRequestRejection(req, {
      connection: {
        requestRejection() {
          throw new Error('auth backend crashed')
        },
      },
      bindHost: '127.0.0.1',
    }),
    503,
  )
  for (const unexpected of [null, '403', true, {}, Number.NaN]) {
    assert.equal(
      apiRequestRejection(req, {
        connection: { requestRejection: () => unexpected },
        bindHost: '127.0.0.1',
      }),
      403,
      `unexpected requestRejection return ${String(unexpected)} must fail closed`,
    )
  }
})

test('apiRequestRejection falls back to isAllowedApiHost when connection is absent', () => {
  assert.equal(apiRequestRejection({ headers: { host: '127.0.0.1:3080' } }, { bindHost: '127.0.0.1' }), undefined)
  assert.equal(apiRequestRejection({ headers: { host: '192.168.1.20:3080' } }, { bindHost: '192.168.1.20' }), undefined)
  assert.equal(apiRequestRejection({ headers: { host: 'dsh.example.com' } }, { bindHost: '127.0.0.1' }), 403)
  assert.equal(apiRequestRejection({ headers: {} }, { bindHost: '127.0.0.1' }), 403)
  assert.equal(apiRequestRejection({ headers: { host: ['127.0.0.1:3080', 'evil.example'] } }, { bindHost: '127.0.0.1' }), 403)
})

test('HTTP integration: DSH 0.3.x pre-admitted peer accepts reverse-proxy Host/Origin and rejects aborted peer', async () => {
  await withMountedHost({
    bindHost: '127.0.0.1',
    passPeer: { id: 'peer-owner', principal: { kind: 'owner' }, signal: { aborted: false } },
  }, async (port, registeredRoute) => {
    assert.equal(registeredRoute.auth, undefined)

    const getRes = await sendHttpRequest(port, {
      headers: { host: 'dsh.example.com' },
    })
    assert.equal(getRes.status, 200)
    assert.equal(getRes.headers['cache-control'], 'no-store')
    assert.equal(typeof getRes.json?.scope, 'string')

    const putRes = await sendHttpRequest(port, {
      method: 'PUT',
      reqPath: '/agentero/api/vault',
      headers: {
        host: 'dsh.example.com',
        origin: 'https://dsh.example.com',
        'content-type': 'application/json',
        'x-agentero-vault': getRes.json.scope,
      },
      body: JSON.stringify({ followWorkspace: true }),
    })
    assert.equal(putRes.status, 200)

    const defaultPortRes = await sendHttpRequest(port, {
      method: 'PUT',
      reqPath: '/agentero/api/vault',
      headers: {
        host: 'dsh.example.com:443',
        origin: 'https://dsh.example.com',
        'content-type': 'application/json',
        'x-agentero-vault': getRes.json.scope,
      },
      body: JSON.stringify({ followWorkspace: false }),
    })
    assert.equal(defaultPortRes.status, 200)

    const badOriginRes = await sendHttpRequest(port, {
      method: 'PUT',
      reqPath: '/agentero/api/vault',
      headers: {
        host: 'dsh.example.com',
        origin: 'https://evil.example',
        'content-type': 'application/json',
        'x-agentero-vault': getRes.json.scope,
      },
      body: JSON.stringify({ followWorkspace: true }),
    })
    assert.equal(badOriginRes.status, 403)
    assert.equal(badOriginRes.headers['cache-control'], 'no-store')
    assert.deepEqual(badOriginRes.json, { error: 'invalid origin' })
  })

  await withMountedHost({
    bindHost: '127.0.0.1',
    passPeer: { id: 'peer-aborted', signal: { aborted: true } },
  }, async (port) => {
    const res = await sendHttpRequest(port, { headers: { host: 'dsh.example.com' } })
    assert.equal(res.status, 401)
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.deepEqual(res.json, { error: 'unauthorized' })
  })
})

test('HTTP integration: DSH 0.3.x connection.admit(req) forwards IncomingMessage and returns no-store JSON errors', async () => {
  let behavior = () => ({ peer: { id: 'p1' } })
  let observedReq
  await withMountedHost({
    bindHost: '127.0.0.1',
    connection: {
      admit(req) {
        observedReq = req
        return behavior(req)
      },
    },
  }, async (port, registeredRoute) => {
    assert.equal(registeredRoute.auth, undefined)

    const okRes = await sendHttpRequest(port, { headers: { host: 'dsh.example.com' } })
    assert.equal(okRes.status, 200)
    assert.ok(observedReq instanceof IncomingMessage)
    assert.equal(observedReq.headers.host, 'dsh.example.com')
    assert.equal(observedReq.method, 'GET')
    assert.equal(observedReq.url, '/agentero/api/vault')
    assert.ok(observedReq.socket !== undefined && typeof observedReq.socket.destroyed === 'boolean')

    for (const [status, message] of [[401, 'unauthorized'], [403, 'forbidden'], [503, 'service unavailable']]) {
      behavior = () => ({ rejection: status })
      const denied = await sendHttpRequest(port, { headers: { host: 'dsh.example.com' } })
      assert.equal(denied.status, status)
      assert.equal(denied.headers['cache-control'], 'no-store')
      assert.deepEqual(denied.json, { error: message })
    }

    behavior = () => {
      throw new Error('sensitive internal stack detail')
    }
    const thrown = await sendHttpRequest(port, { headers: { host: 'dsh.example.com' } })
    assert.equal(thrown.status, 503)
    assert.equal(thrown.headers['cache-control'], 'no-store')
    assert.deepEqual(thrown.json, { error: 'service unavailable' })
  })
})

test('HTTP integration: DSH 0.2.x connection.requestRejection(req) forwards IncomingMessage and returns no-store JSON errors', async () => {
  let behavior = () => undefined
  let observedReq
  await withMountedHost({
    bindHost: '127.0.0.1',
    connection: {
      requestRejection(req) {
        observedReq = req
        return behavior(req)
      },
    },
  }, async (port, registeredRoute) => {
    assert.equal(registeredRoute.auth, undefined)

    const okRes = await sendHttpRequest(port, { headers: { host: 'dsh.example.com' } })
    assert.equal(okRes.status, 200)
    assert.ok(observedReq instanceof IncomingMessage)
    assert.equal(observedReq.headers.host, 'dsh.example.com')
    assert.equal(observedReq.method, 'GET')
    assert.equal(observedReq.url, '/agentero/api/vault')
    assert.ok(observedReq.socket !== undefined && typeof observedReq.socket.destroyed === 'boolean')

    behavior = () => 401
    const unauth = await sendHttpRequest(port, { headers: { host: 'dsh.example.com' } })
    assert.equal(unauth.status, 401)
    assert.equal(unauth.headers['cache-control'], 'no-store')
    assert.deepEqual(unauth.json, { error: 'unauthorized' })

    behavior = () => 403
    const forbidden = await sendHttpRequest(port, { headers: { host: 'dsh.example.com' } })
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.headers['cache-control'], 'no-store')
    assert.deepEqual(forbidden.json, { error: 'forbidden' })

    behavior = () => {
      throw new Error('sensitive internal failure')
    }
    const thrown = await sendHttpRequest(port, { headers: { host: 'dsh.example.com' } })
    assert.equal(thrown.status, 503)
    assert.equal(thrown.headers['cache-control'], 'no-store')
    assert.deepEqual(thrown.json, { error: 'service unavailable' })
  })
})

test('HTTP integration: fallback host check runs when connection service is absent', async () => {
  await withMountedHost({ bindHost: '127.0.0.1' }, async (port) => {
    const okRes = await sendHttpRequest(port, { headers: { host: `127.0.0.1:${port}` } })
    assert.equal(okRes.status, 200)

    const denied = await sendHttpRequest(port, { headers: { host: 'dsh.example.com' } })
    assert.equal(denied.status, 403)
    assert.equal(denied.headers['cache-control'], 'no-store')
    assert.deepEqual(denied.json, { error: 'forbidden' })
  })
})

test('package manifests satisfy DSH 0.2.x/0.3.x+ and Cordis 4.0.x/4.1.x/4.2.x', () => {
  const rootManifest = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))
  const dshRange = rootManifest.engines?.dsh
  assert.equal(typeof dshRange, 'string')
  for (const version of ['0.2.1-rc.5', '0.2.1', '0.2.2-rc.5', '0.2.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0', '0.3.5', '0.4.0-rc.1']) {
    assert.equal(satisfiesRange(version, dshRange, { includePrerelease: true }), true, `engines.dsh should allow ${version}`)
  }
  for (const version of ['0.2.0', '0.2.1-rc.4', '1.0.0-rc.1', '1.0.0']) {
    assert.equal(satisfiesRange(version, dshRange, { includePrerelease: true }), false, `engines.dsh should reject ${version}`)
  }

  for (const pkg of ['host', 'library', 'notes', 'pdf']) {
    const manifest = JSON.parse(readFileSync(path.join(REPO_ROOT, 'packages', pkg, 'package.json'), 'utf8'))
    const cordisRange = manifest.peerDependencies?.['@deepseek-ai/cordis']
    assert.equal(typeof cordisRange, 'string', `${pkg} missing @deepseek-ai/cordis peer`)
    for (const version of ['4.0.5', '4.0.6-alpha.2', '4.1.0', '4.2.0', '4.2.1', '4.9.0']) {
      assert.equal(satisfiesRange(version, cordisRange), true, `${pkg} cordis peer should allow ${version}`)
    }
    for (const version of ['4.0.4', '5.0.0-alpha.1', '5.0.0']) {
      assert.equal(satisfiesRange(version, cordisRange), false, `${pkg} cordis peer should reject ${version}`)
      assert.equal(satisfiesRange(version, cordisRange, { includePrerelease: true }), false, `${pkg} cordis peer should reject ${version} even with includePrerelease`)
    }
  }
})
