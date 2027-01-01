import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  parseTranslateResponse,
  translationLanguageIdentity,
  translationProviderKey,
} from '../src/client/translate-config'
import { createTextCache } from '../src/client/translation/text-cache'
import { TranslationRun, type TranslatedPage } from '../src/client/translation/run-store'
import type { KeyValueStorage } from '../src/client/view-mode'

function memoryStorage(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
    removeItem: (key) => { data.delete(key) },
  }
}

function fakePage(index: number, text: string): TranslatedPage {
  return {
    source: { index, width: 600, height: 800, paragraphs: [], obstacles: [] },
    layouts: [],
    formulas: new Map(),
    translations: new Map([[`p-${index}`, text]]),
    failed: new Set(),
    error: '',
    done: true,
  }
}

test('language identity is stable across providers and response parser keeps provenance metadata', () => {
  assert.equal(
    translationLanguageIdentity('papers/a', 'zh-CN'),
    translationLanguageIdentity('papers/a', 'zh-CN'),
  )
  assert.notEqual(
    translationLanguageIdentity('papers/a', 'zh-CN'),
    translationLanguageIdentity('papers/a', 'en'),
  )
  assert.notEqual(
    translationProviderKey({ provider: 'google', presetId: null, model: '' }),
    translationProviderKey({ provider: 'bing', presetId: null, model: '' }),
  )
  const parsed = parseTranslateResponse({
    text: '译文',
    provider: 'google',
    cached: true,
    staleProvider: true,
    cachedProvider: 'google',
    cachedModel: '',
    mixed: true,
  })
  assert.deepEqual(parsed, {
    text: '译文',
    provider: 'google',
    cached: true,
    staleProvider: true,
    cachedProvider: 'google',
    mixed: true,
  })
})

test('text cache tracks provenance, marks mixed writes, and stages atomic replacements', () => {
  const storage = memoryStorage()
  const cache = createTextCache('paper-reuse-test', storage)
  cache.set('Hello', '你好')
  const meta1 = cache.recordProvenance({ provider: 'google' })
  assert.deepEqual(meta1, { provider: 'google' })
  cache.flush()

  // Different provider write marks metadata as mixed.
  const meta2 = cache.recordProvenance({ provider: 'bing' })
  assert.equal(meta2.mixed, true)
  assert.equal(meta2.provider, 'bing')

  // Staged retranslation discard leaves live entries and metadata intact.
  const discarded = cache.stage()
  discarded.set('Hello', '您好（草稿）')
  discarded.discard()
  assert.equal(cache.get('Hello'), '你好')
  assert.equal(cache.getMeta()?.mixed, true)

  // Staged retranslation commit atomically replaces live entries and clears mixed flag.
  const committed = cache.stage()
  committed.set('Hello', '您好')
  committed.commit({ provider: 'openaiCompatible', model: 'MiniCPM5-2B' })
  assert.equal(cache.get('Hello'), '您好')
  assert.deepEqual(cache.getMeta(), { provider: 'openaiCompatible', model: 'MiniCPM5-2B' })
})

test('TranslationRun flags stale/mixed provenance and swaps staged retranslation atomically', () => {
  const storage = memoryStorage()
  const cache = createTextCache('run-stale-test', storage)
  const run = new TranslationRun('run-stale-test', cache)
  run.pages.set(0, fakePage(0, '旧译文'))
  run.total = 1
  run.setActiveProvider('google')
  run.recordProvenance({ provider: 'google' })
  run.publish()

  assert.equal(run.getSnapshot().staleProvider, false)
  assert.equal(run.getSnapshot().mixedProvider, false)

  // Switching active provider flags cached translations as stale without wiping pages.
  run.setActiveProvider('openaiCompatible', 'MiniCPM5-2B')
  assert.equal(run.getSnapshot().staleProvider, true)
  assert.equal(run.getSnapshot().pages.get(0)?.translations.get('p-0'), '旧译文')

  // Starting and cancelling staged retranslation preserves all readable pages.
  run.startRetranslate()
  assert.equal(run.getSnapshot().retranslating, true)
  assert.equal(run.getSnapshot().pages.get(0)?.translations.get('p-0'), '旧译文')
  run.cancelRetranslate()
  assert.equal(run.getSnapshot().retranslating, false)
  assert.equal(run.getSnapshot().staleProvider, true)
  assert.equal(run.getSnapshot().pages.get(0)?.translations.get('p-0'), '旧译文')

  // Full staged retranslation commit atomically replaces pages and clears stale flag.
  run.startRetranslate()
  const nextPages = new Map([[0, fakePage(0, '新译文')]])
  run.commitRetranslate(nextPages, { provider: 'openaiCompatible', model: 'MiniCPM5-2B' })
  assert.equal(run.getSnapshot().retranslating, false)
  assert.equal(run.getSnapshot().staleProvider, false)
  assert.equal(run.getSnapshot().mixedProvider, false)
  assert.equal(run.getSnapshot().pages.get(0)?.translations.get('p-0'), '新译文')
})
