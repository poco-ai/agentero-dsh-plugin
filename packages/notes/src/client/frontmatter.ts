/**
 * YAML frontmatter that lives outside the Plate AST. The editor keeps the
 * block as a byte-exact string and puts it back on save, so properties and
 * aliases written by the desktop app survive a round trip unchanged.
 * Mirrors Motif `src/lib/markdown/frontmatter.ts`.
 */

/** A note's YAML header, kept out of the editor and written back unchanged. */
export interface NoteFrontmatter {
  /** Original fenced block (BOM, fences and the newline after the closing fence included). Empty when absent. */
  raw: string
  body: string
}

const OPEN_FENCE = /^---[ \t]*$/
/** YAML document markers start at column 0; an indented `---` / `...` is block-scalar content. */
const CLOSE_FENCE = /^(?:---|\.\.\.)[ \t]*$/

/** Split a leading `---` YAML header so the editor never treats it as Markdown. */
export function splitNoteFrontmatter(markdown: string): NoteFrontmatter {
  const start = markdown.startsWith('\uFEFF') ? 1 : 0
  let lineStart = start
  let lineIndex = 0
  while (lineStart <= markdown.length) {
    const newline = markdown.indexOf('\n', lineStart)
    const lineEnd = newline === -1 ? markdown.length : newline
    const line = markdown.slice(lineStart, lineEnd).replace(/\r$/, '')
    const next = newline === -1 ? markdown.length : newline + 1
    if (lineIndex === 0) {
      if (!OPEN_FENCE.test(line)) return { raw: '', body: markdown }
    } else if (CLOSE_FENCE.test(line)) {
      return { raw: markdown.slice(0, next), body: markdown.slice(next) }
    }
    if (newline === -1) break
    lineStart = next
    lineIndex += 1
  }
  return { raw: '', body: markdown }
}

/** Put the original header back in front of an edited body. */
export function joinNoteFrontmatter(raw: string, body: string): string {
  if (raw === '') return body
  const fence = raw.endsWith('\n') ? raw : `${raw}\n`
  return `${fence}${body.replace(/^\n+/, '')}`
}

/** YAML between the fences; empty when there is no frontmatter block. */
export function frontmatterInterior(raw: string): string {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (!OPEN_FENCE.test(lines[0] ?? '')) return ''
  lines.shift()
  const close = lines.findIndex(line => CLOSE_FENCE.test(line))
  if (close >= 0) lines.splice(close)
  return lines.join('\n').replace(/\n+$/, '')
}

export type FrontmatterPropertyKind = 'scalar' | 'list' | 'checkbox' | 'date'

export interface FrontmatterProperty {
  key: string
  kind: FrontmatterPropertyKind
  /** Scalar / date text, or checkbox `"true"` / `"false"`. */
  value: string
  /** List items when kind is `list`. */
  items: string[]
}

export type FrontmatterParseResult =
  | { ok: true, properties: FrontmatterProperty[] }
  | { ok: false }

const LIST_KEYS = new Set(['aliases', 'tags', 'cssclasses'])
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function stripInlineComment(raw: string): string {
  let single = false
  let double = false
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]
    if (char === '\'' && !double) single = !single
    else if (char === '"' && !single && raw[index - 1] !== '\\') double = !double
    else if (char === '#' && !single && !double && (index === 0 || /\s/.test(raw[index - 1] ?? ''))) {
      return raw.slice(0, index).trimEnd()
    }
  }
  return raw
}

function unquote(raw: string): string {
  const value = stripInlineComment(raw).trim()
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\(n|t|r|\\|")/g, (_match, char: string) => {
      if (char === 'n') return '\n'
      if (char === 't') return '\t'
      if (char === 'r') return '\r'
      return char
    })
  }
  if (value.length >= 2 && value.startsWith('\'') && value.endsWith('\'')) return value.slice(1, -1).replace(/''/g, '\'')
  return value
}

function inlineList(raw: string): string[] | undefined {
  const body = stripInlineComment(raw).trim()
  if (!body.startsWith('[') || !body.endsWith(']')) return undefined
  const inner = body.slice(1, -1).trim()
  if (inner === '') return []
  const items: string[] = []
  let current = ''
  let single = false
  let double = false
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index] ?? ''
    if (char === '\'' && !double) single = !single
    else if (char === '"' && !single && inner[index - 1] !== '\\') double = !double
    if (char === ',' && !single && !double) {
      const item = unquote(current)
      if (item !== '') items.push(item)
      current = ''
      continue
    }
    current += char
  }
  if (single || double) return undefined
  const last = unquote(current)
  if (last !== '') items.push(last)
  return items
}

/**
 * Parse simple top-level properties (text, list, checkbox, date). Returns
 * `{ ok: false }` when the YAML needs raw source editing (nested maps,
 * multi-line scalars, flow maps).
 */
export function parseFrontmatterProperties(interior: string): FrontmatterParseResult {
  const lines = interior.replace(/\r\n/g, '\n').split('\n')
  const properties: FrontmatterProperty[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      index += 1
      continue
    }
    if (/^\s/.test(line)) return { ok: false }
    const match = /^([^:#\s][^:]*?)\s*:\s*(.*)$/.exec(line)
    if (match === null) return { ok: false }
    const key = (match[1] ?? '').trim()
    const rest = (match[2] ?? '').trim()
    if (key === '') return { ok: false }
    if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-' || rest.startsWith('{')) return { ok: false }
    if (rest === '') {
      const items: string[] = []
      let cursor = index + 1
      while (cursor < lines.length) {
        const next = lines[cursor] ?? ''
        if (next.trim() === '' || next.trim().startsWith('#')) {
          cursor += 1
          continue
        }
        if (!/^\s/.test(next)) break
        const item = /^-\s*(.*)$/.exec(next.trim())
        if (item === null) return { ok: false }
        const value = unquote(item[1] ?? '')
        if (value !== '') items.push(value)
        cursor += 1
      }
      properties.push(items.length > 0 || LIST_KEYS.has(key)
        ? { key, kind: 'list', value: '', items }
        : { key, kind: 'scalar', value: '', items: [] })
      index = cursor
      continue
    }
    if (rest.startsWith('[')) {
      const items = inlineList(rest)
      if (items === undefined) return { ok: false }
      properties.push({ key, kind: 'list', value: '', items })
      index += 1
      continue
    }
    const value = unquote(rest)
    if (/^(true|false)$/i.test(value)) properties.push({ key, kind: 'checkbox', value: value.toLowerCase(), items: [] })
    else if (ISO_DATE.test(value)) properties.push({ key, kind: 'date', value, items: [] })
    else properties.push({ key, kind: 'scalar', value, items: [] })
    index += 1
  }
  return { ok: true, properties }
}
