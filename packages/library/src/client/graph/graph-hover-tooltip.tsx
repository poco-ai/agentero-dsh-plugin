// Ported from motif (Copyright (c) 2026 poco-ai, MIT).

import { type ReactNode, useEffect, useState } from 'react'
import type { LibraryT } from '../papers'
import { cn } from '../utils'
import type { GraphHoverState } from './graph-canvas'
import { type GraphNode, nodeShortLabel } from './index'

export function GraphHoverTooltip({
  t,
  hover,
  nodeMap,
  viewportWidth,
}: {
  t: LibraryT
  hover: GraphHoverState
  nodeMap: ReadonlyMap<string, GraphNode>
  viewportWidth: number
}): ReactNode {
  const [snapshot, setSnapshot] = useState<NonNullable<GraphHoverState> | null>(
    hover,
  )
  const [shown, setShown] = useState(false)

  useEffect(() => {
    if (hover) {
      setSnapshot(hover)
      const rafId = requestAnimationFrame(() => setShown(true))
      return () => cancelAnimationFrame(rafId)
    }
    setShown(false)
    const timer = window.setTimeout(() => {
      setSnapshot(null)
    }, 170)
    return () => window.clearTimeout(timer)
  }, [hover])

  if (!snapshot) return null

  const left = Math.max(122, Math.min(viewportWidth - 122, snapshot.x))
  const top = Math.max(76, snapshot.y - 10)

  return (
    <div
      style={{ left, top, transform: 'translate(-50%, -100%)' }}
      className='pointer-events-none absolute z-20'
    >
      <div
        className={cn(
          'max-w-[236px] origin-bottom rounded-lg border border-border/80 bg-popover/95 px-2.5 py-1.5 text-xs text-popover-foreground shadow-lg backdrop-blur-md transition-[opacity,transform] duration-150 ease-out will-change-[transform,opacity]',
          shown
            ? 'translate-y-0 scale-100 opacity-100'
            : 'translate-y-1 scale-[0.96] opacity-0',
        )}
      >
        {snapshot.kind === 'node' ? (
          <NodeTooltipBody node={snapshot.node} t={t} />
        ) : (
          <EdgeTooltipBody edge={snapshot.edge} nodeMap={nodeMap} t={t} />
        )}
      </div>
    </div>
  )
}

function NodeTooltipBody({ node, t }: { node: GraphNode, t: LibraryT }): ReactNode {
  let badge: string
  if (node.kind === 'paper') {
    const meta = node.venue ?? (node.year !== null ? String(node.year) : null)
    badge = meta
      ? `${t('graphKindPaper')} · ${meta}`
      : t('graphKindPaper')
  } else if (node.kind === 'ghost') {
    badge =
      node.coCitedBy.length > 0
        ? `${t('graphKindGhost')} · ${t('graphCoCitedByCount', { count: node.coCitedBy.length })}`
        : node.year !== null
          ? `${t('graphKindGhost')} · ${node.year}`
          : t('graphKindGhost')
  } else if (node.kind === 'paper_note') {
    badge = t('graphKindPaperNote')
  } else {
    badge = t('graphKindNote')
  }

  const hint =
    node.kind === 'ghost' && node.coCitedBy.length > 0
      ? t('graphTooltipGhostHint')
      : t('graphTooltipHint')

  return (
    <>
      <div className='mb-0.5 truncate text-[10px] font-medium text-muted-foreground'>
        {badge}
      </div>
      <div className='line-clamp-2 font-semibold leading-snug text-foreground'>
        {node.title}
      </div>
      <div className='mt-1 text-[10px] text-muted-foreground/80'>{hint}</div>
    </>
  )
}

function EdgeTooltipBody({
  edge,
  nodeMap,
  t,
}: {
  edge: Extract<NonNullable<GraphHoverState>, { kind: 'edge' }>['edge']
  nodeMap: ReadonlyMap<string, GraphNode>
  t: LibraryT
}): ReactNode {
  const src = nodeMap.get(edge.source)
  const dst = nodeMap.get(edge.target)
  const srcLabel = src ? nodeShortLabel(src) : edge.source
  const dstLabel = dst ? nodeShortLabel(dst) : edge.target

  let relationLabel: string
  let subtitle = edge.label ?? null
  if (edge.kind === 'similarity') {
    relationLabel = `${srcLabel} ↔ ${dstLabel}`
    subtitle = `${(edge.weight * 100).toFixed(1)}%`
  } else if (edge.kind === 'citation') {
    relationLabel = t('graphEdgeCites', {
      source: srcLabel,
      target: dstLabel,
    })
  } else if (edge.kind === 'bridge') {
    relationLabel = t('graphEdgeBridgeTooltip', {
      source: srcLabel,
      target: dstLabel,
    })
  } else if (edge.kind === 'paper_note_link') {
    relationLabel = t('graphEdgePaperNote')
  } else {
    relationLabel = t('graphEdgeWikilink')
  }

  return (
    <>
      <div className='text-[10px] font-semibold text-foreground'>
        {relationLabel}
      </div>
      {subtitle ? (
        <div className='mt-0.5 line-clamp-2 text-[11px] text-muted-foreground'>
          {subtitle}
        </div>
      ) : null}
    </>
  )
}
