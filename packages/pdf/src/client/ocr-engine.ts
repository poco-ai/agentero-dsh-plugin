import {
  MatchFlag,
  type PdfEngine,
  type PdfPageGeometry,
  type PdfTask,
  PdfTaskHelper,
  type SearchResult,
  type Size,
  TaskStage,
} from '@embedpdf/models'

// The sidebar index can contain only figures and tables even when the raw layout has full OCR.
export const OCR_LAYOUT_FILES = ['layout.json', 'layout-index.json'] as const

export interface NormalizedBox {
  x: number
  y: number
  w: number
  h: number
}

export interface OcrSpan {
  text: string
  bbox: NormalizedBox
}

export interface OcrPageProjection {
  pageIndex: number
  /** Full flattened text of the page used for slicing and search offsets. */
  text: string
  /** One normalized [0, 1] box per Unicode code point in `text` (or empty box for '\n'). */
  boxes: NormalizedBox[]
}

const EMPTY_BOX: NormalizedBox = { x: 0, y: 0, w: 0, h: 0 }

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function clamp01(value: number): number {
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function normalizeBox(raw: unknown): NormalizedBox | undefined {
  if (Array.isArray(raw) && raw.length >= 4) {
    const l = finiteNumber(raw[0])
    const t = finiteNumber(raw[1])
    const r = finiteNumber(raw[2])
    const b = finiteNumber(raw[3])
    if (l === undefined || t === undefined || r === undefined || b === undefined) return undefined
    const scale = Math.max(Math.abs(l), Math.abs(t), Math.abs(r), Math.abs(b)) > 1.05 ? 65535 : 1
    const nl = clamp01(l / scale)
    const nt = clamp01(t / scale)
    const nr = clamp01(r / scale)
    const nb = clamp01(b / scale)
    if (nr <= nl || nb <= nt) return undefined
    return { x: nl, y: nt, w: nr - nl, h: nb - nt }
  }
  const obj = recordOf(raw)
  if (!obj) return undefined
  const x = finiteNumber(obj.x)
  const y = finiteNumber(obj.y)
  const w = finiteNumber(obj.w ?? obj.width)
  const h = finiteNumber(obj.h ?? obj.height)
  if (x === undefined || y === undefined || w === undefined || h === undefined) return undefined
  if (w <= 0 || h <= 0) return undefined
  if (x > 1.05 || y > 1.05 || w > 1.05 || h > 1.05) return undefined
  const nx = clamp01(x)
  const ny = clamp01(y)
  const nw = Math.min(1 - nx, w)
  const nh = Math.min(1 - ny, h)
  if (nw <= 0 || nh <= 0) return undefined
  return { x: nx, y: ny, w: nw, h: nh }
}

function textFromRecord(rec: Record<string, unknown>): string {
  for (const key of ['text', 'content', 'title', 'caption'] as const) {
    const value = rec[key]
    if (typeof value === 'string') {
      const trimmed = value.replace(/\r\n?/g, '\n').trim()
      if (trimmed !== '') return trimmed
    }
  }
  return ''
}

function pageIndexFromRecord(rec: Record<string, unknown>): number | undefined {
  const idx = finiteNumber(rec.pageIndex ?? rec.page_index)
  if (idx !== undefined && Number.isInteger(idx) && idx >= 0) return idx
  const page = finiteNumber(rec.page)
  if (page !== undefined && Number.isInteger(page) && page >= 1) return page - 1
  return undefined
}

function readingOrderOf(rec: Record<string, unknown>, fallback: number): number {
  const order = finiteNumber(rec.readingOrder ?? rec.reading_order ?? rec.order)
  return order !== undefined ? order : fallback
}

function collectSpansFromEntry(rec: Record<string, unknown>): OcrSpan[] {
  const spans: OcrSpan[] = []
  for (const nestedKey of ['words', 'lines', 'spans'] as const) {
    const nested = rec[nestedKey]
    if (!Array.isArray(nested) || nested.length === 0) continue
    for (const child of nested) {
      const childRec = recordOf(child)
      if (!childRec) continue
      const text = textFromRecord(childRec)
      const bbox = normalizeBox(childRec.bbox ?? childRec.rect ?? childRec.box)
      if (text !== '' && bbox !== undefined) spans.push({ text, bbox })
    }
    if (spans.length > 0) return spans
  }
  const text = textFromRecord(rec)
  const bbox = normalizeBox(rec.bbox ?? rec.rect ?? rec.box)
  if (text !== '' && bbox !== undefined) spans.push({ text, bbox })
  return spans
}

function distributeCharsInBox(text: string, bbox: NormalizedBox): { chars: string[], boxes: NormalizedBox[] } {
  const rawLines = text.split('\n')
  const chars: string[] = []
  const boxes: NormalizedBox[] = []
  const lineCount = Math.max(1, rawLines.length)
  const lineHeight = bbox.h / lineCount

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx += 1) {
    const line = rawLines[lineIdx]!
    const codePoints = Array.from(line)
    const y = bbox.y + lineIdx * lineHeight
    if (codePoints.length > 0) {
      const totalWeight = codePoints.reduce((sum, ch) => sum + charAdvanceWeight(ch), 0)
      let cursor = bbox.x
      for (const ch of codePoints) {
        const w = (bbox.w * charAdvanceWeight(ch)) / Math.max(1e-6, totalWeight)
        chars.push(ch)
        boxes.push({ x: cursor, y, w, h: lineHeight })
        cursor += w
      }
    }
    if (lineIdx < rawLines.length - 1) {
      chars.push('\n')
      boxes.push(EMPTY_BOX)
    }
  }
  return { chars, boxes }
}

function charAdvanceWeight(ch: string): number {
  if (ch === ' ') return 0.5
  const code = ch.codePointAt(0) ?? 0
  if (
    (code >= 0x2e80 && code <= 0x9fff)
    || (code >= 0xac00 && code <= 0xd7af)
    || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xff00 && code <= 0xffef)
  ) {
    return 1.8
  }
  return 1
}

function buildPageProjection(pageIndex: number, spans: readonly OcrSpan[]): OcrPageProjection | undefined {
  if (spans.length === 0) return undefined
  const chars: string[] = []
  const boxes: NormalizedBox[] = []
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i]!
    const next = spans[i + 1]
    const distributed = distributeCharsInBox(span.text, span.bbox)
    if (distributed.chars.length === 0) continue
    chars.push(...distributed.chars)
    boxes.push(...distributed.boxes)
    if (next !== undefined) {
      const sameLine = Math.abs(next.bbox.y - span.bbox.y) < Math.min(span.bbox.h, next.bbox.h) * 0.6
        && next.bbox.x >= span.bbox.x + span.bbox.w * 0.8
      if (sameLine) {
        const gapX = span.bbox.x + span.bbox.w
        const gapW = Math.max(0, next.bbox.x - gapX)
        chars.push(' ')
        boxes.push({ x: gapX, y: span.bbox.y, w: gapW, h: span.bbox.h })
      } else {
        chars.push('\n')
        boxes.push(EMPTY_BOX)
      }
    }
  }
  const text = chars.join('')
  if (text.trim() === '') return undefined
  return { pageIndex, text, boxes }
}

/**
 * Parse MinerU / Paddle layout artifacts (`source/layout-index.json`,
 * `source/layout.json`, or CLI `paper regions` payloads) into per-page OCR
 * text-layer projections. Never throws on missing or malformed input.
 */
export function parseOcrLayoutPages(raw: unknown): Map<number, OcrPageProjection> {
  const result = new Map<number, OcrPageProjection>()
  const root = recordOf(raw)
  const envelopeData = recordOf(root?.data)
  const source = envelopeData ?? root
  if (!source) return result

  const byPage = new Map<number, { order: number, index: number, spans: OcrSpan[] }[]>()
  const pushItem = (pageIndex: number, order: number, index: number, spans: OcrSpan[]): void => {
    if (spans.length === 0) return
    let bucket = byPage.get(pageIndex)
    if (!bucket) {
      bucket = []
      byPage.set(pageIndex, bucket)
    }
    bucket.push({ order, index, spans })
  }

  const flatList = Array.isArray(source.regions)
    ? source.regions
    : Array.isArray(source.items)
      ? source.items
      : undefined
  if (flatList) {
    for (let i = 0; i < flatList.length; i += 1) {
      const rec = recordOf(flatList[i])
      if (!rec) continue
      const pageIndex = pageIndexFromRecord(rec)
      if (pageIndex === undefined) continue
      pushItem(pageIndex, readingOrderOf(rec, i), i, collectSpansFromEntry(rec))
    }
  }

  if (Array.isArray(source.pages)) {
    for (let i = 0; i < source.pages.length; i += 1) {
      const pageRec = recordOf(source.pages[i])
      if (!pageRec) continue
      const pageIndex = pageIndexFromRecord(pageRec) ?? i
      const nested = Array.isArray(pageRec.regions)
        ? pageRec.regions
        : Array.isArray(pageRec.items)
          ? pageRec.items
          : Array.isArray(pageRec.words)
            ? pageRec.words
            : Array.isArray(pageRec.lines)
              ? pageRec.lines
              : undefined
      if (nested) {
        for (let j = 0; j < nested.length; j += 1) {
          const rec = recordOf(nested[j])
          if (!rec) continue
          pushItem(pageIndex, readingOrderOf(rec, j), j, collectSpansFromEntry(rec))
        }
      } else {
        pushItem(pageIndex, readingOrderOf(pageRec, i), i, collectSpansFromEntry(pageRec))
      }
    }
  }

  for (const [pageIndex, entries] of byPage) {
    entries.sort((a, b) => a.order - b.order || a.index - b.index)
    const spans = entries.flatMap(entry => entry.spans)
    const projected = buildPageProjection(pageIndex, spans)
    if (projected) result.set(pageIndex, projected)
  }
  return result
}

function toPageRect(box: NormalizedBox, size: Size): { x: number, y: number, width: number, height: number } {
  return {
    x: box.x * size.width,
    y: box.y * size.height,
    width: box.w * size.width,
    height: box.h * size.height,
  }
}

export function buildOcrPageGeometry(page: OcrPageProjection, size: Size): PdfPageGeometry {
  const runs: PdfPageGeometry['runs'] = []
  let run: PdfPageGeometry['runs'][number] | undefined
  let index = 0
  for (const ch of page.text) {
    const bounds = page.boxes[index] ?? EMPTY_BOX
    const charStart = index
    index += 1
    if (ch === '\n') {
      run = undefined
      continue
    }
    if (bounds.w <= 0 || bounds.h <= 0) {
      if (run) {
        run.glyphs.push({
          x: run.rect.x + run.rect.width,
          y: run.rect.y,
          width: 0,
          height: run.rect.height,
          flags: 2,
        })
      }
      continue
    }
    const g = toPageRect(bounds, size)
    if (
      !run
      || (g.x < run.rect.x + run.rect.width
        && (g.y >= run.rect.y + run.rect.height || g.y + g.height <= run.rect.y))
    ) {
      run = { charStart, rect: { ...g }, glyphs: [], fontSize: g.height }
      runs.push(run)
    }
    const rect = run.rect
    const right = Math.max(rect.x + rect.width, g.x + g.width)
    const bottom = Math.max(rect.y + rect.height, g.y + g.height)
    rect.x = Math.min(rect.x, g.x)
    rect.y = Math.min(rect.y, g.y)
    rect.width = right - rect.x
    rect.height = bottom - rect.y
    run.fontSize = rect.height
    run.glyphs.push({ ...g, flags: ch === ' ' ? 1 : 0 })
  }
  return { runs }
}

function isWordChar(ch: string | undefined): boolean {
  if (ch === undefined) return false
  return /[\p{L}\p{N}_]/u.test(ch)
}

function mergeMatchRects(boxes: readonly NormalizedBox[], size: Size): SearchResult['rects'] {
  const rects: SearchResult['rects'] = []
  let current: { x: number, y: number, r: number, b: number } | undefined
  for (const box of boxes) {
    if (box.w <= 0 || box.h <= 0) {
      if (current) {
        rects.push({
          origin: { x: current.x, y: current.y },
          size: { width: current.r - current.x, height: current.b - current.y },
        })
        current = undefined
      }
      continue
    }
    const g = toPageRect(box, size)
    if (!current || g.y >= current.b || g.y + g.height <= current.y || g.x < current.x) {
      if (current) {
        rects.push({
          origin: { x: current.x, y: current.y },
          size: { width: current.r - current.x, height: current.b - current.y },
        })
      }
      current = { x: g.x, y: g.y, r: g.x + g.width, b: g.y + g.height }
    } else {
      current.x = Math.min(current.x, g.x)
      current.y = Math.min(current.y, g.y)
      current.r = Math.max(current.r, g.x + g.width)
      current.b = Math.max(current.b, g.y + g.height)
    }
  }
  if (current) {
    rects.push({
      origin: { x: current.x, y: current.y },
      size: { width: current.r - current.x, height: current.b - current.y },
    })
  }
  return rects
}

export function searchOcrPage(
  page: OcrPageProjection,
  size: Size,
  keyword: string,
  flags: MatchFlag[] = [],
): SearchResult[] {
  const needle = keyword.trim()
  if (needle === '') return []
  const matchCase = flags.includes(MatchFlag.MatchCase)
  const matchWholeWord = flags.includes(MatchFlag.MatchWholeWord)
  const chars = Array.from(page.text)
  const haystack = matchCase ? chars.map(c => c).join('') : chars.map(c => c.toLowerCase()).join('')
  const query = matchCase ? needle : needle.toLowerCase()
  const queryLen = Array.from(query).length
  if (queryLen === 0) return []

  // Map UTF-16 code unit indices back to Unicode code point offsets.
  const codeUnitToPoint = new Map<number, number>()
  let unitOffset = 0
  for (let pt = 0; pt < chars.length; pt += 1) {
    codeUnitToPoint.set(unitOffset, pt)
    unitOffset += chars[pt]!.length
  }

  const hits: SearchResult[] = []
  let from = 0
  while (from <= haystack.length - query.length) {
    const pos = haystack.indexOf(query, from)
    if (pos < 0) break
    const charIndex = codeUnitToPoint.get(pos)
    if (charIndex === undefined) {
      from = pos + 1
      continue
    }
    const endIndex = charIndex + queryLen
    if (matchWholeWord) {
      if (isWordChar(chars[charIndex - 1]) || isWordChar(chars[endIndex])) {
        from = pos + Math.max(1, query.length)
        continue
      }
    }
    const matchText = chars.slice(charIndex, endIndex).join('')
    const rects = mergeMatchRects(page.boxes.slice(charIndex, endIndex), size)
    if (rects.length > 0) {
      const ctxStart = Math.max(0, charIndex - 20)
      const ctxEnd = Math.min(chars.length, endIndex + 20)
      hits.push({
        pageIndex: page.pageIndex,
        charIndex,
        charCount: queryLen,
        rects,
        context: {
          before: chars.slice(ctxStart, charIndex).join(''),
          match: matchText,
          after: chars.slice(endIndex, ctxEnd).join(''),
          truncatedLeft: ctxStart > 0,
          truncatedRight: ctxEnd < chars.length,
        },
      })
    }
    from = pos + Math.max(1, query.length)
  }
  return hits
}

function extendTask<R, P>(native: PdfTask<R, P>, add: (result: R) => Promise<R>): PdfTask<R, P> {
  const task = PdfTaskHelper.create<R, P>()
  task.wait(
    () => {},
    (e) => {
      if (e.type === 'abort' && native.state.stage === TaskStage.Pending) {
        native.abort(e.reason)
      }
    },
  )
  native.onProgress(p => task.progress(p))
  native.wait(
    (value) => {
      if (task.state.stage !== TaskStage.Pending) return
      void add(value)
        .catch(() => value)
        .then((result) => {
          if (task.state.stage === TaskStage.Pending) task.resolve(result)
        })
    },
    (e) => {
      if (task.state.stage === TaskStage.Pending) task.fail(e)
    },
  )
  return task
}

/**
 * Per-view `PdfEngine` adapter projecting MinerU / Paddle layout text and
 * normalized bounding boxes onto scanned PDF pages (pages whose native
 * `getPageGeometry` returns zero runs). Normal embedded-text PDFs stay on the
 * native text layer untouched, and missing/failed layout artifacts fall back
 * gracefully. Never mutates the shared worker engine or translated documents.
 */
export function withOcrLayout(
  engine: PdfEngine,
  docId: string,
  loadOcrLayout: (signal?: AbortSignal) => Promise<unknown>,
): PdfEngine {
  let pagesPromise: Promise<Map<number, OcrPageProjection>> | undefined
  const indexed = new Map<number, OcrPageProjection>()
  const nativeTextPages = new Set<number>()

  const getPages = (): Promise<Map<number, OcrPageProjection>> => {
    if (pagesPromise === undefined) {
      pagesPromise = Promise.resolve()
        .then(() => loadOcrLayout())
        .then(raw => parseOcrLayoutPages(raw))
        .catch(() => new Map<number, OcrPageProjection>())
    }
    return pagesPromise
  }

  const overrides: Pick<PdfEngine, 'getPageGeometry' | 'getTextSlices' | 'searchAllPages'> = {
    getPageGeometry(doc, page) {
      const task = engine.getPageGeometry(doc, page)
      if (doc.id !== docId) return task
      return extendTask(task, async (native) => {
        if (native.runs.length > 0) {
          nativeTextPages.add(page.index)
          return native
        }
        const scan = (await getPages()).get(page.index)
        if (!scan) return native
        indexed.set(page.index, scan)
        return buildOcrPageGeometry(scan, page.size)
      })
    },
    getTextSlices(doc, slices) {
      if (doc.id !== docId || !slices.some(s => indexed.has(s.pageIndex))) {
        return engine.getTextSlices(doc, slices)
      }
      const original = slices.filter(s => !indexed.has(s.pageIndex))
      const task: PdfTask<string[]> = original.length > 0
        ? engine.getTextSlices(doc, original)
        : PdfTaskHelper.resolve<string[]>([])
      return extendTask(task, async (native) => {
        let cursor = 0
        const out: string[] = []
        for (const s of slices) {
          const scan = indexed.get(s.pageIndex)
          if (!scan) {
            out.push(native[cursor++] ?? '')
            continue
          }
          out.push(Array.from(scan.text).slice(s.charIndex, s.charIndex + s.charCount).join(''))
        }
        return out
      })
    },
    searchAllPages(doc, keyword, options) {
      const nativeTask = engine.searchAllPages(doc, keyword, options)
      if (doc.id !== docId || keyword.trim() === '') return nativeTask
      return extendTask(nativeTask, async (native) => {
        const ocrPages = await getPages()
        if (ocrPages.size === 0) return native
        const nativePages = new Set(native.results.map(r => r.pageIndex))
        const results = native.results.slice()
        let added = 0
        for (const [pageIndex, scan] of ocrPages) {
          if (nativePages.has(pageIndex) || nativeTextPages.has(pageIndex)) continue
          const page = doc.pages[pageIndex]
          if (!page) continue
          const hits = searchOcrPage(scan, page.size, keyword, options?.flags)
          if (hits.length > 0) {
            // A native page can lack this particular keyword. Only project onto empty pages.
            if (!indexed.has(pageIndex)) {
              const geometry = await engine.getPageGeometry(doc, page).toPromise()
              if (geometry.runs.length > 0) {
                nativeTextPages.add(pageIndex)
                continue
              }
              indexed.set(pageIndex, scan)
            }
            results.push(...hits)
            added += hits.length
          }
        }
        if (added === 0) return native
        results.sort((a, b) => a.pageIndex - b.pageIndex || a.charIndex - b.charIndex)
        return { results, total: results.length }
      })
    },
  }

  return new Proxy(engine, {
    get(target, key) {
      if (Object.hasOwn(overrides, key)) {
        return overrides[key as keyof typeof overrides]
      }
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
