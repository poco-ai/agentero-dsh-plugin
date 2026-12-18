import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  clearOutlineCache,
  getCachedOutline,
  rebaseSavedBookmarks,
  removeBookmark,
  setCachedOutline,
  updateBookmark,
  type EditableBookmark,
} from '../src/client/bookmark'
import { parseImportedVaultPath } from '../src/client/citations'
import {
  buildMarkAssetUrl,
  filterAnnotations,
  markEffectiveColor,
  markFromWire,
  swatchForCommentMark,
} from '../src/client/mark-wire'
import type { PaintMark } from '../src/client/pdf-panel'

test('buildMarkAssetUrl and markFromWire include workspace/sessionId for multi-workspace loads and stay clean when empty', () => {
  const withWorkspace = buildMarkAssetUrl('papers/p1/marks/abc.png', {
    scope: 'scope-b',
    workspace: '/Users/alice/ws b',
    sessionId: 'sess-1',
  })
  const parsedWs = new URL(withWorkspace, 'http://127.0.0.1')
  assert.equal(parsedWs.pathname, '/agentero/api/marks/asset')
  assert.equal(parsedWs.searchParams.get('path'), 'papers/p1/marks/abc.png')
  assert.equal(parsedWs.searchParams.get('scope'), 'scope-b')
  assert.equal(parsedWs.searchParams.get('workspace'), '/Users/alice/ws b')
  assert.equal(parsedWs.searchParams.get('sessionId'), null)

  // Falls back to sessionId when workspace is empty.
  const withSessionOnly = buildMarkAssetUrl('papers/p1/marks/abc.png', {
    scope: 'scope-b',
    workspace: '',
    sessionId: 'sess-2',
  })
  const parsedSid = new URL(withSessionOnly, 'http://127.0.0.1')
  assert.equal(parsedSid.searchParams.get('scope'), 'scope-b')
  assert.equal(parsedSid.searchParams.get('workspace'), null)
  assert.equal(parsedSid.searchParams.get('sessionId'), 'sess-2')

  // Works cleanly when workspace, sessionId, and scope are all empty.
  const bare = buildMarkAssetUrl('papers/p1/marks/abc.png', {})
  assert.equal(bare, '/agentero/api/marks/asset?path=papers%2Fp1%2Fmarks%2Fabc.png')

  const mark = markFromWire(
    {
      id: 'm1',
      kind: 'visual',
      page: 2,
      rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.3 }],
      space: 'norm',
      note: 'Figure 1',
      asset: 'papers/p1/marks/m1.png',
    },
    { scope: 'scope-b', workspace: '/ws/b' },
  )
  assert.ok(mark !== undefined)
  assert.equal(mark.asset, '/agentero/api/marks/asset?path=papers%2Fp1%2Fmarks%2Fm1.png&scope=scope-b&workspace=%2Fws%2Fb')
})

test('annotation color filter does not treat uncolored ask/visual/region marks as yellow', () => {
  const sample: PaintMark[] = [
    { id: 'h-default', kind: 'highlight', page: 1, rects: [{ x: 0, y: 0.1, w: 0.2, h: 0.05 }], space: 'norm', note: 'yellow default' },
    { id: 'h-green', kind: 'highlight', page: 1, rects: [{ x: 0, y: 0.2, w: 0.2, h: 0.05 }], space: 'norm', note: 'green hl', color: 'green' },
    { id: 'ask-1', kind: 'ask', page: 1, rects: [{ x: 0, y: 0.3, w: 0.2, h: 0.05 }], space: 'norm', note: 'question?' },
    { id: 'vis-1', kind: 'visual', page: 2, rects: [{ x: 0, y: 0.1, w: 0.4, h: 0.2 }], space: 'norm', note: 'crop', asset: '/agentero/api/marks/asset?path=x.png' },
    { id: 'vis-purple', kind: 'visual', page: 2, rects: [{ x: 0, y: 0.4, w: 0.4, h: 0.2 }], space: 'norm', note: 'purple crop', color: 'purple' },
    { id: 'reg-1', kind: 'region', page: 3, rects: [{ x: 0, y: 0.1, w: 0.4, h: 0.2 }], space: 'norm', note: 'legacy region' },
  ]

  assert.equal(markEffectiveColor(sample[0]!), 'yellow')
  assert.equal(markEffectiveColor(sample[1]!), 'green')
  assert.equal(markEffectiveColor(sample[2]!), undefined)
  assert.equal(markEffectiveColor(sample[3]!), undefined)
  assert.equal(markEffectiveColor(sample[4]!), 'purple')
  assert.equal(markEffectiveColor(sample[5]!), undefined)

  // Yellow filter returns ONLY the default yellow highlight — NOT ask, visual, or region!
  assert.deepEqual(filterAnnotations(sample, 'all', 'yellow').map(m => m.id), ['h-default'])
  assert.deepEqual(filterAnnotations(sample, 'all', 'green').map(m => m.id), ['h-green'])
  assert.deepEqual(filterAnnotations(sample, 'all', 'purple').map(m => m.id), ['vis-purple'])
  assert.deepEqual(filterAnnotations(sample, 'all', null).length, 6)
  assert.deepEqual(filterAnnotations(sample, 'region', null).map(m => m.id), ['vis-1', 'vis-purple', 'reg-1'])
  assert.deepEqual(filterAnnotations(sample, 'ask', null).map(m => m.id), ['ask-1'])
})

test('swatchForCommentMark uses actual highlight color instead of hardcoded yellow', () => {
  assert.equal(swatchForCommentMark({ kind: 'highlight', color: 'green' }), 'green')
  assert.equal(swatchForCommentMark({ kind: 'highlight', color: 'pink' }), 'pink')
  assert.equal(swatchForCommentMark({ kind: 'highlight', color: 'blue' }), 'blue')
  assert.equal(swatchForCommentMark({ kind: 'highlight', color: 'purple' }), 'purple')
  assert.equal(swatchForCommentMark({ kind: 'highlight' }), 'yellow')
  assert.equal(swatchForCommentMark({ kind: 'ask' }), 'green')
  assert.equal(swatchForCommentMark({ kind: 'translate' }), 'blue')
  assert.equal(swatchForCommentMark({ kind: 'visual' }), 'purple')
  assert.equal(swatchForCommentMark({ kind: 'region' }), 'purple')
  assert.equal(swatchForCommentMark({ kind: 'visual', color: 'pink' }), 'pink')
})

test('parseImportedVaultPath extracts vaultPath from all import API response shapes', () => {
  assert.equal(parseImportedVaultPath({ items: [{ id: 'p1', path: 'papers/attention' }] }), 'papers/attention')
  assert.equal(parseImportedVaultPath({ data: { items: [{ paperPath: 'papers/bert' }] } }), 'papers/bert')
  assert.equal(parseImportedVaultPath({ paper: { path: 'papers/gpt' } }), 'papers/gpt')
  assert.equal(parseImportedVaultPath({ path: 'papers/direct' }), 'papers/direct')
  assert.equal(
    parseImportedVaultPath({ items: [{ outcome: 'failed', path: 'papers/broken' }, { outcome: 'imported', path: 'papers/good' }] }),
    'papers/good',
  )
  assert.equal(parseImportedVaultPath({ items: [{ outcome: 'failed', path: 'papers/broken' }] }), undefined)
  assert.equal(parseImportedVaultPath({ ok: true }), undefined)
  assert.equal(parseImportedVaultPath(null), undefined)
})

test('outline rebase and session cache preserve saved bookmarks across close/reopen without reverting', () => {
  clearOutlineCache()
  const initial: EditableBookmark[] = [
    { id: '0', origin: '0', originalTitle: 'Intro', title: 'Intro', children: [] },
    { id: '1', origin: '1', originalTitle: 'Methods', title: 'Methods', children: [
      { id: '1.0', origin: '1.0', originalTitle: 'Setup', title: 'Setup', children: [] },
    ] },
  ]

  // Delete Intro and rename Methods -> Methodology, then rebase.
  const edited = updateBookmark(removeBookmark(initial, '0'), '1', node => ({ ...node, title: 'Methodology' }))
  const rebased = rebaseSavedBookmarks(edited)
  assert.equal(rebased.length, 1)
  assert.equal(rebased[0]?.origin, '0')
  assert.equal(rebased[0]?.originalTitle, 'Methodology')
  assert.equal(rebased[0]?.children[0]?.origin, '0.0')
  assert.equal(rebased[0]?.children[0]?.originalTitle, 'Setup')

  setCachedOutline('doc-1', rebased)
  const restored = getCachedOutline('doc-1')
  assert.ok(restored !== undefined)
  assert.equal(restored[0]?.title, 'Methodology')
  assert.equal(getCachedOutline('doc-2'), undefined)

  // Saving an empty outline (deleting the last bookmark) still caches [] so reopening stays empty.
  setCachedOutline('doc-1', [])
  assert.deepEqual(getCachedOutline('doc-1'), [])
  clearOutlineCache()
})
