import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib'
import { writePdfBookmarks } from '../lib/bookmarks-write.js'

test('writes bookmarks after loading pdf-lib through Node', async () => {
  const source = await PDFDocument.create()
  source.addPage()

  const saved = await writePdfBookmarks(await source.save(), [{
    origin: null,
    title: 'Introduction',
    pageIndex: 0,
    children: [],
  }])

  const result = await PDFDocument.load(saved)
  const name = PDFName.of
  const outlines = result.catalog.lookup(name('Outlines'), PDFDict)
  const first = outlines.lookup(name('First'), PDFDict)
  const title = first.lookup(name('Title'))

  assert.ok(title instanceof PDFString || title instanceof PDFHexString)
  assert.equal(title.decodeText(), 'Introduction')
})

test('sequential bookmark saves succeed when origins and originalTitle are rebased after each save', async () => {
  const source = await PDFDocument.create()
  source.addPage()
  source.addPage()

  const first = await writePdfBookmarks(await source.save(), [
    { origin: null, title: 'Chapter 1', pageIndex: 0, children: [] },
    { origin: null, title: 'Chapter 2', pageIndex: 1, children: [] },
  ])

  // Delete Chapter 1, leaving Chapter 2 (which was at origin "1").
  const second = await writePdfBookmarks(first, [
    { origin: '1', originalTitle: 'Chapter 2', title: 'Chapter 2', children: [] },
  ])

  // Rebased origin is now "0" with originalTitle "Chapter 2"; renaming it and adding a new item succeeds.
  const third = await writePdfBookmarks(second, [
    { origin: '0', originalTitle: 'Chapter 2', title: 'Chapter 2 (Revised)', children: [] },
    { origin: null, title: 'Appendix', pageIndex: 1, children: [] },
  ])

  const result = await PDFDocument.load(third)
  const name = PDFName.of
  const outlines = result.catalog.lookup(name('Outlines'), PDFDict)
  const firstNode = outlines.lookup(name('First'), PDFDict)
  const secondNode = firstNode.lookup(name('Next'), PDFDict)
  const firstTitle = firstNode.lookup(name('Title'))
  const secondTitle = secondNode.lookup(name('Title'))

  assert.ok(firstTitle instanceof PDFString || firstTitle instanceof PDFHexString)
  assert.ok(secondTitle instanceof PDFString || secondTitle instanceof PDFHexString)
  assert.equal(firstTitle.decodeText(), 'Chapter 2 (Revised)')
  assert.equal(secondTitle.decodeText(), 'Appendix')
})
