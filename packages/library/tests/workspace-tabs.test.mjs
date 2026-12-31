import assert from 'node:assert/strict'
import { test } from 'node:test'
import { closePaper, INITIAL_TABS, openResource, remapPapers, restoreTabs } from '../src/client/workspace-tabs.ts'

test('a linked note and a page jump reuse the open paper and keep its notes visible', () => {
  const path = 'papers/Methods/Survey'
  const first = openResource(INITIAL_TABS, 'paper', path)
  const second = openResource(first, 'note', path + '/Review.md')
  const jumped = openResource(second, 'paper', path + '#page=3')
  assert.equal(jumped.active, path)
  assert.deepEqual(jumped.papers, [{ path, notePath: path + '/Review.md', target: path + '#page=3', notesOpen: true }])
  assert.equal(first.papers[0].notesOpen, false)
  assert.equal(INITIAL_TABS.papers.length, 0)
})

test('closing a paper selects its neighbor, never stealing focus from the library or a vault note', () => {
  const first = openResource(INITIAL_TABS, 'paper', 'papers/A')
  const both = openResource(first, 'paper', 'papers/B')
  const writing = openResource(both, 'note', 'notes/Plan.md')
  assert.equal(writing.active, 'notes')
  assert.equal(writing.notePath, 'notes/Plan.md')
  assert.equal(closePaper(writing, 'papers/A').active, 'notes')
  assert.equal(closePaper(both, 'papers/B').active, 'papers/A')
  assert.equal(closePaper({ ...both, active: 'papers/A' }, 'papers/A').active, 'papers/B')
  assert.equal(closePaper(first, 'papers/A').active, 'library')
})

test('restoring a session opens the library, deduplicates papers and ignores malformed storage', () => {
  assert.equal(restoreTabs('broken'), INITIAL_TABS)
  const tabs = restoreTabs(JSON.stringify([
    null, { path: 'papers/../private' }, { path: 'notes/doc.md' },
    { path: 'papers/A', notesOpen: true }, { path: 'papers/A' },
  ]))
  assert.deepEqual(tabs, { active: 'library', papers: [{ path: 'papers/A', target: 'papers/A', notesOpen: true }] })
})

test('moving an open paper preserves its sub-note and anchor, and trash removes only its own tab', () => {
  const source = 'papers/Research/A'
  const dest = 'papers/Archive/A'
  const other = openResource(INITIAL_TABS, 'paper', 'papers/Research/AB')
  const note = openResource(other, 'note', source + '/Methods.md')
  const before = openResource(note, 'paper', source + '#page=2')
  const moved = remapPapers(before, new Map([[source, dest]]))
  assert.equal(moved.active, dest)
  assert.equal(moved.papers[1].notePath, dest + '/Methods.md')
  assert.equal(moved.papers[1].target, dest + '#page=2')
  assert.equal(moved.papers[1].notesOpen, true)
  assert.deepEqual(remapPapers(moved, new Map([[dest, null]])), { ...other, active: 'library' })
})
