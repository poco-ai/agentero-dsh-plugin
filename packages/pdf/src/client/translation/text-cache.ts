/**
 * Paragraph translations remembered across reopen and paper switches.
 *
 * The host keeps the authoritative disk cache keyed by text, target language,
 * and exact engine config (`<vault>/.agentero/cache/dsh-translate/`); this
 * browser copy avoids redundant round trips on reopen. Entries are keyed by
 * identity plus a hash of the protected source text. Provenance metadata lives
 * under a companion `:meta` key so plain string-map caches stay compatible.
 */
import type { KeyValueStorage } from '../view-mode'

const PREFIX = 'agentero-dsh-pdf-tr:v1:'
const META_SUFFIX = ':meta'
const INDEX = 'agentero-dsh-pdf-tr:v1:index'
/** Papers kept in browser storage; older ones fall back to the host cache. */
const PAPER_LIMIT = 24
/** Per-paper soft cap in characters; localStorage quotas are a few MB. */
const PAPER_CHAR_LIMIT = 600_000
const FLUSH_MS = 400

/** FNV-1a over UTF-16 units plus the length: short, stable, collision-safe enough per paper. */
export function textKey(source: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${(hash >>> 0).toString(36)}.${source.length.toString(36)}`
}

function identityKey(identity: string): string {
  return PREFIX + textKey(identity)
}

function defaultStorage(): KeyValueStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

export interface TextCacheProvenance {
  provider: string
  model?: string
  mixed?: boolean
}

export interface StagedTextCache {
  set(source: string, translated: string): void
  /** Atomically replace the live cache and provenance with staged entries. */
  commit(meta?: TextCacheProvenance): void
  /** Discard staged entries without touching the live cache. */
  discard(): void
}

export interface TextCache {
  get(source: string): string | undefined
  set(source: string, translated: string): void
  getMeta(): TextCacheProvenance | undefined
  setMeta(meta: TextCacheProvenance | undefined): void
  /** Record a write from `provider`/`model`, setting `mixed: true` if provenance differs. */
  recordProvenance(meta: TextCacheProvenance): TextCacheProvenance
  /** Stage a full replacement without disturbing readable entries until `commit()`. */
  stage(): StagedTextCache
  /** Forget everything for this identity (retranslate). */
  clear(): void
  flush(): void
}

/** In-memory maps survive pane remounts within one page load. */
const memory = new Map<string, Map<string, string>>()
const metaMemory = new Map<string, TextCacheProvenance>()

function parseMeta(raw: string | null | undefined): TextCacheProvenance | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const rec = parsed as Record<string, unknown>
    if (typeof rec.provider !== 'string' || rec.provider === '') return undefined
    return {
      provider: rec.provider,
      ...(typeof rec.model === 'string' && rec.model !== '' ? { model: rec.model } : {}),
      ...(rec.mixed === true ? { mixed: true } : {}),
    }
  } catch {
    return undefined
  }
}

export function sameProvenance(a: TextCacheProvenance, b: TextCacheProvenance): boolean {
  return !a.mixed && !b.mixed && a.provider === b.provider && (a.model ?? '') === (b.model ?? '')
}

export function createTextCache(identity: string, storage: KeyValueStorage | undefined = defaultStorage()): TextCache {
  const key = identityKey(identity)
  const metaKey = key + META_SUFFIX
  let entries = memory.get(key)
  if (entries === undefined) {
    entries = new Map()
    try {
      const raw = storage?.getItem(key)
      const parsed = raw === null || raw === undefined ? undefined : JSON.parse(raw) as unknown
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [hash, value] of Object.entries(parsed)) if (typeof value === 'string') entries.set(hash, value)
      }
    } catch {
      // A corrupt entry only costs host requests.
    }
    memory.set(key, entries)
  }
  if (!metaMemory.has(key)) {
    const loadedMeta = parseMeta(storage?.getItem(metaKey))
    if (loadedMeta) metaMemory.set(key, loadedMeta)
  }
  const map = entries
  let timer: ReturnType<typeof setTimeout> | undefined

  const touchIndex = (): void => {
    if (storage === undefined) return
    try {
      const parsed = JSON.parse(storage.getItem(INDEX) ?? '[]') as unknown
      const list = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item !== key) : []
      const next = [key, ...list]
      for (const stale of next.slice(PAPER_LIMIT)) {
        storage.removeItem(stale)
        storage.removeItem(stale + META_SUFFIX)
        memory.delete(stale)
        metaMemory.delete(stale)
      }
      storage.setItem(INDEX, JSON.stringify(next.slice(0, PAPER_LIMIT)))
    } catch {
      // Index loss only affects eviction order.
    }
  }

  const persistMeta = (meta: TextCacheProvenance | undefined): void => {
    if (meta === undefined) {
      metaMemory.delete(key)
      try { storage?.removeItem(metaKey) } catch { /* ignore */ }
      return
    }
    metaMemory.set(key, meta)
    try { storage?.setItem(metaKey, JSON.stringify(meta)) } catch { /* ignore */ }
  }

  const flush = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    if (storage === undefined) return
    let size = 0
    const kept: [string, string][] = []
    // Newest entries are at the end of insertion order; keep from the end.
    for (const entry of [...map].reverse()) {
      size += entry[0].length + entry[1].length
      if (size > PAPER_CHAR_LIMIT) break
      kept.push(entry)
    }
    try {
      storage.setItem(key, JSON.stringify(Object.fromEntries(kept.reverse())))
      const meta = metaMemory.get(key)
      if (meta !== undefined) storage.setItem(metaKey, JSON.stringify(meta))
      touchIndex()
    } catch {
      // Quota exceeded: drop the oldest paper and keep going without browser storage.
      try {
        const parsed = JSON.parse(storage.getItem(INDEX) ?? '[]') as unknown
        const list = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
        const oldest = list.filter(item => item !== key).at(-1)
        if (oldest !== undefined) {
          storage.removeItem(oldest)
          storage.removeItem(oldest + META_SUFFIX)
        }
      } catch {
        // Nothing else to free.
      }
    }
  }

  return {
    get: source => map.get(textKey(source)),
    set(source, translated) {
      const hash = textKey(source)
      map.delete(hash)
      map.set(hash, translated)
      if (timer === undefined) timer = setTimeout(flush, FLUSH_MS)
    },
    getMeta: () => metaMemory.get(key),
    setMeta: persistMeta,
    recordProvenance(meta) {
      const existing = metaMemory.get(key)
      const next: TextCacheProvenance = existing === undefined
        ? {
            provider: meta.provider,
            ...(meta.model ? { model: meta.model } : {}),
            ...(meta.mixed ? { mixed: true } : {}),
          }
        : sameProvenance(existing, meta)
          ? existing
          : {
              provider: meta.provider,
              ...(meta.model ? { model: meta.model } : {}),
              mixed: true,
            }
      persistMeta(next)
      return next
    },
    stage(): StagedTextCache {
      const staged = new Map<string, string>()
      let closed = false
      return {
        set(source, translated) {
          if (closed) return
          const hash = textKey(source)
          staged.delete(hash)
          staged.set(hash, translated)
        },
        commit(meta) {
          if (closed) return
          closed = true
          map.clear()
          for (const [hash, value] of staged) map.set(hash, value)
          staged.clear()
          if (meta !== undefined) {
            persistMeta({
              provider: meta.provider,
              ...(meta.model ? { model: meta.model } : {}),
            })
          }
          flush()
        },
        discard() {
          closed = true
          staged.clear()
        },
      }
    },
    clear() {
      map.clear()
      persistMeta(undefined)
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      try { storage?.removeItem(key) } catch { /* ignore */ }
    },
    flush,
  }
}
