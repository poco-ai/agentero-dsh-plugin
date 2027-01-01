import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MatchFlag,
  type PdfDocumentObject,
  type PdfEngine,
  type PdfPageGeometry,
  type PdfPageObject,
  PdfTaskHelper,
  type SearchAllPagesResult,
} from '@embedpdf/models'
import {
  OCR_LAYOUT_FILES,
  buildOcrPageGeometry,
  parseOcrLayoutPages,
  searchOcrPage,
  withOcrLayout,
} from '../src/client/ocr-engine'

function makeDoc(id: string, pageCount: number): PdfDocumentObject {
  const pages: PdfPageObject[] = Array.from({ length: pageCount }, (_, index) => ({
    index,
    size: { width: 600, height: 800 },
  })) as PdfPageObject[]
  return { id, pageCount, pages } as PdfDocumentObject
}

function makeFakeEngine(opts: {
  nativeGeometries: Map<number, PdfPageGeometry>
  nativeSlices?: Map<number, string>
  nativeSearch?: SearchAllPagesResult
}): PdfEngine {
  return {
    getPageGeometry(_doc, page) {
      return PdfTaskHelper.resolve(opts.nativeGeometries.get(page.index) ?? { runs: [] })
    },
    getTextSlices(_doc, slices) {
      return PdfTaskHelper.resolve(
        slices.map(s => (opts.nativeSlices?.get(s.pageIndex) ?? '').slice(s.charIndex, s.charIndex + s.charCount)),
      )
    },
    searchAllPages() {
      return PdfTaskHelper.resolve(opts.nativeSearch ?? { results: [], total: 0 })
    },
  } as unknown as PdfEngine
}

test('embedded-text PDF pages stay on the native text layer and never invoke OCR loader', async () => {
  const doc = makeDoc('native-doc', 1)
  const nativeGeometry: PdfPageGeometry = {
    runs: [{
      charStart: 0,
      rect: { x: 60, y: 80, width: 120, height: 14 },
      glyphs: [{ x: 60, y: 80, width: 10, height: 14, flags: 0 }],
      fontSize: 14,
    }],
  }
  const engine = makeFakeEngine({
    nativeGeometries: new Map([[0, nativeGeometry]]),
    nativeSlices: new Map([[0, 'Native PDF text']]),
  })
  let loadCalls = 0
  const wrapped = withOcrLayout(engine, 'native-doc', async () => {
    loadCalls += 1
    return {
      items: [{ id: 'p1', page: 1, bbox: { x: 0.1, y: 0.1, w: 0.5, h: 0.1 }, text: 'Should not override' }],
    }
  })

  const geo = await wrapped.getPageGeometry(doc, doc.pages[0]!).toPromise()
  assert.deepEqual(geo, nativeGeometry)
  assert.equal(loadCalls, 0)

  const slices = await wrapped.getTextSlices(doc, [{ pageIndex: 0, charIndex: 0, charCount: 6 }]).toPromise()
  assert.deepEqual(slices, ['Native'])
})

test('missing or malformed OCR artifacts fall back gracefully to native geometry and search', async () => {
  const doc = makeDoc('scan-no-ocr', 1)
  const engine = makeFakeEngine({ nativeGeometries: new Map() })
  const wrappedMissing = withOcrLayout(engine, 'scan-no-ocr', async () => undefined)
  const geoMissing = await wrappedMissing.getPageGeometry(doc, doc.pages[0]!).toPromise()
  assert.deepEqual(geoMissing, { runs: [] })

  const wrappedError = withOcrLayout(engine, 'scan-no-ocr', async () => {
    throw new Error('network down')
  })
  const searchError = await wrappedError.searchAllPages(doc, 'hello').toPromise()
  assert.deepEqual(searchError, { results: [], total: 0 })
})

test('parseOcrLayoutPages handles layout-index items, layout regions, word boxes, and [l,t,r,b] arrays', () => {
  const fromIndex = parseOcrLayoutPages({
    schemaVersion: 1,
    items: [
      { id: 'b2', page: 1, readingOrder: 2, bbox: { x: 0.1, y: 0.3, w: 0.4, h: 0.05 }, text: 'Second block' },
      { id: 'b1', page: 1, readingOrder: 1, bbox: { x: 0.1, y: 0.1, w: 0.4, h: 0.05 }, text: 'First block' },
    ],
  })
  const p0 = fromIndex.get(0)!
  assert.equal(p0.text, 'First block\nSecond block')
  assert.ok(p0.boxes[0]!.y < p0.boxes[p0.text.indexOf('Second')]!.y)

  const fromWords = parseOcrLayoutPages({
    regions: [{
      id: 'r1',
      pageIndex: 1,
      words: [
        { text: 'Hello', bbox: [6554, 6554, 19661, 9830] },
        { text: 'world', bbox: [22937, 6554, 36044, 9830] },
      ],
    }],
  })
  const p1 = fromWords.get(1)!
  assert.equal(p1.text, 'Hello world')
  const geo = buildOcrPageGeometry(p1, { width: 600, height: 800 })
  assert.equal(geo.runs.length, 1)
  assert.ok(geo.runs[0]!.rect.x > 55 && geo.runs[0]!.rect.x < 65)
  assert.ok(geo.runs[0]!.rect.y > 75 && geo.runs[0]!.rect.y < 85)
  assert.ok(geo.runs[0]!.rect.width > 250)
})

test('withOcrLayout projects selection slices and merges search hits cleanly on mixed PDFs', async () => {
  const doc = makeDoc('mixed-doc', 2)
  const nativeGeometry: PdfPageGeometry = {
    runs: [{
      charStart: 0,
      rect: { x: 40, y: 40, width: 100, height: 12 },
      glyphs: [{ x: 40, y: 40, width: 10, height: 12, flags: 0 }],
      fontSize: 12,
    }],
  }
  const nativeSearch: SearchAllPagesResult = {
    results: [{
      pageIndex: 0,
      charIndex: 0,
      charCount: 5,
      rects: [{ origin: { x: 40, y: 40 }, size: { width: 50, height: 12 } }],
      context: { before: '', match: 'Model', after: '', truncatedLeft: false, truncatedRight: false },
    }],
    total: 1,
  }
  const engine = makeFakeEngine({
    nativeGeometries: new Map([[0, nativeGeometry]]),
    nativeSlices: new Map([[0, 'Model overview']]),
    nativeSearch,
  })
  const wrapped = withOcrLayout(engine, 'mixed-doc', async () => ({
    schemaVersion: 1,
    items: [
      { id: 'p0-ocr', page: 1, bbox: { x: 0.1, y: 0.1, w: 0.5, h: 0.05 }, text: 'Model duplicate ignored' },
      { id: 'p1-ocr', page: 2, bbox: { x: 0.1, y: 0.2, w: 0.6, h: 0.05 }, text: 'Sparse model beats modeling baseline' },
    ],
  }))

  // Page 0 stays native; page 1 gets projected OCR geometry.
  const g0 = await wrapped.getPageGeometry(doc, doc.pages[0]!).toPromise()
  const g1 = await wrapped.getPageGeometry(doc, doc.pages[1]!).toPromise()
  assert.deepEqual(g0, nativeGeometry)
  assert.ok(g1.runs.length > 0)
  assert.ok(Math.abs(g1.runs[0]!.rect.x - 60) < 0.01)
  assert.ok(Math.abs(g1.runs[0]!.rect.y - 160) < 0.01)

  const slices = await wrapped.getTextSlices(doc, [
    { pageIndex: 0, charIndex: 0, charCount: 5 },
    { pageIndex: 1, charIndex: 7, charCount: 5 },
  ]).toPromise()
  assert.deepEqual(slices, ['Model', 'model'])

  // Search merges native hit on page 0 + OCR hit on page 1 without duplicating page 0.
  const merged = await wrapped.searchAllPages(doc, 'model').toPromise()
  assert.equal(merged.total, 3)
  assert.equal(merged.results[0]!.pageIndex, 0)
  assert.equal(merged.results[1]!.pageIndex, 1)
  assert.equal(merged.results[2]!.pageIndex, 1)

  // MatchWholeWord skips "modeling" and MatchCase skips lowercase "model".
  const page1 = parseOcrLayoutPages({
    items: [{ id: 'p1-ocr', page: 2, bbox: { x: 0.1, y: 0.2, w: 0.6, h: 0.05 }, text: 'Sparse model beats modeling baseline' }],
  }).get(1)!
  assert.equal(searchOcrPage(page1, { width: 600, height: 800 }, 'model', [MatchFlag.MatchWholeWord]).length, 1)
  assert.equal(searchOcrPage(page1, { width: 600, height: 800 }, 'Model', [MatchFlag.MatchCase]).length, 0)
})

test('raw OCR takes priority over a figure-only sidebar and never adds hits to a native page', async () => {
  const doc = makeDoc('ocr-priority', 2)
  const box = { x: 0.1, y: 0.1, w: 0.6, h: 0.05 }
  const files = {
    'layout-index.json': { items: [{ page: 1, title: 'Figure 1', bbox: box }] },
    'layout.json': { regions: [0, 1].map(pageIndex => ({ pageIndex, text: 'OCR text', bbox: box })) },
  }
  const native = parseOcrLayoutPages({ items: [{ page: 1, text: 'Native text', bbox: box }] }).get(0)!
  const engine = makeFakeEngine({
    nativeGeometries: new Map([[0, buildOcrPageGeometry(native, { width: 600, height: 800 })]]),
  })
  const wrapped = withOcrLayout(engine, doc.id, async () => files[OCR_LAYOUT_FILES[0]])
  const matches = await wrapped.searchAllPages(doc, 'OCR').toPromise()
  assert.deepEqual(matches.results.map(hit => hit.pageIndex), [1])
})
