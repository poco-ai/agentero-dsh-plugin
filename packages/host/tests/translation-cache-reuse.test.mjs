import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createRichTranslator } from '../lib/translate.js'
import {
  createTranslationCache,
  translationCacheHash,
  translationLanguageHash,
} from '../lib/translation/cache.js'

const signal = () => new AbortController().signal

test('cross-provider cache reuses (text, targetLang) entries with provenance and mixed marker', async () => {
  const vault = await mkdtemp(path.join(tmpdir(), 'agentero-tr-reuse-'))
  try {
    const cache = createTranslationCache()
    const keyA = {
      text: 'Scaling laws govern transformer loss.',
      targetLang: 'zh-CN',
      provider: 'openaiCompatible',
      model: 'model-a',
      baseUrl: 'https://api.example.com/v1',
    }
    const keyB = {
      ...keyA,
      model: 'model-b',
    }

    assert.notEqual(translationCacheHash(keyA), translationCacheHash(keyB))
    assert.equal(translationLanguageHash(keyA.text, keyA.targetLang), translationLanguageHash(keyB.text, keyB.targetLang))

    await cache.set(vault, keyA, '缩放定律决定了 Transformer 的损失。')

    // Exact lookup for model-a succeeds cleanly.
    const exactA = await cache.getEntry(vault, keyA)
    assert.equal(exactA?.provider, 'openaiCompatible')
    assert.equal(exactA?.model, 'model-a')
    assert.equal(exactA?.mixed, undefined)

    // Cross-provider lookup by language reuses model-a entry with provenance intact.
    const langHit = await cache.getByLanguage(vault, keyB.text, keyB.targetLang)
    assert.equal(langHit?.text, '缩放定律决定了 Transformer 的损失。')
    assert.equal(langHit?.provider, 'openaiCompatible')
    assert.equal(langHit?.model, 'model-a')
    assert.equal(langHit?.mixed, undefined)

    // Writing a partial non-staged entry from model-b marks the language entry as mixed.
    await cache.set(vault, keyB, '标度律决定变换器损失。')
    const mixedHit = await cache.getByLanguage(vault, keyB.text, keyB.targetLang)
    assert.equal(mixedHit?.mixed, true)
    assert.equal(mixedHit?.model, 'model-b')

    // Fresh cache instance reads the persisted provenance and mixed marker from disk.
    const reopened = createTranslationCache()
    const reopenedHit = await reopened.getByLanguage(vault, keyB.text, keyB.targetLang)
    assert.equal(reopenedHit?.text, '标度律决定变换器损失。')
    assert.equal(reopenedHit?.mixed, true)
  } finally {
    await rm(vault, { recursive: true, force: true })
  }
})

test('createRichTranslator reuses cross-provider cache and supports atomic staged retranslation', async () => {
  const vault = await mkdtemp(path.join(tmpdir(), 'agentero-tr-stage-'))
  try {
    const cache = createTranslationCache()
    let calls = 0
    const fakeFetch = async (_url, init) => {
      calls += 1
      const body = JSON.parse(init.body)
      return new Response(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: `${body.model}:译文` } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const settingsA = {
      vault,
      agenteroSettings: path.join(vault, 'missing.json'),
      translationEngine: 'openaiCompatible',
      translationTargetLang: 'zh-CN',
      translationProvider: '',
      translationModel: '',
      translationApiKey: 'key-a',
      translationBaseUrl: 'https://api.openai.com/v1',
      translationOpenaiModel: 'model-a',
    }
    const settingsB = {
      ...settingsA,
      translationOpenaiModel: 'model-b',
    }

    const trA = createRichTranslator(settingsA, () => undefined, () => undefined, { cache, fetchImpl: fakeFetch })
    const r1 = await trA('Attention is all you need.', {}, signal())
    assert.equal(r1.text, 'model-a:译文')
    assert.equal(r1.cached, false)
    assert.equal(r1.staleProvider, false)
    assert.equal(calls, 1)

    // Switching to model-b reuses model-a's cached translation with staleProvider metadata.
    const trB = createRichTranslator(settingsB, () => undefined, () => undefined, { cache, fetchImpl: fakeFetch })
    const r2 = await trB('Attention is all you need.', {}, signal())
    assert.equal(r2.text, 'model-a:译文')
    assert.equal(r2.cached, true)
    assert.equal(r2.staleProvider, true)
    assert.equal(r2.cachedModel, 'model-a')
    assert.equal(calls, 1)

    // Staged retranslation writes under stageId without disturbing the live cache.
    const stagedDiscard = await trB('Attention is all you need.', { noCache: true, stageId: 'run-cancelled' }, signal())
    assert.equal(stagedDiscard.text, 'model-b:译文')
    assert.equal(calls, 2)

    // Before commit (or after discard), readable live cache still serves model-a.
    await cache.discardStage(vault, 'run-cancelled')
    const afterDiscard = await trB('Attention is all you need.', {}, signal())
    assert.equal(afterDiscard.text, 'model-a:译文')
    assert.equal(afterDiscard.staleProvider, true)
    assert.equal(calls, 2)

    // A request already in flight when the user cancelled must not recreate the stage.
    await cache.set(vault, { text: 'late', targetLang: 'zh-CN', provider: 'local', model: 'b' },
      '迟到的译文', { stageId: 'run-cancelled' })
    assert.deepEqual(await readdir(path.join(vault, '.agentero', 'cache', 'dsh-translate', '.stage')), [])

    // Full staged run committed atomically replaces the live cache and clears staleProvider.
    await trB('Attention is all you need.', { noCache: true, stageId: 'run-commit' }, signal())
    const committedCount = await cache.commitStage(vault, 'run-commit')
    assert.equal(committedCount, 1)

    const afterCommit = await trB('Attention is all you need.', {}, signal())
    assert.equal(afterCommit.text, 'model-b:译文')
    assert.equal(afterCommit.cached, true)
    assert.equal(afterCommit.staleProvider, false)
    assert.equal(afterCommit.cachedModel, 'model-b')
    assert.equal(afterCommit.mixed, undefined)

    // Stage dir is cleaned up after commit.
    const stageEntries = await readdir(path.join(vault, '.agentero', 'cache', 'dsh-translate', '.stage')).catch(() => [])
    assert.deepEqual(stageEntries, [])
  } finally {
    await rm(vault, { recursive: true, force: true })
  }
})
