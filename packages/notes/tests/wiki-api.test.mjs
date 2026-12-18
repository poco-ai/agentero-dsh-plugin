import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildNoteContextPayload,
  waitForExportSurfaceReady,
  wikiResolveUrl,
} from '../src/client/wiki-api.ts'

test('wikiResolveUrl threads baseNotePath when present and omits it when empty', () => {
  assert.equal(
    wikiResolveUrl('![[fig1.png]]', 'papers/attention/NOTES.md'),
    '/agentero/api/wiki/resolve?target=%21%5B%5Bfig1.png%5D%5D&baseNotePath=papers%2Fattention%2FNOTES.md',
  )
  assert.equal(
    wikiResolveUrl('notes/overview', undefined),
    '/agentero/api/wiki/resolve?target=notes%2Foverview',
  )
  assert.equal(
    wikiResolveUrl('notes/overview', '   '),
    '/agentero/api/wiki/resolve?target=notes%2Foverview',
  )
})

test('buildNoteContextPayload guards missing sessionId and attaches scope', () => {
  assert.throws(() => buildNoteContextPayload(undefined, 'hello', 'scope-a'), /missing session/)
  assert.throws(() => buildNoteContextPayload('   ', 'hello', 'scope-a'), /missing session/)

  assert.deepEqual(buildNoteContextPayload('sess-1', 'Note excerpt', 'scope-a'), {
    sessionId: 'sess-1',
    text: 'Note excerpt',
    scope: 'scope-a',
  })

  assert.deepEqual(buildNoteContextPayload('sess-1', 'No scope', ''), {
    sessionId: 'sess-1',
    text: 'No scope',
  })

  const longText = 'x'.repeat(40_050)
  const truncated = buildNoteContextPayload('sess-1', longText, 'scope-a')
  assert.equal(truncated.text.length, 40_002)
  assert.ok(truncated.text.endsWith('\n…'))
})

test('waitForExportSurfaceReady waits for loading WikiEmbedCard, Mermaid, and nested images before resolving', async () => {
  let embedStatus = 'loading'
  let mermaidStatus = 'ready'
  let imgComplete = false
  let settledAt = 0

  const fakeSurface = {
    querySelector(selector) {
      if (selector === '[data-wiki-embed-status="loading"]') return embedStatus === 'loading' ? {} : null
      if (selector === '[data-mermaid-status="loading"]') return mermaidStatus === 'loading' ? {} : null
      return null
    },
    querySelectorAll(selector) {
      if (selector === 'img') return embedStatus === 'ready' ? [{ complete: imgComplete }] : []
      return []
    },
  }

  setTimeout(() => {
    embedStatus = 'ready'
    setTimeout(() => {
      imgComplete = true
      settledAt = Date.now()
    }, 45)
  }, 45)

  await waitForExportSurfaceReady(fakeSurface, { timeoutMs: 2000, pollMs: 20 })
  assert.equal(embedStatus, 'ready')
  assert.equal(imgComplete, true)
  assert.ok(settledAt > 0 && Date.now() >= settledAt)

  // Also settles cleanly when an embed transitions to error (missing target).
  embedStatus = 'loading'
  mermaidStatus = 'loading'
  setTimeout(() => {
    embedStatus = 'error'
    mermaidStatus = 'ready'
  }, 30)
  await waitForExportSurfaceReady(fakeSurface, { timeoutMs: 2000, pollMs: 15 })
  assert.equal(embedStatus, 'error')
  assert.equal(mermaidStatus, 'ready')
})
