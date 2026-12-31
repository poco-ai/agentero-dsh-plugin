import assert from 'node:assert/strict'
import { test } from 'node:test'
import { excerptMarkdown } from '../src/client/note-excerpt.ts'
import { loadHarness } from './bundle.mjs'

test('PDF selections round-trip as literal quotes with a single page link', async () => {
  const { read, save } = await loadHarness('markdown-harness.ts')
  for (const quote of [
    'How does the order (Fig. 2) affect retrieval [12]?',
    '[[notes/Other]] ==yellow== $n$ **bold** ![file](url)',
    '`x` and ``y``', '<tag> & the **mean** is $5.',
  ]) {
    const md = excerptMarkdown('  ' + quote.replace(' ', '\n') + '  ', 'papers/Group/Paper', 8, '第 8 页')
    const [block, source] = read(save(md))
    assert.equal(block.type, 'blockquote')
    assert.equal(block.children[0].children[0].text, quote)
    assert.equal(source.children[0].type, 'wikiLink')
    assert.equal(source.children[0].value, 'papers/Group/Paper')
    assert.equal(source.children[0].heading, 'page=8')
    assert.equal(source.children[0].alias, '第 8 页')
  }
})
