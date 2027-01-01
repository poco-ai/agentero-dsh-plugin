import assert from 'node:assert/strict'
import { test } from 'node:test'
import { libraryColumnLayout } from '../src/client/library-column-layout.ts'

test('default columns keep the responsive layout and a flexible title', () => {
  const { columns, minWidthRem } = libraryColumnLayout([], {})
  assert.equal(minWidthRem, undefined)
  assert.equal(columns.find(col => col.key === 'title').width, undefined)
})

test('custom columns reserve 14rem for the title even when fixed columns exceed the viewport', () => {
  const properties = [{ id: 'progress' }, { id: 'topic' }]
  const { columns, minWidthRem } = libraryColumnLayout(properties, {})
  const fixedRem = columns.reduce((sum, col) => sum + (col.width ?? 0), 0)
  assert.equal(columns.find(col => col.key === 'title').width, undefined)
  assert.equal(Math.max(806, minWidthRem * 16) - fixedRem * 16, 224)
})

test('resizing counts only visible columns and respects an explicit title width', () => {
  const properties = [{ id: 'topic' }]
  const widths = { authors: 11, 'prop:topic': 13, 'prop:removed': 22 }
  const fixedRem = 2 + 11 + 10.5 + 4.5 + 9 + 13 + 6
  assert.equal(libraryColumnLayout(properties, widths).minWidthRem, fixedRem + 14)
  assert.equal(libraryColumnLayout(properties, { ...widths, title: 18 }).minWidthRem, fixedRem + 18)
  assert.equal(libraryColumnLayout([], { authors: 11 }).minWidthRem, fixedRem - 13 + 14)
})
