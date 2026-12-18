import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  archiveFileName,
  downloadBuffer,
  downloadWithFetch,
  hostTriple,
  parseCliVersion,
  parseSha256File,
  releaseDownloadUrl,
  releaseSha256Url,
} from '../lib/cli-install.js'

test('builds release asset names and URLs', () => {
  assert.equal(archiveFileName('v0.5.3', 'aarch64-apple-darwin'), 'agentero-cli-0.5.3-aarch64-apple-darwin.tar.gz')
  assert.equal(archiveFileName('0.5.3', 'x86_64-pc-windows-msvc'), 'agentero-cli-0.5.3-x86_64-pc-windows-msvc.zip')
  assert.equal(
    releaseDownloadUrl('v0.5.3', 'aarch64-apple-darwin'),
    'https://github.com/poco-ai/Agentero/releases/download/v0.5.3/agentero-cli-0.5.3-aarch64-apple-darwin.tar.gz',
  )
  assert.equal(
    releaseSha256Url('0.5.3', 'x86_64-pc-windows-msvc'),
    'https://github.com/poco-ai/Agentero/releases/download/v0.5.3/agentero-cli-0.5.3-x86_64-pc-windows-msvc.zip.sha256',
  )
})

test('parses sha256 sidecar files', () => {
  const hash = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  assert.equal(parseSha256File(`${hash}  agentero-cli-0.5.3.tar.gz\n`), hash)
  assert.throws(() => parseSha256File(''))
  assert.throws(() => parseSha256File('not-a-hash  file\n'))
})

test('parses the version from --version output', () => {
  assert.equal(parseCliVersion('agentero 0.15.0\n'), '0.15.0')
  assert.equal(parseCliVersion('agentero-cli 0.5.3'), '0.5.3')
  assert.equal(parseCliVersion(''), null)
})

test('maps the running host to a release triple', () => {
  const triple = hostTriple()
  assert.ok(triple === null || /-(apple-darwin|unknown-linux-gnu|pc-windows-msvc)$/.test(triple))
})

test('downloadBuffer uses curl when available without calling fetch', async () => {
  const url = 'https://example.com/agentero-cli.tar.gz'
  let fetchCalled = false
  const payload = Buffer.from('curl-payload')

  const result = await downloadBuffer(url, 5_000, {
    hasCurl: async () => true,
    downloadWithCurl: async () => payload,
    downloadWithFetch: async () => {
      fetchCalled = true
      return Buffer.from('fetch-payload')
    },
  })

  assert.equal(fetchCalled, false)
  assert.deepEqual(result, payload)
})

test('downloadBuffer falls back to fetch on curl transport error', async () => {
  const url = 'https://example.com/agentero-cli.tar.gz'
  let fetchCalled = false
  const payload = Buffer.from('fetch-fallback-payload')

  const result = await downloadBuffer(url, 5_000, {
    hasCurl: async () => true,
    downloadWithCurl: async () => {
      throw new Error(`download failed (${url}): curl: (35) SSL connect error`)
    },
    downloadWithFetch: async () => {
      fetchCalled = true
      return payload
    },
  })

  assert.equal(fetchCalled, true)
  assert.deepEqual(result, payload)
})

test('downloadBuffer maps curl 404 directly to releaseError without retrying fetch', async () => {
  const url = 'https://example.com/agentero-cli.tar.gz'
  let fetchCalled = false

  await assert.rejects(
    () => downloadBuffer(url, 5_000, {
      hasCurl: async () => true,
      downloadWithCurl: async () => {
        throw new Error(`download failed (${url}): curl: (22) The requested URL returned error: 404`)
      },
      downloadWithFetch: async () => {
        fetchCalled = true
        return Buffer.from('unreachable')
      },
    }),
    /CLI asset not found \(404\)/,
  )

  assert.equal(fetchCalled, false)

  await assert.rejects(
    () => downloadWithFetch(url, 5_000, async () => new Response('missing', { status: 404 })),
    /CLI asset not found \(404\)/,
  )
})

test('downloadBuffer reports both curl and fetch errors on dual failure', async () => {
  const url = 'https://example.com/agentero-cli.tar.gz'

  await assert.rejects(
    () => downloadBuffer(url, 5_000, {
      hasCurl: async () => true,
      downloadWithCurl: async () => {
        throw new Error('curl: (7) Failed to connect to github.com')
      },
      downloadWithFetch: async () => {
        throw new Error('fetch failed: ECONNRESET')
      },
    }),
    (error) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /curl failed \(curl: \(7\) Failed to connect to github\.com\)/)
      assert.match(error.message, /fetch failed \(fetch failed: ECONNRESET\)/)
      return true
    },
  )
})
