// Ported from motif (Copyright (c) 2026 poco-ai, MIT).

export interface VaultGraphNoteNode {
  kind: 'note'
  id: string
  path: string
  title: string
  tags: string[]
  excerpt: string | null
}

export interface VaultGraphPaperNode {
  kind: 'paper'
  id: string
  path: string
  title: string
  authors: string[]
  year: number | null
  venue: string | null
  citationCount: number | null
  paperNotesCount: number
  mainNotePath: string | null
  pdfPath: string | null
  tags: string[]
  doi: string | null
  arxivId: string | null
  excerpt: string | null
}

export interface VaultGraphPaperNoteNode {
  kind: 'paper_note'
  id: string
  path: string
  parentPaperId: string
  title: string
  isMainNote: boolean
  tags: string[]
  excerpt: string | null
}

export interface VaultGraphGhostNode {
  kind: 'ghost'
  id: string
  title: string
  authors: string[]
  year: number | null
  venue: string | null
  doi: string | null
  arxivId: string | null
  url: string | null
  identifier: string
  coCitedBy: string[]
}

export type VaultGraphNode =
  | VaultGraphNoteNode
  | VaultGraphPaperNode
  | VaultGraphPaperNoteNode
  | VaultGraphGhostNode

export type VaultGraphEdgeKind = 'wikilink' | 'citation' | 'bridge' | 'paper_note_link'

export interface VaultGraphEdge {
  source: string
  target: string
  kind: VaultGraphEdgeKind
  label: string | null
  viaPaperNote: string | null
  weight: number
}

export interface VaultGraphSnapshot {
  nodes: VaultGraphNode[]
  edges: VaultGraphEdge[]
  totalGhostCandidates: number
}

export type GraphNoteNode = Extract<VaultGraphNode, { kind: 'note' }>
export type GraphPaperNode = Extract<VaultGraphNode, { kind: 'paper' }>
export type GraphPaperNoteNode = Extract<VaultGraphNode, { kind: 'paper_note' }>
export type GraphGhostNode = Extract<VaultGraphNode, { kind: 'ghost' }>
export type GraphNode = VaultGraphNode
export type GraphEdge =
  | VaultGraphEdge
  | {
    kind: 'similarity'
    source: string
    target: string
    weight: number
    label?: null
    viaPaperNote?: null
    score?: number
  }
export type GraphEdgeKind = VaultGraphEdgeKind

export type GraphScope = 'local' | 'global'
export type GraphLayoutMode = 'force' | 'lineage'
export type GraphSizeBy = 'degree' | 'citations'
export type GraphDepth = 1 | 2

export const GRAPH_NODE_STYLES = ['year-bubble', 'compact-pill'] as const

export type GraphNodeStyle = (typeof GRAPH_NODE_STYLES)[number]

export interface GraphFilters {
  showNotes: boolean
  showPapers: boolean
  showGhosts: boolean
  expandPaperNotes: boolean
  showWikilinks: boolean
  showCitations: boolean
  showBridges: boolean
}

export const DEFAULT_GRAPH_FILTERS: GraphFilters = {
  showNotes: false,
  showPapers: true,
  showGhosts: false,
  expandPaperNotes: false,
  showWikilinks: true,
  showCitations: true,
  showBridges: true,
}

export interface ActiveGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  nodeMap: Map<string, GraphNode>
  degreeMap: Map<string, number>
  searchMatches: Set<string>
  resolvedFocusId: string | null
}

export interface NodeRelationships {
  citesOut: number
  citedIn: number
  wikis: number
  bridges: number
}

export interface Point2D {
  x: number
  y: number
}

export interface SimNodeState {
  id: string
  x: number
  y: number
  vx: number
  vy: number
}

export interface YearBand {
  year: number | null
  month?: number | null
  monthEnd?: number | null
  isYearStart?: boolean
  label: string
  y: number
}

export interface LineageLayoutResult {
  targets: Map<string, Point2D>
  yearBands: YearBand[]
  noteTrackX: number
  spineX: number
  hasNotes: boolean
  hasPapers: boolean
}

export interface CameraTarget {
  x: number
  y: number
  zoom: number
}
