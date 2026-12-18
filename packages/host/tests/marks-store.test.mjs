import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { deleteMark, readMarks, updateMark, writeMark } from '../lib/marks-store.js'
import { listVaultPdfVariants, locateVaultPdf } from '../lib/pdf-file.js'

const pageSize = { width: 600, height: 800 }
const rects = [{ x: 72, y: 140, w: 180, h: 14 }]

async function withPaper(run) {
  const vault = await mkdtemp(path.join(tmpdir(), 'agentero-marks-'))
  const paper = path.join(vault, 'papers', 'group', 'paper')
  await mkdir(paper, { recursive: true })
  try {
    await run(vault, 'papers/group/paper')
  } finally {
    await rm(vault, { recursive: true, force: true })
  }
}

test('a repeated highlight replaces the previous one instead of stacking', async () => {
  await withPaper(async (vault, ref) => {
    const first = await writeMark(vault, { ref, kind: 'highlight', quote: 'attention', page: 1, rects, pageSize, color: 'yellow' })
    assert.equal(first.ok, true)
    const second = await writeMark(vault, { ref, kind: 'highlight', quote: 'attention', page: 1, rects, pageSize, color: 'yellow' })
    assert.equal(second.ok, true)
    const cleared = await readMarks(vault, ref)
    assert.equal(cleared.ok, true)
    if (cleared.ok) assert.equal(cleared.marks.length, 0)
    // Highlight toggle-delete removes empty annotations.json and empty marks/ directory.
    await assert.rejects(stat(path.join(vault, 'papers/group/paper/marks/annotations.json')), { code: 'ENOENT' })
    await assert.rejects(stat(path.join(vault, 'papers/group/paper/marks')), { code: 'ENOENT' })

    await writeMark(vault, { ref, kind: 'highlight', quote: 'attention', page: 1, rects, pageSize, color: 'yellow' })
    const recolored = await writeMark(vault, { ref, kind: 'highlight', quote: 'attention', page: 1, rects, pageSize, color: 'green' })
    assert.equal(recolored.ok, true)
    const painted = await readMarks(vault, ref)
    assert.equal(painted.ok, true)
    if (!painted.ok) return
    assert.equal(painted.marks.length, 1)
    assert.equal(painted.marks[0]?.color, 'green')
    assert.equal(painted.marks[0]?.note, '')

    const noted = await writeMark(vault, {
      ref, kind: 'highlight', quote: 'attention', page: 1, rects, pageSize, color: 'green', comment: 'see figure 2',
    })
    assert.equal(noted.ok, true)
    const withNote = await readMarks(vault, ref)
    assert.equal(withNote.ok, true)
    if (!withNote.ok) return
    assert.equal(withNote.marks.length, 1)
    assert.equal(withNote.marks[0]?.note, 'see figure 2')

    const removed = await deleteMark(vault, ref, withNote.marks[0]?.id ?? '')
    assert.equal(removed.ok, true)
    const empty = await readMarks(vault, ref)
    assert.equal(empty.ok, true)
    if (empty.ok) assert.equal(empty.marks.length, 0)

    await assert.rejects(stat(path.join(vault, 'papers/group/paper/marks/annotations.json')), { code: 'ENOENT' })
    await assert.rejects(stat(path.join(vault, 'papers/group/paper/marks')), { code: 'ENOENT' })
  })
})

test('a nearby highlight on another line is kept', async () => {
  await withPaper(async (vault, ref) => {
    await writeMark(vault, { ref, kind: 'highlight', quote: 'first', page: 1, rects, pageSize, color: 'yellow' })
    await writeMark(vault, {
      ref,
      kind: 'highlight',
      quote: 'second',
      page: 1,
      rects: [{ x: 72, y: 180, w: 180, h: 14 }],
      pageSize,
      color: 'pink',
    })
    const marks = await readMarks(vault, ref)
    assert.equal(marks.ok, true)
    if (marks.ok) assert.equal(marks.marks.length, 2)
  })
})

test('PDF variants are discovered and marks scope cleanly by sourcePdfKey and sibling paper notes', async () => {
  await withPaper(async (vault, ref) => {
    await mkdir(path.join(vault, ref, 'translations'), { recursive: true })
    await writeFile(path.join(vault, ref, 'paper.pdf'), '%PDF-main')
    await writeFile(path.join(vault, ref, 'paper.zh.pdf'), '%PDF-zh-sidecar')
    await writeFile(path.join(vault, ref, 'translations', 'translated.pdf'), '%PDF-translated')
    await writeFile(path.join(vault, ref, 'translations', 'bilingual.pdf'), '%PDF-bilingual')
    await writeFile(path.join(vault, ref, 'review.md'), '# Second Note\n')

    const variants = await listVaultPdfVariants(vault, ref)
    assert.equal(variants.status, 200)
    if (variants.status === 200) {
      assert.equal(variants.mainPdf, 'papers/group/paper/paper.pdf')
      assert.deepEqual(variants.variants.map((v) => ({ id: v.id, kind: v.kind, path: v.path })), [
        { id: 'bilingual', kind: 'bilingual', path: 'papers/group/paper/translations/bilingual.pdf' },
        { id: 'translated', kind: 'translated', path: 'papers/group/paper/translations/translated.pdf' },
        { id: 'zh-CN', kind: 'translated', path: 'papers/group/paper/paper.zh.pdf' },
      ])
    }

    const mainLoc = await locateVaultPdf(vault, ref)
    assert.equal(mainLoc.status, 200)
    if (mainLoc.status === 200) assert.equal(mainLoc.relativePath, 'papers/group/paper/paper.pdf')

    const varLoc = await locateVaultPdf(vault, ref, 'translated')
    assert.equal(varLoc.status, 200)
    if (varLoc.status === 200) assert.equal(varLoc.relativePath, 'papers/group/paper/translations/translated.pdf')

    // Write one highlight on main PDF and one at identical coords on translated.pdf (5edd2f502).
    await writeMark(vault, { ref, kind: 'highlight', quote: 'main quote', page: 1, rects, pageSize, color: 'yellow' })
    await writeMark(vault, {
      ref: `${ref}/translations/translated.pdf`,
      kind: 'highlight',
      quote: 'translated quote',
      page: 1,
      rects,
      pageSize,
      color: 'blue',
    })

    const mainMarks = await readMarks(vault, ref)
    assert.equal(mainMarks.ok, true)
    if (mainMarks.ok) {
      assert.equal(mainMarks.marks.length, 1)
      assert.equal(mainMarks.marks[0]?.color, 'yellow')
    }

    const translatedMarks = await readMarks(vault, `${ref}/translations/translated.pdf`)
    assert.equal(translatedMarks.ok, true)
    if (translatedMarks.ok) {
      assert.equal(translatedMarks.marks.length, 1)
      assert.equal(translatedMarks.marks[0]?.color, 'blue')
      assert.equal(translatedMarks.marks[0]?.sourcePdfKey, 'translations/translated.pdf')
    }

    // Reading marks from a non-NOTES.md note inside the paper folder resolves to the paper's marks (f26d92bdc).
    const fromSiblingNote = await readMarks(vault, `${ref}/review.md`)
    assert.equal(fromSiblingNote.ok, true)
    if (fromSiblingNote.ok) {
      assert.equal(fromSiblingNote.paperPath, ref)
      assert.equal(fromSiblingNote.marks.length, 1)
    }
  })
})

const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('visual/region marks normalize persisted kind to visual while reading legacy region files cleanly', async () => {
  await withPaper(async (vault, ref) => {
    const regionWrite = await writeMark(vault, {
      ref,
      kind: 'region',
      quote: '',
      page: 2,
      rects,
      pageSize,
      comment: 'Region diagram',
      imageBase64: TINY_PNG,
    })
    assert.equal(regionWrite.ok, true)
    if (!regionWrite.ok) return
    const diskJson = JSON.parse(await readFile(path.join(vault, regionWrite.path), 'utf8'))
    assert.equal(diskJson.kind, 'visual')

    // Legacy on-disk JSON file containing `kind: "region"` still loads cleanly.
    const legacyId = 'legacy-region-1'
    const marksDir = path.join(vault, ref, 'marks')
    await writeFile(path.join(marksDir, `${legacyId}.json`), JSON.stringify({
      version: 2,
      kind: 'region',
      id: legacyId,
      paperPath: ref,
      anchor: { page: 3, rects: [{ x: 0.1, y: 0.2, w: 0.4, h: 0.2 }], quote: 'Old crop' },
      comment: 'Legacy region note',
    }))

    const listed = await readMarks(vault, ref)
    assert.equal(listed.ok, true)
    if (!listed.ok) return
    assert.equal(listed.marks.length, 2)
    for (const mark of listed.marks) {
      assert.equal(mark.kind, 'visual')
    }
    const legacy = listed.marks.find(m => m.id === legacyId)
    assert.equal(legacy?.note, 'Legacy region note')
    assert.equal(legacy?.page, 3)

    // Patching a legacy region mark normalizes it on disk to visual too.
    const patched = await updateMark(vault, { ref, id: legacyId, comment: 'Updated legacy' })
    assert.equal(patched.ok, true)
    const updatedDisk = JSON.parse(await readFile(path.join(marksDir, `${legacyId}.json`), 'utf8'))
    assert.equal(updatedDisk.kind, 'visual')
    assert.equal(updatedDisk.comment, 'Updated legacy')
  })
})

test('clearing comment on ask and translate marks preserves empty string instead of reverting', async () => {
  await withPaper(async (vault, ref) => {
    const askWrite = await writeMark(vault, {
      ref,
      kind: 'ask',
      quote: 'Self-attention',
      page: 1,
      rects,
      pageSize,
      question: 'Why scale by sqrt(d_k)?',
    })
    assert.equal(askWrite.ok, true)
    if (!askWrite.ok) return
    const askId = askWrite.ids[0]

    const trWrite = await writeMark(vault, {
      ref,
      kind: 'translate',
      quote: 'Attention is all you need.',
      page: 1,
      rects,
      pageSize,
      result: '注意力机制就是你所需要的全部。',
    })
    assert.equal(trWrite.ok, true)
    if (!trWrite.ok) return
    const trId = trWrite.ids[0]

    const initial = await readMarks(vault, ref)
    assert.equal(initial.ok, true)
    if (!initial.ok) return
    assert.equal(initial.marks.find(m => m.id === askId)?.note, 'Why scale by sqrt(d_k)?')
    assert.equal(initial.marks.find(m => m.id === trId)?.note, '注意力机制就是你所需要的全部。')

    // Explicitly clearing comment must preserve `comment: ""` and NOT fall back to question/result.
    const clearAsk = await updateMark(vault, { ref, id: askId, comment: '' })
    assert.equal(clearAsk.ok, true)
    const clearTr = await updateMark(vault, { ref, id: trId, comment: '   ' })
    assert.equal(clearTr.ok, true)

    const askDisk = JSON.parse(await readFile(path.join(vault, askWrite.path), 'utf8'))
    const trDisk = JSON.parse(await readFile(path.join(vault, trWrite.path), 'utf8'))
    assert.equal(askDisk.comment, '')
    assert.equal(trDisk.comment, '')

    const afterClear = await readMarks(vault, ref)
    assert.equal(afterClear.ok, true)
    if (!afterClear.ok) return
    assert.equal(afterClear.marks.find(m => m.id === askId)?.note, '')
    assert.equal(afterClear.marks.find(m => m.id === trId)?.note, '')
  })
})

test('deleting marks removes empty annotations.json, marks/assets/, and marks/ cleanly while keeping non-empty dirs', async () => {
  await withPaper(async (vault, ref) => {
    const hl = await writeMark(vault, { ref, kind: 'highlight', quote: 'q', page: 1, rects, pageSize, color: 'blue' })
    assert.equal(hl.ok, true)
    const vis = await writeMark(vault, {
      ref,
      kind: 'visual',
      quote: '',
      page: 2,
      rects,
      pageSize,
      asset: { mediaType: 'image/png', data: TINY_PNG },
    })
    assert.equal(vis.ok, true)
    if (!hl.ok || !vis.ok) return

    const marksDir = path.join(vault, ref, 'marks')
    const assetsDir = path.join(marksDir, 'assets')
    assert.ok(await stat(path.join(marksDir, 'annotations.json')))
    assert.ok(await stat(path.join(assetsDir, `${vis.ids[0]}.png`)))

    // Delete highlight first: annotations.json removed, marks/ kept because visual mark remains.
    assert.equal((await deleteMark(vault, ref, hl.ids[0])).ok, true)
    await assert.rejects(stat(path.join(marksDir, 'annotations.json')), { code: 'ENOENT' })
    assert.ok(await stat(marksDir))

    // Delete visual mark: assets/<id>.png, marks/assets/, and marks/ are all removed.
    assert.equal((await deleteMark(vault, ref, vis.ids[0])).ok, true)
    await assert.rejects(stat(assetsDir), { code: 'ENOENT' })
    await assert.rejects(stat(marksDir), { code: 'ENOENT' })
  })
})
