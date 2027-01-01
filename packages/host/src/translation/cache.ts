import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'

const CACHE_MEM_LIMIT = 2048
const CACHE_SCHEMA_VERSION = 1
const STAGE_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/

export interface TranslationCacheKeyInput {
  text: string
  targetLang: string
  provider: string
  model: string
  baseUrl?: string
  systemPrompt?: string
  userPrompt?: string
  glossary?: string
  extraBody?: string
}

export interface TranslationCacheEntry {
  text: string
  targetLang: string
  provider: string
  model: string
  serviceKey: string
  updatedAt: string
  mixed?: boolean
}

export interface TranslationCacheSetOptions {
  /** Mark provenance as mixed-provider (matching upstream sidecar semantics). */
  mixed?: boolean
  /** Write into a disposable staging directory instead of the live cache until committed. */
  stageId?: string
}

export interface PersistentTranslationCache {
  get(vault: string, keyInput: TranslationCacheKeyInput): Promise<string | undefined>
  getEntry(vault: string, keyInput: TranslationCacheKeyInput): Promise<TranslationCacheEntry | undefined>
  /** Look up a cached translation by `(text, targetLang)` across providers with provenance. */
  getByLanguage(vault: string, text: string, targetLang: string): Promise<TranslationCacheEntry | undefined>
  set(vault: string, keyInput: TranslationCacheKeyInput, translated: string, options?: TranslationCacheSetOptions): Promise<void>
  /** Atomically swap all entries staged under `stageId` into the live cache. */
  commitStage(vault: string, stageId: string): Promise<number>
  /** Remove staged entries under `stageId` without touching live cache files. */
  discardStage(vault: string, stageId: string): Promise<void>
  clearMemory(): void
}

export function translationCacheHash(input: TranslationCacheKeyInput): string {
  return createHash('sha256')
    .update(JSON.stringify([
      CACHE_SCHEMA_VERSION,
      input.text,
      input.targetLang,
      input.provider,
      input.model,
      input.baseUrl ?? '',
      input.systemPrompt ?? '',
      input.userPrompt ?? '',
      input.glossary ?? '',
      input.extraBody ?? '',
    ]))
    .digest('hex')
}

export function translationLanguageHash(text: string, targetLang: string): string {
  return createHash('sha256')
    .update(JSON.stringify([
      CACHE_SCHEMA_VERSION,
      'lang',
      text,
      targetLang,
    ]))
    .digest('hex')
}

function isValidStageId(stageId: string): boolean {
  return STAGE_ID_RE.test(stageId) && !stageId.includes('..')
}

function cacheRoot(vault: string): string {
  return path.join(vault, '.agentero', 'cache', 'dsh-translate')
}

function exactFilePath(vault: string, hash: string): string {
  return path.join(cacheRoot(vault), hash.slice(0, 2), `${hash}.json`)
}

function langFilePath(vault: string, langHash: string): string {
  return path.join(cacheRoot(vault), 'lang', langHash.slice(0, 2), `${langHash}.json`)
}

function stageDir(vault: string, stageId: string): string {
  return path.join(cacheRoot(vault), '.stage', stageId)
}

function parseEntry(raw: unknown, fallbackServiceKey = ''): TranslationCacheEntry | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const text = typeof rec.text === 'string' ? rec.text : ''
  if (text.trim() === '') return undefined
  const targetLang = typeof rec.targetLang === 'string' ? rec.targetLang : ''
  const provider = typeof rec.provider === 'string' ? rec.provider : ''
  const model = typeof rec.model === 'string' ? rec.model : ''
  const serviceKey = typeof rec.serviceKey === 'string' && rec.serviceKey !== '' ? rec.serviceKey : fallbackServiceKey
  const updatedAt = typeof rec.updatedAt === 'string' ? rec.updatedAt : ''
  const mixed = rec.mixed === true ? true : undefined
  return {
    text,
    targetLang,
    provider,
    model,
    serviceKey,
    updatedAt,
    ...(mixed ? { mixed: true } : {}),
  }
}

async function writeJsonAtomic(file: string, payload: unknown): Promise<void> {
  const dir = path.dirname(file)
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(tmp, `${JSON.stringify(payload)}\n`, 'utf8')
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}

function serializeEntry(entry: TranslationCacheEntry): Record<string, unknown> {
  return {
    v: CACHE_SCHEMA_VERSION,
    text: entry.text,
    targetLang: entry.targetLang,
    provider: entry.provider,
    model: entry.model,
    serviceKey: entry.serviceKey,
    updatedAt: entry.updatedAt,
    ...(entry.mixed ? { mixed: true } : {}),
  }
}

export function createTranslationCache(): PersistentTranslationCache {
  // Desktop requests can finish after the renderer has discarded their stage.
  const discardedStages = new Set<string>()
  const exactMemory = new Map<string, TranslationCacheEntry>()
  const langMemory = new Map<string, TranslationCacheEntry>()

  const remember = (map: Map<string, TranslationCacheEntry>, key: string, entry: TranslationCacheEntry): void => {
    if (map.has(key)) map.delete(key)
    else if (map.size >= CACHE_MEM_LIMIT) {
      const oldest = map.keys().next().value
      if (oldest !== undefined) map.delete(oldest)
    }
    map.set(key, entry)
  }

  const readEntryFromFile = async (file: string, fallbackKey: string): Promise<TranslationCacheEntry | undefined> => {
    try {
      const raw = await readFile(file, 'utf8')
      return parseEntry(JSON.parse(raw), fallbackKey)
    } catch {
      return undefined
    }
  }

  const getEntry: PersistentTranslationCache['getEntry'] = async (vault, keyInput) => {
    const hash = translationCacheHash(keyInput)
    const memKey = `${vault}\u0000${hash}`
    const hit = exactMemory.get(memKey)
    if (hit !== undefined) {
      remember(exactMemory, memKey, hit)
      return hit
    }
    if (vault.trim() === '') return undefined
    const disk = await readEntryFromFile(exactFilePath(vault, hash), hash)
    if (disk !== undefined) remember(exactMemory, memKey, disk)
    return disk
  }

  const getByLanguage: PersistentTranslationCache['getByLanguage'] = async (vault, text, targetLang) => {
    const langHash = translationLanguageHash(text, targetLang)
    const memKey = `${vault}\u0000${langHash}`
    const hit = langMemory.get(memKey)
    if (hit !== undefined) {
      remember(langMemory, memKey, hit)
      return hit
    }
    if (vault.trim() === '') return undefined
    const disk = await readEntryFromFile(langFilePath(vault, langHash), '')
    if (disk !== undefined) remember(langMemory, memKey, disk)
    return disk
  }

  const clearVaultMemory = (vault: string): void => {
    const prefix = `${vault}\u0000`
    for (const key of exactMemory.keys()) {
      if (key.startsWith(prefix)) exactMemory.delete(key)
    }
    for (const key of langMemory.keys()) {
      if (key.startsWith(prefix)) langMemory.delete(key)
    }
  }

  return {
    async get(vault, keyInput) {
      return (await getEntry(vault, keyInput))?.text
    },

    getEntry,
    getByLanguage,

    async set(vault, keyInput, translated, options) {
      const value = translated.trim()
      if (value === '') return
      const hash = translationCacheHash(keyInput)
      const langHash = translationLanguageHash(keyInput.text, keyInput.targetLang)
      const stageId = options?.stageId?.trim()

      const entry: TranslationCacheEntry = {
        text: value,
        targetLang: keyInput.targetLang,
        provider: keyInput.provider,
        model: keyInput.model,
        serviceKey: hash,
        updatedAt: new Date().toISOString(),
        ...(options?.mixed ? { mixed: true } : {}),
      }

      if (stageId !== undefined && stageId !== '') {
        if (!isValidStageId(stageId) || vault.trim() === '') return
        const root = stageDir(vault, stageId)
        if (discardedStages.has(root)) return
        try {
          await writeJsonAtomic(path.join(root, 'exact', `${hash}.json`), serializeEntry(entry))
          await writeJsonAtomic(path.join(root, 'lang', `${langHash}.json`), serializeEntry(entry))
        } finally {
          if (discardedStages.has(root)) await rm(root, { recursive: true, force: true })
        }
        return
      }

      remember(exactMemory, `${vault}\u0000${hash}`, entry)
      const existingLang = await getByLanguage(vault, keyInput.text, keyInput.targetLang)
      const mixed = options?.mixed !== undefined
        ? options.mixed
        : existingLang !== undefined
          && (existingLang.mixed === true
            || existingLang.provider !== entry.provider
            || existingLang.model !== entry.model
            || existingLang.serviceKey !== entry.serviceKey)
      const langEntry: TranslationCacheEntry = mixed ? { ...entry, mixed: true } : entry
      remember(langMemory, `${vault}\u0000${langHash}`, langEntry)

      if (vault.trim() === '') return
      try {
        await writeJsonAtomic(exactFilePath(vault, hash), serializeEntry(entry))
        await writeJsonAtomic(langFilePath(vault, langHash), serializeEntry(langEntry))
      } catch {
        // Best-effort cache persistence.
      }
    },

    async commitStage(vault, stageId) {
      const cleanId = stageId.trim()
      if (!isValidStageId(cleanId) || vault.trim() === '') return 0
      const root = stageDir(vault, cleanId)
      let committed = 0

      const swapBucket = async (kind: 'exact' | 'lang'): Promise<void> => {
        const bucketDir = path.join(root, kind)
        let files: string[]
        try {
          files = await readdir(bucketDir)
        } catch {
          return
        }
        for (const name of files) {
          if (!name.endsWith('.json')) continue
          const hash = name.slice(0, -5)
          const src = path.join(bucketDir, name)
          const dest = kind === 'exact' ? exactFilePath(vault, hash) : langFilePath(vault, hash)
          const parsed = await readEntryFromFile(src, kind === 'exact' ? hash : '')
          if (!parsed) continue
          await mkdir(path.dirname(dest), { recursive: true })
          await rename(src, dest)
          if (kind === 'exact') {
            remember(exactMemory, `${vault}\u0000${hash}`, parsed)
            committed += 1
          } else {
            remember(langMemory, `${vault}\u0000${hash}`, parsed)
          }
        }
      }

      try {
        await swapBucket('exact')
        await swapBucket('lang')
        if (committed === 0) clearVaultMemory(vault)
      } finally {
        await rm(root, { recursive: true, force: true }).catch(() => undefined)
      }
      return committed
    },

    async discardStage(vault, stageId) {
      const cleanId = stageId.trim()
      if (!isValidStageId(cleanId) || vault.trim() === '') return
      const root = stageDir(vault, cleanId)
      discardedStages.add(root)
      if (discardedStages.size > CACHE_MEM_LIMIT) {
        const oldest = discardedStages.values().next().value
        if (oldest !== undefined) discardedStages.delete(oldest)
      }
      await rm(root, { recursive: true, force: true })
    },

    clearMemory() {
      exactMemory.clear()
      langMemory.clear()
    },
  }
}
