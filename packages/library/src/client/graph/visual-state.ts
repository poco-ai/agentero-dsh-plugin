// Ported from motif (Copyright (c) 2026 poco-ai, MIT).

import type { ActiveGraph, GraphEdge } from './types'

export interface NodeVisualState {
  displayAlpha: number
  hoverAmount: number
  haloAmount: number
  labelAlpha: number
}

export interface EdgeVisualState {
  edgeAlpha: number
  edgeHighlight: number
}

export interface GraphVisualState {
  nodes: Map<string, NodeVisualState>
  edges: Map<string, EdgeVisualState>
}

export interface StepGraphVisualInput {
  hoveredNodeId: string | null
  hoveredEdge: GraphEdge | null
  selectedNodeId: string | null
  focusNodeId: string | null
  zoom: number
  dt: number
  immediate: boolean
}

export interface StepGraphVisualResult {
  maxDelta: number
  active: boolean
}

export const VISUAL_SETTLE_EPSILON = 0.002
export const NODE_DIM_ALPHA = 0.16
export const EDGE_DIM_ALPHA = 0.11
export const EDGE_HIGHLIGHT_ALPHA = 0.92
export const EDGE_CITATION_ALPHA = 0.42
export const EDGE_DEFAULT_ALPHA = 0.36

const RATE_ENTER = 18
const RATE_LEAVE = 12.5

export function createGraphVisualState(): GraphVisualState {
  return {
    nodes: new Map(),
    edges: new Map(),
  }
}

export function edgeVisualKey(
  edge: Pick<GraphEdge, 'source' | 'target' | 'kind'>,
): string {
  return `${edge.source}\0${edge.target}\0${edge.kind}`
}

export function dampValue(
  current: number,
  target: number,
  rate: number,
  dt: number,
  immediate: boolean,
): number {
  if (immediate || !Number.isFinite(dt) || dt <= 0) {
    return immediate ? target : current
  }
  const diff = target - current
  if (Math.abs(diff) <= VISUAL_SETTLE_EPSILON) {
    return target
  }
  const factor = 1 - Math.exp(-dt * rate)
  const next = current + diff * factor
  return Math.abs(target - next) <= VISUAL_SETTLE_EPSILON ? target : next
}

function dampAsymmetric(
  current: number,
  target: number,
  dt: number,
  immediate: boolean,
): number {
  const rate = target >= current ? RATE_ENTER : RATE_LEAVE
  return dampValue(current, target, rate, dt, immediate)
}

export function stepGraphVisualState(
  state: GraphVisualState,
  graph: ActiveGraph,
  input: StepGraphVisualInput,
): StepGraphVisualResult {
  const {
    hoveredNodeId,
    hoveredEdge,
    selectedNodeId,
    focusNodeId,
    zoom,
    dt,
    immediate,
  } = input
  const { nodes, edges, searchMatches } = graph

  const hoveredEdgeKey = hoveredEdge ? edgeVisualKey(hoveredEdge) : null
  const activeNodeHighlightId =
    hoveredNodeId ?? (hoveredEdge ? null : selectedNodeId)
  const hasActiveHighlight =
    activeNodeHighlightId !== null || hoveredEdge !== null

  const neighborIds = new Set<string>()
  const highlightedEdgeKeys = new Set<string>()

  if (activeNodeHighlightId !== null) {
    neighborIds.add(activeNodeHighlightId)
    for (const edge of edges) {
      if (
        edge.source === activeNodeHighlightId ||
        edge.target === activeNodeHighlightId
      ) {
        neighborIds.add(edge.source)
        neighborIds.add(edge.target)
        highlightedEdgeKeys.add(edgeVisualKey(edge))
      }
    }
  } else if (hoveredEdge !== null && hoveredEdgeKey !== null) {
    neighborIds.add(hoveredEdge.source)
    neighborIds.add(hoveredEdge.target)
    highlightedEdgeKeys.add(hoveredEdgeKey)
  }

  let maxDelta = 0

  const activeNodeIds = new Set<string>()
  for (const node of nodes) {
    activeNodeIds.add(node.id)
    const isFocus = node.id === focusNodeId
    const isSelected = node.id === selectedNodeId
    const isHovered = node.id === hoveredNodeId
    const isEdgeEndpoint =
      hoveredNodeId === null &&
      hoveredEdge !== null &&
      (hoveredEdge.source === node.id || hoveredEdge.target === node.id)
    const isSearchHit = searchMatches.has(node.id)
    const isDimmed =
      (hasActiveHighlight && !neighborIds.has(node.id)) ||
      (searchMatches.size > 0 && !isSearchHit)

    const targetAlpha = isDimmed ? NODE_DIM_ALPHA : 1
    const targetHover = isHovered ? 1 : isEdgeEndpoint ? 0.55 : 0
    const targetHalo =
      isFocus || isSelected || isSearchHit || isHovered
        ? 1
        : isEdgeEndpoint
          ? 0.65
          : 0
    const showLabel =
      zoom >= 0.65 ||
      isHovered ||
      isEdgeEndpoint ||
      isSelected ||
      isFocus ||
      isSearchHit ||
      neighborIds.has(node.id)
    const targetLabelAlpha = showLabel ? 1 : 0

    let nv = state.nodes.get(node.id)
    if (!nv) {
      nv = immediate
        ? {
            displayAlpha: targetAlpha,
            hoverAmount: targetHover,
            haloAmount: targetHalo,
            labelAlpha: targetLabelAlpha,
          }
        : {
            displayAlpha: 0,
            hoverAmount: 0,
            haloAmount: 0,
            labelAlpha: 0,
          }
      state.nodes.set(node.id, nv)
    }

    nv.displayAlpha = dampAsymmetric(
      nv.displayAlpha,
      targetAlpha,
      dt,
      immediate,
    )
    nv.hoverAmount = dampAsymmetric(nv.hoverAmount, targetHover, dt, immediate)
    nv.haloAmount = dampAsymmetric(nv.haloAmount, targetHalo, dt, immediate)
    nv.labelAlpha = dampAsymmetric(
      nv.labelAlpha,
      targetLabelAlpha,
      dt,
      immediate,
    )

    maxDelta = Math.max(
      maxDelta,
      Math.abs(targetAlpha - nv.displayAlpha),
      Math.abs(targetHover - nv.hoverAmount),
      Math.abs(targetHalo - nv.haloAmount),
      Math.abs(targetLabelAlpha - nv.labelAlpha),
    )
  }

  for (const id of state.nodes.keys()) {
    if (!activeNodeIds.has(id)) {
      state.nodes.delete(id)
    }
  }

  const densityFactor =
    edges.length <= 30 ? 1 : Math.max(0.28, 30 / edges.length)
  const activeEdgeKeys = new Set<string>()
  for (const edge of edges) {
    const key = edgeVisualKey(edge)
    activeEdgeKeys.add(key)

    const isHighlighted =
      highlightedEdgeKeys.has(key) || key === hoveredEdgeKey
    const isDimmed =
      (hasActiveHighlight && !isHighlighted) ||
      (searchMatches.size > 0 &&
        !searchMatches.has(edge.source) &&
        !searchMatches.has(edge.target))

    const baseRestAlpha =
      edge.kind === 'citation' ? EDGE_CITATION_ALPHA : EDGE_DEFAULT_ALPHA
    const restAlpha = baseRestAlpha * densityFactor
    const targetEdgeAlpha = isDimmed
      ? Math.min(EDGE_DIM_ALPHA, restAlpha)
      : isHighlighted
        ? EDGE_HIGHLIGHT_ALPHA
        : restAlpha
    const targetEdgeHighlight = isHighlighted ? 1 : 0

    let ev = state.edges.get(key)
    if (!ev) {
      ev = immediate
        ? {
            edgeAlpha: targetEdgeAlpha,
            edgeHighlight: targetEdgeHighlight,
          }
        : {
            edgeAlpha: 0,
            edgeHighlight: 0,
          }
      state.edges.set(key, ev)
    }

    ev.edgeAlpha = dampAsymmetric(ev.edgeAlpha, targetEdgeAlpha, dt, immediate)
    ev.edgeHighlight = dampAsymmetric(
      ev.edgeHighlight,
      targetEdgeHighlight,
      dt,
      immediate,
    )

    maxDelta = Math.max(
      maxDelta,
      Math.abs(targetEdgeAlpha - ev.edgeAlpha),
      Math.abs(targetEdgeHighlight - ev.edgeHighlight),
    )
  }

  for (const key of state.edges.keys()) {
    if (!activeEdgeKeys.has(key)) {
      state.edges.delete(key)
    }
  }

  return {
    maxDelta,
    active: maxDelta > VISUAL_SETTLE_EPSILON,
  }
}
