import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  frontmatterInterior,
  joinNoteFrontmatter,
  parseFrontmatterProperties,
  splitNoteFrontmatter,
} from '../src/client/frontmatter.ts'

const note = `---
aliases:
  - "A Survey on Rubric-Guided Reinforcement Learning for Language Models"
  - "SRGRLLM"
---
# A Survey on Rubric-Guided Reinforcement Learning for Language Models

> abstract
`

test('the yaml header stays out of the markdown body', () => {
  const split = splitNoteFrontmatter(note)
  assert.equal(split.body.startsWith('# A Survey'), true)
  assert.equal(split.body.includes('aliases:'), false)
  assert.equal(split.raw.includes('SRGRLLM'), true)
})

test('saving an edited body keeps the original header', () => {
  const split = splitNoteFrontmatter(note)
  const saved = joinNoteFrontmatter(split.raw, '# A Survey\n\nrevised\n')
  assert.equal(saved.startsWith(split.raw), true)
  assert.equal(saved.endsWith('revised\n'), true)
  assert.equal(splitNoteFrontmatter(saved).raw, split.raw)
})

test('a note without a header is left unchanged', () => {
  const plain = '# Title\n\nbody\n'
  const split = splitNoteFrontmatter(plain)
  assert.deepEqual(split, { raw: '', body: plain })
  assert.equal(joinNoteFrontmatter(split.raw, plain), plain)
})

test('indented --- or ... inside block scalar does not close frontmatter early (4ea1a6351)', () => {
  const doc = [
    '---',
    'title: "Catalysis Notes"',
    'abstract: |',
    '  First paragraph of abstract.',
    '  ---',
    '  ...',
    '  Second paragraph after indented markers.',
    'tags: [chemistry, mhchem]',
    '---',
    '# Body Heading',
    '',
  ].join('\n')

  const split = splitNoteFrontmatter(doc)
  assert.equal(split.body, '# Body Heading\n')
  assert.equal(split.raw.includes('Second paragraph after indented markers.'), true)
  const interior = frontmatterInterior(split.raw)
  assert.equal(interior.includes('  ---'), true)
  assert.equal(interior.includes('tags: [chemistry, mhchem]'), true)
})

test('column-0 ... closes frontmatter and properties parse cleanly', () => {
  const doc = [
    '---',
    'title: Transformer Paper',
    'read: true',
    'date: 2026-12-01',
    'tags: [nlp, attention]',
    '...',
    'Body paragraph.',
  ].join('\n')

  const split = splitNoteFrontmatter(doc)
  assert.equal(split.body, 'Body paragraph.')
  const parsed = parseFrontmatterProperties(frontmatterInterior(split.raw))
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.deepEqual(parsed.properties, [
      { key: 'title', kind: 'scalar', value: 'Transformer Paper', items: [] },
      { key: 'read', kind: 'checkbox', value: 'true', items: [] },
      { key: 'date', kind: 'date', value: '2026-12-01', items: [] },
      { key: 'tags', kind: 'list', value: '', items: ['nlp', 'attention'] },
    ])
  }
})
