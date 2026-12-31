import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import {
  hasMatchedCitationMetadata,
  matchedRecordBibtex,
  parseCitationCheckResults,
} from '../src/client/citations.ts'
import { en, zh } from '../src/client/locale.ts'
import { groupReadingLines } from '../src/client/translation/reading-order.ts'

async function loadSentencePairing() {
  const entry = fileURLToPath(new URL('../src/client/translation/sentence-pairing.ts', import.meta.url))
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
  })
  const code = result.outputFiles[0]?.text ?? ''
  return import(`data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`)
}

test('groupReadingLines defers oversized /FontBBox glyphs without reordering lines or inflating line bounds', () => {
  // Two normal lines at y=10..20 (bottom=20) and y=24..34 (bottom=34), each 10pt em size.
  // An isolated caption/bar glyph on line 1 has an inflated 40pt FontBBox height (>2.2 * 10pt)
  // whose bottom extends to y=50, below line 2!
  const items = [
    { id: 'l2-a', x: 10, y: 24, width: 30, height: 10, size: 10 },
    { id: 'l2-b', x: 45, y: 24, width: 30, height: 10, size: 10 },
    { id: 'oversized', x: 85, y: 10, width: 10, height: 40, size: 10 },
    { id: 'l1-a', x: 10, y: 10, width: 30, height: 10, size: 10 },
    { id: 'l1-b', x: 45, y: 10, width: 30, height: 10, size: 10 },
  ]

  const lines = groupReadingLines(items, item => ({
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    size: item.size,
  }))

  assert.equal(lines.length, 2)
  // Attached to line 1 (matching its top=10) without colliding horizontally with normal text,
  // and sorted left-to-right on line 1.
  assert.deepEqual(
    lines[0]?.items.map(i => i.id),
    ['l1-a', 'l1-b', 'oversized'],
  )
  assert.deepEqual(
    lines[1]?.items.map(i => i.id),
    ['l2-a', 'l2-b'],
  )
  // Line 1 bounds are not polluted by the 40pt inflated box.
  assert.equal(lines[0]?.top, 10)
  assert.equal(lines[0]?.bottom, 20)
  assert.equal(lines[1]?.top, 24)
  assert.equal(lines[1]?.bottom, 34)
})

test('groupReadingLines prefers non-colliding normal line and sorts by median baseline', () => {
  // Upper line (y=10..20, bottom=20, x=10..70) and lower line (y=16..26, bottom=26, x=80..120)
  // are >4.5pt apart in baseline so they form two distinct buckets.
  // An oversized glyph at x=20..32, y=13..43 (size=10, height=30 > 22) has topDist=3 to both,
  // collides horizontally with upper-a, and does not collide with lower-a.
  const items = [
    { id: 'upper-a', x: 10, y: 10, width: 60, height: 10, size: 10 },
    { id: 'lower-a', x: 80, y: 16, width: 40, height: 10, size: 10 },
    { id: 'tall-in-lower', x: 20, y: 13, width: 12, height: 30, size: 10 },
  ]
  const lines = groupReadingLines(items, item => ({
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    size: item.size,
  }))
  assert.equal(lines.length, 2)
  assert.deepEqual(lines[0]?.items.map(i => i.id), ['upper-a'])
  assert.deepEqual(lines[1]?.items.map(i => i.id), ['tall-in-lower', 'lower-a'])

  // When every box is oversized, fallback still groups rather than dropping items.
  const allOversized = groupReadingLines(
    [
      { id: 'a', x: 10, y: 10, width: 20, height: 30, size: 10 },
      { id: 'b', x: 40, y: 10, width: 20, height: 30, size: 10 },
    ],
    item => ({ x: item.x, y: item.y, width: item.width, height: item.height, size: item.size }),
  )
  assert.equal(allOversized.length, 1)
  assert.deepEqual(allOversized[0]?.items.map(i => i.id), ['a', 'b'])
})

test('sentenceIndexAtPoint bridges inter-line leading gaps and inline spaces without bloating outer margins', async () => {
  const { sentenceIndexAtPoint } = await loadSentencePairing()
  // Sentence 0 wraps across line 1 (y=10..20) and left half of line 2 (y=32..42, 12pt leading gap).
  // Sentence 1 starts on the right half of line 2 (x=130..240) with a 10pt inline gap.
  const entries = [
    {
      index: 0,
      boxes: [
        { x: 20, y: 10, w: 220, h: 10 },
        { x: 20, y: 32, w: 100, h: 10 },
      ],
    },
    {
      index: 1,
      boxes: [
        { x: 130, y: 32, w: 110, h: 10 },
      ],
    },
  ]

  // Inside the 12pt vertical gap between line 1 (bottom=20) and line 2 (top=32): midpoint is y=26.
  assert.equal(sentenceIndexAtPoint(entries, 60, 23), 0)
  assert.equal(sentenceIndexAtPoint(entries, 60, 26), 0)
  assert.equal(sentenceIndexAtPoint(entries, 60, 29), 0)
  // On the right side of the vertical gap: closer to line 1 -> sentence 0, closer to line 2 -> sentence 1.
  assert.equal(sentenceIndexAtPoint(entries, 180, 23), 0)
  assert.equal(sentenceIndexAtPoint(entries, 180, 29), 1)
  // Inline horizontal gap on line 2 (120..130): midpoint is x=125.
  assert.equal(sentenceIndexAtPoint(entries, 122, 37), 0)
  assert.equal(sentenceIndexAtPoint(entries, 128, 37), 1)
  // Outer margins remain tight.
  assert.equal(sentenceIndexAtPoint(entries, 60, 8), -1)
  assert.equal(sentenceIndexAtPoint(entries, 60, 44), -1)
  assert.equal(sentenceIndexAtPoint(entries, 15, 15), -1)
})

test('hitTestSourceSentence and hitTestTranslatedSentence stay continuous across wrapped lines', async () => {
  const {
    buildParagraphPairingModel,
    hitTestSourceSentence,
    hitTestTranslatedSentence,
  } = await loadSentencePairing()
  const style = { font: 'Times', size: 10, bold: false, italic: false, color: { r: 0, g: 0, b: 0 } }
  const firstSentence = 'First sentence wraps across two lines.'
  const secondSentence = 'Second follows.'
  const sourceText = `${firstSentence} ${secondSentence}`
  const characters = Array.from(sourceText, (text, index) => {
    const onLine2 = index >= 22
    const x = onLine2 ? 20 + (index - 22) * 6 : 20 + index * 6
    const y = onLine2 ? 44 : 20
    return {
      index,
      text,
      box: { x, y, w: 6, h: 10 },
      visualBox: { x, y, w: 6, h: 10 },
      style,
    }
  })
  const paragraph = {
    id: 'p1',
    pageIndex: 0,
    box: { x: 20, y: 20, w: 220, h: 40 },
    characters,
    formulas: [],
    styles: {},
    source: sourceText,
    protectedText: sourceText,
    style,
    firstLineIndent: 0,
    heading: false,
  }
  const translated = '第一句跨越两行显示。第二句紧随其后。'
  const layout = {
    id: 'p1',
    box: paragraph.box,
    sourceBox: paragraph.box,
    scale: 1,
    fits: true,
    units: [
      { text: '第一句跨越', x: 20, y: 28, width: 60, height: 10, fontSize: 10, font: 'cjk', color: style.color, translatedOffset: 0 },
      { text: '两行显示。', x: 20, y: 52, width: 60, height: 10, fontSize: 10, font: 'cjk', color: style.color, translatedOffset: 5 },
      { text: '第二句紧随其后。', x: 90, y: 52, width: 80, height: 10, fontSize: 10, font: 'cjk', color: style.color, translatedOffset: 10 },
    ],
  }
  const model = buildParagraphPairingModel(paragraph, translated, layout)

  // Source inter-line leading gap between y=20..30 and y=44..54 (14pt gap!) stays continuous on sentence 0.
  assert.equal(hitTestSourceSentence([model], 40, 36)?.sourceSentenceIndex, 0)
  // Translated inter-line leading gap between line 1 and line 2 stays continuous on sentence 0.
  assert.equal(hitTestTranslatedSentence(model, 40, 38), 0)
  // Translated inline gap between sentence 0 (x=20..80) and sentence 1 (x=90..170) splits at x=85.
  assert.equal(hitTestTranslatedSentence(model, 82, 48), 0)
  assert.equal(hitTestTranslatedSentence(model, 88, 48), 1)
})

test('matchedRecordBibtex formats @article entries, sanitizes citekeys, and omits empty fields', () => {
  const verdict = {
    id: 'ref-1',
    status: 'suspect',
    matchedTitle: 'Attention Is All You Need',
    authors: ['Ashish Vaswani', 'Noam Shazeer'],
    year: '2017',
    venue: 'NeurIPS',
    doi: '10.5555/3295222.3295349',
    arxivId: '1706.03762',
  }

  const bib = matchedRecordBibtex(verdict)
  assert.equal(
    bib,
    [
      '@article{vaswani2017,',
      '  title = {Attention Is All You Need},',
      '  author = {Ashish Vaswani and Noam Shazeer},',
      '  year = {2017},',
      '  journal = {NeurIPS},',
      '  doi = {10.5555/3295222.3295349},',
      '  eprint = {1706.03762},',
      '  url = {https://doi.org/10.5555/3295222.3295349}',
      '}',
    ].join('\n'),
  )
  assert.equal(hasMatchedCitationMetadata(verdict), true)

  // Punctuated/accented surname & "Last, First" format, explicit URL, omitted empty fields.
  const accented = {
    id: 'ref-2',
    status: 'verified',
    matchedTitle: 'Structured Attention',
    authors: ["O'Connor, François-Xavier"],
    year: '2020a',
    venue: '   ',
    url: 'https://openreview.net/forum?id=abc',
  }
  const accentedBib = matchedRecordBibtex(accented)
  assert.ok(accentedBib.startsWith('@article{oconnor2020a,'))
  assert.ok(!accentedBib.includes('journal ='))
  assert.ok(!accentedBib.includes('doi ='))
  assert.ok(!accentedBib.includes('eprint ='))
  assert.ok(accentedBib.includes('  url = {https://openreview.net/forum?id=abc}'))

  // Fallback citekey to "reference" when author/year are missing or non-ASCII, and fallback fields from ref.
  const minimal = {
    id: 'ref-3',
    status: 'suspect',
    matchedTitle: 'Untracked Report',
    authors: ['张三'],
  }
  assert.equal(
    matchedRecordBibtex(minimal),
    [
      '@article{reference,',
      '  title = {Untracked Report},',
      '  author = {张三}',
      '}',
    ].join('\n'),
  )

  const refFallback = {
    id: 'ref-4',
    display: '[4]',
    raw: '[4] Smith. Fallback Paper. ICML, 2021.',
    title: 'Fallback Paper',
    authors: ['Jane Smith'],
    year: '2021',
    venue: 'ICML',
    arxivId: '2101.00001',
    inVault: false,
  }
  const mergedBib = matchedRecordBibtex({ id: 'ref-4', status: 'verified', matchedTitle: 'Authoritative Title' }, refFallback)
  assert.ok(mergedBib.startsWith('@article{smith2021,'))
  assert.ok(mergedBib.includes('  title = {Authoritative Title},'))
  assert.ok(mergedBib.includes('  journal = {ICML},'))
  assert.ok(mergedBib.includes('  url = {https://arxiv.org/abs/2101.00001}'))

  assert.equal(hasMatchedCitationMetadata({ id: 'ref-5', status: 'not_found', matchedTitle: 'Ignored' }), false)
})

test('parseCitationCheckResults preserves multiple issues and matched url', () => {
  const parsed = parseCitationCheckResults({
    results: [
      {
        id: 'ref-1',
        status: 'suspect',
        matched: {
          title: 'Corrected Title',
          authors: ['Ada Lovelace'],
          year: '2022',
          url: 'https://example.org/paper',
        },
        issues: [
          { field: 'title', message: 'Title differs from matched record' },
          { field: 'year', message: 'Year 2021 differs from 2022' },
          { field: 'venue', message: 'Venue mismatch' },
        ],
      },
    ],
  })
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0]?.url, 'https://example.org/paper')
  assert.equal(parsed[0]?.issues?.length, 3)
  assert.equal(parsed[0]?.issues?.[2]?.message, 'Venue mismatch')
  assert.equal(parsed[0]?.message, 'Title differs from matched record')
})

test('zh and en locale dictionaries keep identical keys and non-empty values', () => {
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()
  assert.deepEqual(zhKeys, enKeys)
  for (const key of zhKeys) {
    assert.ok(zh[key].trim() !== '', `zh.${key} must not be empty`)
    assert.ok(en[key].trim() !== '', `en.${key} must not be empty`)
  }
})

test('an offline or unavailable check is not a negative citation verdict', () => {
  for (const status of ['offline', 'unavailable']) {
    const [result] = parseCitationCheckResults({ results: [{ id: 'a', status }] })
    assert.equal(result.status, status)
    assert.equal(hasMatchedCitationMetadata(result), false)
  }
})
