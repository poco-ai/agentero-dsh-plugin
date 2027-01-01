/**
 * React-free translation run state shared by every pane showing one paper ×
 * target language, so 译文 and 对照 reuse the same translated pages across
 * providers while tracking provenance and supporting atomic full retranslation.
 */
import type { PdfLayoutRegion } from './regions'
import { createTextCache, sameProvenance, type TextCache, type TextCacheProvenance } from './text-cache'
import type { listTranslatableLayoutRegions } from './translatable'
import type { ParagraphLayout, ReflowPage } from './types'

export interface TranslatedPage {
  source: ReflowPage
  layouts: ParagraphLayout[]
  formulas: Map<string, string>
  translations: Map<string, string>
  /** Paragraphs that failed this round; they keep their source pixels. */
  failed: Set<string>
  error: string
  done: boolean
}

export interface TranslationSnapshot {
  pages: ReadonlyMap<number, TranslatedPage>
  running: boolean
  /** Fonts and semantic layout are loading; no page has started yet. */
  preparing: boolean
  paused: boolean
  error: string
  /** Pages finished in this run identity, out of `total`. */
  done: number
  total: number
  /** Paragraphs left in their source language after their page finished. */
  failed: number
  /** Bumps when retry reopens finished pages, restarting an idle runner. */
  generation: number
  /** Active provider/model provenance recorded for the cached translations. */
  cachedProvider?: TextCacheProvenance
  /** True when cached translations come from a different provider/model or mixed providers. */
  staleProvider: boolean
  /** True when cached translations combine outputs from multiple providers. */
  mixedProvider: boolean
  /** True while a non-destructive staged retranslation is running in the background. */
  retranslating: boolean
  /** Page progress of the staged background retranslation. */
  retranslateProgress: { done: number, total: number } | null
  /** Bumps when a staged full retranslation is requested. */
  retranslateGeneration: number
}

/** Paragraph requests in flight at once; free MT engines rate-limit beyond this. */
export const PARAGRAPH_CONCURRENCY = 4
/** Consecutive failures with no success before the run pauses instead of hammering the host. */
export const FAILURE_BREAKER = 6
/** Translation runs kept in memory (one per paper × target language). */
const RUN_LIMIT = 8

export const EMPTY_SNAPSHOT: TranslationSnapshot = {
  pages: new Map(),
  running: false,
  preparing: false,
  paused: false,
  error: '',
  done: 0,
  total: 0,
  failed: 0,
  generation: 0,
  staleProvider: false,
  mixedProvider: false,
  retranslating: false,
  retranslateProgress: null,
  retranslateGeneration: 0,
}

/**
 * Next page to translate: the reader's page first, then forward, then back.
 * Forward pages win ties so scrolling down keeps translating ahead.
 */
export function nextPageIndex(total: number, isDone: (index: number) => boolean, current: number): number | undefined {
  let best: number | undefined
  let bestScore = Number.POSITIVE_INFINITY
  for (let index = 0; index < total; index += 1) {
    if (isDone(index)) continue
    const score = index >= current ? index - current : (current - index) + 0.5
    if (score < bestScore) {
      best = index
      bestScore = score
    }
  }
  return best
}

/** Run `work` over `items` with at most `limit` in flight; stops scheduling when aborted. */
export async function runPool<T>(items: readonly T[], limit: number, signal: AbortSignal, work: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      signal.throwIfAborted()
      const item = items[cursor]!
      cursor += 1
      await work(item)
    }
  })
  await Promise.all(lanes)
}

/** Shared per-identity translation state, so 译文 and 对照 never translate a page twice. */
export class TranslationRun {
  readonly pages = new Map<number, TranslatedPage>()
  readonly cache: TextCache
  regions: PdfLayoutRegion[] | undefined
  /** Translatable, non-preserved regions of the whole document (header and front-matter detection compare pages). */
  items: ReturnType<typeof listTranslatableLayoutRegions> = []
  total = 0
  running = false
  preparing = false
  paused = false
  error = ''
  generation = 0
  activeProvider: TextCacheProvenance | undefined
  cachedProvider: TextCacheProvenance | undefined
  staleProvider = false
  mixedProvider = false
  retranslating = false
  retranslateProgress: { done: number, total: number } | null = null
  retranslateGeneration = 0
  private snapshot: TranslationSnapshot = EMPTY_SNAPSHOT
  private readonly listeners = new Set<() => void>()

  constructor(readonly identity: string, cache?: TextCache) {
    this.cache = cache ?? createTextCache(identity)
    this.cachedProvider = this.cache.getMeta()
    this.mixedProvider = this.cachedProvider?.mixed === true
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSnapshot = (): TranslationSnapshot => this.snapshot

  private recomputeStale(): void {
    if (this.cachedProvider === undefined) {
      this.mixedProvider = false
      this.staleProvider = false
      return
    }
    this.mixedProvider = this.cachedProvider.mixed === true
    if (this.mixedProvider) {
      this.staleProvider = true
      return
    }
    if (this.activeProvider === undefined) {
      this.staleProvider = false
      return
    }
    this.staleProvider = !sameProvenance(this.cachedProvider, this.activeProvider)
  }

  setActiveProvider(provider: string, model?: string): void {
    const cleanProvider = provider.trim()
    const next: TextCacheProvenance | undefined = cleanProvider === ''
      ? undefined
      : { provider: cleanProvider, ...(model ? { model } : {}) }
    const changed = this.activeProvider?.provider !== next?.provider
      || (this.activeProvider?.model ?? '') !== (next?.model ?? '')
    this.activeProvider = next
    const prevStale = this.staleProvider
    this.recomputeStale()
    if (changed || prevStale !== this.staleProvider) {
      this.publish()
    }
  }

  recordProvenance(meta: TextCacheProvenance, forceStale = false): void {
    const updated = this.cache.recordProvenance(meta)
    this.cachedProvider = updated
    this.recomputeStale()
    if (forceStale) this.staleProvider = true
  }

  publish(): void {
    let done = 0
    let failed = 0
    for (const page of this.pages.values()) {
      if (page.done) {
        done += 1
        failed += page.failed.size
      }
    }
    this.recomputeStale()
    this.snapshot = {
      pages: new Map(this.pages),
      running: this.running,
      preparing: this.preparing,
      paused: this.paused,
      error: this.error,
      done,
      total: this.total,
      failed,
      generation: this.generation,
      ...(this.cachedProvider ? { cachedProvider: this.cachedProvider } : {}),
      staleProvider: this.staleProvider,
      mixedProvider: this.mixedProvider,
      retranslating: this.retranslating,
      retranslateProgress: this.retranslateProgress,
      retranslateGeneration: this.retranslateGeneration,
    }
    for (const listener of this.listeners) listener()
  }

  /** Clear failures so the next run repeats only what is missing. */
  retry(): void {
    this.paused = false
    this.error = ''
    for (const [index, page] of this.pages) {
      if (page.failed.size === 0 && page.error === '') continue
      this.pages.set(index, { ...page, failed: new Set(), error: '', done: false })
    }
    this.generation += 1
    this.publish()
  }

  /** Begin a non-destructive background retranslation; existing `pages` stay readable. */
  startRetranslate(): void {
    if (this.retranslating) return
    this.paused = false
    this.error = ''
    this.retranslating = true
    this.retranslateProgress = this.total > 0 ? { done: 0, total: this.total } : null
    this.retranslateGeneration += 1
    this.publish()
  }

  /** Abort or discard a staged retranslation without touching existing `pages`. */
  cancelRetranslate(): void {
    if (!this.retranslating) return
    this.retranslating = false
    this.retranslateProgress = null
    this.publish()
  }

  /** Atomically replace readable pages and provenance after a full staged retranslation succeeds. */
  commitRetranslate(nextPages: Map<number, TranslatedPage>, meta: TextCacheProvenance): void {
    this.pages.clear()
    for (const [index, page] of nextPages) this.pages.set(index, page)
    const cleanMeta: TextCacheProvenance = {
      provider: meta.provider,
      ...(meta.model ? { model: meta.model } : {}),
    }
    this.cache.setMeta(cleanMeta)
    this.cachedProvider = cleanMeta
    this.mixedProvider = false
    this.staleProvider = false
    this.retranslating = false
    this.retranslateProgress = null
    this.error = ''
    this.publish()
  }

  pause(): void {
    this.paused = true
    this.publish()
  }
}

const runs = new Map<string, TranslationRun>()

export function translationRun(identity: string): TranslationRun {
  let run = runs.get(identity)
  if (run !== undefined) {
    // Refresh recency.
    runs.delete(identity)
    runs.set(identity, run)
    return run
  }
  run = new TranslationRun(identity)
  runs.set(identity, run)
  for (const [key, stale] of runs) {
    if (runs.size <= RUN_LIMIT) break
    if (stale.running || stale.retranslating || key === identity) continue
    stale.cache.flush()
    runs.delete(key)
  }
  return run
}
