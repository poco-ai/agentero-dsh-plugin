import { normalizeHighlightColor, type HighlightColor } from './palette'
import type { PaintMark, PaintRect } from './pdf-panel'

export interface MarkAssetContext {
  scope?: string
  workspace?: string
  sessionId?: string
}

export type AnnotationKindFilter = 'all' | 'highlight' | 'region' | 'ask'

function recordOf(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function markRect(value: unknown): PaintRect | undefined {
  const record = recordOf(value)
  if (record === undefined) return undefined
  const { x, y, w, h } = record
  if (typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number') return undefined
  if (w <= 0 || h <= 0) return undefined
  return { x, y, w, h }
}

/**
 * Build a `/agentero/api/marks/asset` image URL carrying vault `scope` and active
 * `workspace` (or `sessionId` fallback) so multi-workspace `<img>` loads resolve
 * to the session's workspace vault instead of triggering `409 vault changed`.
 */
export function buildMarkAssetUrl(assetPath: string, context: MarkAssetContext = {}): string {
  const params = new URLSearchParams({ path: assetPath })
  const scope = context.scope?.trim() ?? ''
  const workspace = context.workspace?.trim() ?? ''
  const sessionId = context.sessionId?.trim() ?? ''
  if (scope !== '') params.set('scope', scope)
  if (workspace !== '') params.set('workspace', workspace)
  else if (sessionId !== '') params.set('sessionId', sessionId)
  return `/agentero/api/marks/asset?${params.toString()}`
}

/** One mark as the host reads it off disk (`/agentero/api/marks`). */
export function markFromWire(
  value: unknown,
  context: string | MarkAssetContext = {},
): PaintMark | undefined {
  const record = recordOf(value)
  if (record === undefined) return undefined
  const id = typeof record.id === 'string' ? record.id : ''
  const kind = typeof record.kind === 'string' ? record.kind : ''
  const page = typeof record.page === 'number' ? record.page : 0
  if (id === '' || kind === '' || page < 1) return undefined
  const rawRects = Array.isArray(record.rects) ? record.rects : []
  const rects = rawRects
    .map(markRect)
    .filter((rect): rect is PaintRect => rect !== undefined)
  const note = typeof record.note === 'string'
    ? record.note
    : typeof record.comment === 'string'
      ? record.comment
      : typeof record.question === 'string'
        ? record.question
        : ''
  const quote = typeof record.quote === 'string' && record.quote.trim() !== '' ? record.quote.trim() : undefined
  const space = record.space === 'pt' ? 'pt' : 'norm'
  const assetContext: MarkAssetContext = typeof context === 'string' ? { scope: context } : context
  const asset = typeof record.asset === 'string' && record.asset !== ''
    ? buildMarkAssetUrl(record.asset, assetContext)
    : undefined
  const color = typeof record.color === 'string' && record.color.trim() !== ''
    ? normalizeHighlightColor(record.color)
    : undefined
  return {
    id,
    kind,
    page,
    rects,
    space,
    note,
    ...(quote === undefined ? {} : { quote }),
    ...(asset === undefined ? {} : { asset }),
    ...(color === undefined ? {} : { color }),
  }
}

export function isRegionMark(mark: Pick<PaintMark, 'kind' | 'asset'>): boolean {
  return mark.kind === 'region' || mark.kind === 'visual' || (mark.asset !== undefined && mark.kind !== 'ask')
}

/**
 * Effective color used by the AnnotationsPanel color filter:
 * only marks carrying an explicit `color` (or highlights defaulting to yellow)
 * match a color filter; uncolored `ask` / `visual` / `region` / `translate` marks do not.
 */
export function markEffectiveColor(mark: Pick<PaintMark, 'kind' | 'color'>): HighlightColor | undefined {
  if (mark.color !== undefined) return mark.color
  return mark.kind === 'highlight' ? 'yellow' : undefined
}

/** Swatch color rendered on right-edge CommentCards. */
export function swatchForCommentMark(mark: Pick<PaintMark, 'kind' | 'color'>): HighlightColor {
  if (mark.kind === 'highlight') return mark.color ?? 'yellow'
  if (mark.color !== undefined) return mark.color
  if (mark.kind === 'ask') return 'green'
  if (mark.kind === 'translate') return 'blue'
  if (mark.kind === 'visual' || mark.kind === 'region') return 'purple'
  return 'yellow'
}

export function filterAnnotations(
  marks: readonly PaintMark[],
  kindFilter: AnnotationKindFilter,
  colorFilter: HighlightColor | null,
): PaintMark[] {
  return marks
    .filter((mark) => {
      if (kindFilter === 'highlight' && mark.kind !== 'highlight') return false
      if (kindFilter === 'region' && !isRegionMark(mark)) return false
      if (kindFilter === 'ask' && mark.kind !== 'ask') return false
      if (colorFilter !== null) {
        if (markEffectiveColor(mark) !== colorFilter) return false
      }
      return true
    })
    .sort((a, b) => a.page - b.page || (a.rects[0]?.y ?? 0) - (b.rects[0]?.y ?? 0))
}
