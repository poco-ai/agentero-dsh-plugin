/** Node-side harness: bundles the pure Markdown modules with the base Plate plugins. */
import { BaseEquationPlugin, BaseInlineEquationPlugin } from '@platejs/math'
import { BaseListPlugin } from '@platejs/list'
import { BaseTablePlugin } from '@platejs/table'
import { createSlateEditor, type Value } from 'platejs'
import { deserializeNoteMarkdown, noteMarkdownPlugin, serializeNoteMarkdown } from '../src/client/markdown-kit'
import { joinNoteFrontmatter, splitNoteFrontmatter } from '../src/client/frontmatter'
import { mathHtml } from '../src/client/math'
import { plateDocumentText, textStats } from '../src/client/stats'

function editor() {
  return createSlateEditor({
    plugins: [BaseEquationPlugin, BaseInlineEquationPlugin, BaseListPlugin, BaseTablePlugin, noteMarkdownPlugin],
  })
}

export function read(markdown: string): Value {
  return deserializeNoteMarkdown(editor(), markdown)
}

export function save(markdown: string): string {
  const instance = editor()
  return serializeNoteMarkdown(instance, deserializeNoteMarkdown(instance, markdown))
}

/** A full note with frontmatter, the way PlateNote saves it. */
export function saveNote(markdown: string): string {
  const split = splitNoteFrontmatter(markdown)
  return joinNoteFrontmatter(split.raw, save(split.body))
}

export function equations(markdown: string): [string, string][] {
  const out: [string, string][] = []
  const walk = (nodes: readonly unknown[]): void => {
    for (const node of nodes) {
      if (node === null || typeof node !== 'object') continue
      const record = node as { type?: string, texExpression?: string, children?: unknown[] }
      if (typeof record.texExpression === 'string' && typeof record.type === 'string') out.push([record.type, record.texExpression])
      if (Array.isArray(record.children)) walk(record.children)
    }
  }
  walk(read(markdown))
  return out
}

export { mathHtml, plateDocumentText, textStats }
