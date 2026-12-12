/**
 * Markdown pipeline shared by the Vault notes panel and the PDF paper-note
 * rail. Mirrors Motif `deserialize-md.ts` / `serialize.ts` / `markdown-kit.tsx`
 * without desktop-only grammars (callouts, wiki embeds, research tables).
 * This module has no React imports so tests can load it in Node.
 */
import { MarkdownPlugin, type MdRules } from '@platejs/markdown'
import {
  ElementApi,
  KEYS,
  TextApi,
  type AnyPluginConfig,
  type Descendant,
  type SlateEditor,
  type TElement,
  type TEquationElement,
  type TText,
  type Value,
} from 'platejs'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { repairNoteEquation } from './math'
import {
  hasTexDelimiterMark,
  readTexDelimiter,
  remarkNoteSource,
  stripTexDelimiterMarks,
  type TexDelimiter,
} from './markdown-source'

/** remark-math must come before the note-source pass, which reads its tokens. */
export const noteRemarkPlugins = [remarkMath, remarkGfm, remarkNoteSource] as unknown as never[]

type DelimitedEquation = TEquationElement & { texDelimiter?: TexDelimiter }

function delimiterOf(node: TEquationElement): TexDelimiter | undefined {
  const value = (node as DelimitedEquation).texDelimiter
  return value === 'bracket' || value === 'paren' ? value : undefined
}

/**
 * `\[…\]` / `\(…\)` are not Markdown nodes. Hand them to the serializer as
 * verbatim HTML so the original delimiter is written back (Motif #1171).
 * Dollar formulas and new equations keep `$` / `$$`.
 */
export const noteMarkdownRules = {
  equation: {
    serialize: (node: TEquationElement) => {
      const tex = node.texExpression ?? ''
      const delimiter = delimiterOf(node)
      if (tex.trim() !== '' && delimiter === 'bracket') return { type: 'html', value: `\\[\n${tex}\n\\]` }
      if (tex.trim() !== '' && delimiter === 'paren') return { type: 'html', value: `\\(${tex}\\)` }
      return { type: 'math', value: tex }
    },
  },
  inline_equation: {
    serialize: (node: TEquationElement) => {
      const tex = node.texExpression ?? ''
      const delimiter = delimiterOf(node)
      if (tex.trim() !== '' && delimiter === 'bracket') return { type: 'html', value: `\\[${tex}\\]` }
      if (tex.trim() !== '' && delimiter === 'paren') return { type: 'html', value: `\\(${tex}\\)` }
      return { type: 'inlineMath', value: tex }
    },
  },
} as unknown as MdRules

/** Same stringify choices as Motif `noteStringifyOptions`, so both apps write the same Markdown. */
export const noteStringifyOptions = {
  rule: '*',
  setext: false,
  fences: true,
} as const

/** Markdown plugin configured for notes. Add it after the node plugins. */
export const noteMarkdownPlugin: AnyPluginConfig = MarkdownPlugin.configure({
  options: {
    remarkPlugins: noteRemarkPlugins,
    remarkStringifyOptions: noteStringifyOptions,
    rules: noteMarkdownRules,
  },
})

const FENCE_LINE = /^(?:[ \t]*(?:>[ \t]?)*)*(?:[-*+][ \t]+|\d{1,9}[.)][ \t]+)?[ \t]*(`{3,}|~{3,})/
const ESCAPED_WIKI_LINK = /(!?)\\\[\\\[((?:\\.|[^\]\\\n])+)\]\]/g

function restoreWikiLinksInLine(line: string): string {
  if (!line.includes('\\[\\[')) return line
  // Leave inline code spans alone.
  return line.split(/(`+[^`]*`+)/).map((part, index) => index % 2 === 1
    ? part
    : part.replace(ESCAPED_WIKI_LINK, (_match, bang: string, body: string) => `${bang}[[${body}]]`)).join('')
}

/**
 * Plate has no wiki-link grammar here, so `[[target|alias]]` stays text and
 * the serializer escapes its brackets. Put Obsidian links back as written,
 * keeping `\|` inside table cells (Motif 8c4021da4). Code is never touched.
 */
export function restoreWikiLinks(markdown: string): string {
  if (!markdown.includes('\\[\\[')) return markdown
  let fence: { char: string, length: number } | undefined
  return markdown.split('\n').map((line) => {
    const marker = FENCE_LINE.exec(line)?.[1]
    if (fence !== undefined) {
      if (marker !== undefined && marker[0] === fence.char && marker.length >= fence.length) fence = undefined
      return line
    }
    if (marker !== undefined) {
      fence = { char: marker[0] ?? '`', length: marker.length }
      return line
    }
    if (/^(?: {4}|\t)/.test(line)) return line
    return restoreWikiLinksInLine(line)
  }).join('\n')
}

/** TeX KaTeX renders only in display mode (`\tag`, `align`, …). */
const INLINE_DISPLAY_ONLY =
  /(?<!\\)\\tag\*?(?![a-zA-Z])|(?<!\\)\\begin\{(?:align|alignat|eqnarray|equation|flalign|gather|multline)\*?\}/

const BLOCK_CONTAINERS = new Set(['blockquote'])

/** Move the parser's delimiter marks onto equation nodes and repair escaped TeX. */
function adoptTexDelimiters(nodes: Descendant[]): void {
  for (const node of nodes) {
    if (TextApi.isText(node)) {
      if (hasTexDelimiterMark(node.text)) node.text = stripTexDelimiterMarks(node.text)
      continue
    }
    if (!ElementApi.isElement(node)) continue
    const element = node as TElement
    if ((element.type === KEYS.equation || element.type === KEYS.inlineEquation) && typeof (element as DelimitedEquation).texExpression === 'string') {
      const equation = element as DelimitedEquation
      const { tex, delimiter } = readTexDelimiter(equation.texExpression)
      equation.texExpression = repairNoteEquation(tex, element.type === KEYS.equation || INLINE_DISPLAY_ONLY.test(tex))
      if (delimiter !== undefined) equation.texDelimiter = delimiter
    }
    adoptTexDelimiters(element.children as Descendant[])
  }
}

function displayOnlyInline(node: Descendant): node is DelimitedEquation {
  const element = node as DelimitedEquation & { type?: string }
  return element.type === KEYS.inlineEquation
    && typeof element.texExpression === 'string'
    && INLINE_DISPLAY_ONLY.test(element.texExpression)
}

function trimmedRun(run: Descendant[]): Descendant[] {
  const out = [...run]
  const first = out[0]
  if (first !== undefined && TextApi.isText(first)) out[0] = { ...first, text: first.text.replace(/^\s+/, '') }
  const last = out[out.length - 1]
  if (last !== undefined && TextApi.isText(last)) out[out.length - 1] = { ...last, text: last.text.replace(/\s+$/, '') }
  return out
}

function promoteParagraph(paragraph: TElement): TElement[] {
  const out: TElement[] = []
  let run: Descendant[] = []
  const flush = (): void => {
    const trimmed = trimmedRun(run)
    if (trimmed.some(child => !TextApi.isText(child) || (child as TText).text !== '')) {
      const { id: _id, ...rest } = paragraph as TElement & { id?: string }
      out.push({ ...rest, children: trimmed } as TElement)
    }
    run = []
  }
  for (const child of paragraph.children) {
    if (displayOnlyInline(child)) {
      flush()
      out.push({
        type: KEYS.equation,
        texExpression: child.texExpression,
        ...(child.texDelimiter === undefined ? {} : { texDelimiter: child.texDelimiter }),
        children: [{ text: '' }],
      } as TElement)
      continue
    }
    run.push(child)
  }
  flush()
  return out
}

/** Inline formulas with display-only TeX become block equations, where they render. */
export function promoteDisplayOnlyInlineEquations(value: Value): Value {
  return value.flatMap<TElement>((node) => {
    const element = node as TElement
    if (element.type === KEYS.p && Array.isArray(element.children) && element.children.some(displayOnlyInline)) {
      return promoteParagraph(element)
    }
    if (BLOCK_CONTAINERS.has(element.type) && Array.isArray(element.children)) {
      return [{ ...element, children: promoteDisplayOnlyInlineEquations(element.children as Value) } as TElement]
    }
    return [element]
  })
}

/** Parse a note body (frontmatter already split off). Never throws. */
export function deserializeNoteMarkdown(editor: SlateEditor, body: string): Value {
  if (body.trim() === '') return [{ type: KEYS.p, children: [{ text: '' }] }]
  try {
    const value = editor.getApi(MarkdownPlugin).markdown.deserialize(body, {
      // Notes are CommonMark + GFM + math. The MDX pre-pass would rewrite
      // braces and `<` as entities inside formulas.
      withoutMdx: true,
      onError(error) {
        throw error
      },
    })
    adoptTexDelimiters(value)
    return promoteDisplayOnlyInlineEquations(value)
  } catch {
    return [{ type: KEYS.p, children: [{ text: body }] }]
  }
}

/** Serialize the editor (or a given value) back to Markdown. */
export function serializeNoteMarkdown(editor: SlateEditor, value?: Value): string {
  return restoreWikiLinks(editor.getApi(MarkdownPlugin).markdown.serialize(value === undefined ? undefined : { value }))
}
