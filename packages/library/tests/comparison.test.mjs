import assert from 'node:assert/strict'
import { test } from 'node:test'
import { comparisonFields, comparisonMarkdown } from '../src/client/comparison.ts'

test('comparison follows selection order, shows partial data, and escapes Markdown table cells', () => {
  const papers = [
    { title: 'B', openId: 'papers/Reviews/B', authors: 'Kim', year: '2023', tags: [], abstract: 'x | y\nrest' },
    { title: 'A', openId: 'papers/A', authors: 'Wu', year: '', tags: [{ name: '综述' }] },
  ]
  const t = name => name
  assert.deepEqual(comparisonFields(papers, t).map(row => row.label), ['colAuthors', 'colYear', 'colTags', 'fieldAbstract'])
  assert.deepEqual(comparisonMarkdown(papers, t).split('\n'), [
    '| colTitle | [[papers/Reviews/B\\|B]] | [[papers/A\\|A]] |',
    '| --- | --- | --- |',
    '| colAuthors | Kim | Wu |',
    '| colYear | 2023 | — |',
    '| colTags | — | 综述 |',
    '| fieldAbstract | x \\| y rest | — |',
  ])
})

test('comparison tables keep paper links and numbered references when pasted into notes', async () => {
  const { loadHarness } = await import('../../notes/tests/bundle.mjs')
  const { read, save } = await loadHarness('markdown-harness.ts')
  const note = comparisonMarkdown([
    { title: 'A | B', openId: 'papers/Some_Name', tags: [], abstract: 'See [12] for details.' },
    { title: 'C', openId: 'papers/C', tags: [], abstract: 'See [13].' },
  ], name => name)
  const [table] = read(save(note))
  const link = table.children[0].children[1].children[0]
  assert.equal(link.type, 'wikiLink')
  assert.equal(link.value, 'papers/Some_Name')
  assert.equal(link.alias, 'A | B')
  assert.equal(table.children[1].children[1].children[0].children[0].text, 'See [12] for details.')
})
