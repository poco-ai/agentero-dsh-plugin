// Ported from motif (Copyright (c) 2026 poco-ai, MIT).

import { FileText, X } from 'lucide-react'
import { type ReactNode, useMemo } from 'react'
import { Button } from '../button'
import type { LibraryT, PaperRow } from '../papers'
import { cn, controlReset } from '../utils'
import {
  GraphPaperCoverCard,
  type RelatedPaperItem,
} from './graph-paper-cover-card'
import {
  formatAuthors,
  type GraphEdge,
  type GraphGhostNode,
  type GraphNode,
  type GraphNoteNode,
  type GraphPaperNode,
  type GraphPaperNoteNode,
  type NodeRelationships,
  nodeShortLabel,
} from './index'

export interface GraphInspectorCardProps {
  t: LibraryT
  node: GraphNode
  paperRecord?: PaperRow
  relationships: NodeRelationships
  edges?: readonly GraphEdge[]
  allNodeMap: ReadonlyMap<string, GraphNode>
  isImportingGhost: boolean
  loadThumbnail?: (ref: string, signal?: AbortSignal) => Promise<Blob | null>
  translateText?: (text: string, signal?: AbortSignal) => Promise<string>
  onNotifyError?: (message: string) => void
  onClose: () => void
  onSelectNode?: (nodeId: string) => void
  onOpenPaperPdf?: (node: GraphPaperNode) => void
  onOpenPaperNote?: (node: GraphPaperNode | GraphPaperNoteNode) => void
  onOpenNote?: (node: GraphNoteNode) => void
  onImportGhostPaper?: (node: GraphGhostNode) => void
  hasMinimap?: boolean
}

type ConnectedPeer = {
  node: GraphNode
  relation: string
  priority: number
  score: number
}

function peerDotClass(kind: GraphNode['kind']): string {
  if (kind === 'paper') {
    return 'size-3 shrink-0 rounded-full bg-[#2563eb] dark:bg-[#60a5fa]'
  }
  if (kind === 'ghost') {
    return 'size-3 shrink-0 rounded-full border border-dashed border-muted-foreground/75 bg-muted-foreground/15'
  }
  if (kind === 'paper_note') {
    return 'size-3 shrink-0 rounded-full border border-[#2563eb] bg-[#2563eb]/20 dark:border-[#60a5fa] dark:bg-[#60a5fa]/25'
  }
  return 'size-3 shrink-0 rounded-full bg-[#6d5ce7] dark:bg-[#a78bfa]'
}

export function GraphInspectorCard({
  t,
  node,
  paperRecord,
  relationships,
  edges,
  allNodeMap,
  isImportingGhost,
  loadThumbnail,
  translateText,
  onNotifyError,
  onClose,
  onSelectNode,
  onOpenPaperPdf,
  onOpenPaperNote,
  onOpenNote,
  onImportGhostPaper,
  hasMinimap = true,
}: GraphInspectorCardProps): ReactNode {
  const connectedPeers = useMemo<ConnectedPeer[]>(() => {
    if (!edges?.length) return []
    const seen = new Set<string>()
    const list: ConnectedPeer[] = []
    for (const edge of edges) {
      if (edge.source !== node.id && edge.target !== node.id) continue
      const outgoing = edge.source === node.id
      const peerId = outgoing ? edge.target : edge.source
      if (peerId === node.id || seen.has(peerId)) continue
      const peer = allNodeMap.get(peerId)
      if (!peer) continue
      seen.add(peerId)

      let relation: string
      let priority: number
      if (edge.kind === 'citation') {
        const arrow = outgoing ? '→' : '←'
        const year =
          peer.kind === 'paper' || peer.kind === 'ghost' ? peer.year : null
        relation = year !== null ? `${arrow} ${year}` : arrow
        priority = peer.kind === 'ghost' ? 2 : 0
      } else if (edge.kind === 'bridge') {
        relation =
          peer.kind === 'paper' ? t('graphKindPaper') : t('graphKindNote')
        priority = peer.kind === 'paper' ? 1 : 3
      } else if (edge.kind === 'paper_note_link') {
        relation = t('graphKindPaperNote')
        priority = 3
      } else {
        relation = t('graphKindNote')
        priority = 4
      }
      const score =
        peer.kind === 'paper'
          ? (peer.citationCount ?? 0)
          : peer.kind === 'ghost'
            ? peer.coCitedBy.length
            : 0
      list.push({ node: peer, relation, priority, score })
    }
    list.sort((a, b) => a.priority - b.priority || b.score - a.score)
    return list.slice(0, node.kind === 'paper' ? 3 : 6)
  }, [edges, node.id, node.kind, allNodeMap, t])

  return (
    <div
      role='dialog'
      aria-label={node.title}
      className={cn(
        'absolute top-11 right-2.5 z-30 w-[min(320px,calc(100%-1.25rem))] overflow-y-auto rounded-xl border border-border/80 bg-popover/95 text-xs text-popover-foreground shadow-xl backdrop-blur-md transition-opacity duration-150',
        node.kind === 'note' || node.kind === 'paper_note' ? 'p-3.5' : 'p-0',
        hasMinimap ? 'max-h-[calc(100%-154px)]' : 'max-h-[calc(100%-96px)]',
      )}
    >
      {node.kind === 'paper' ? (
        <PaperInspectorContent
          t={t}
          node={node}
          paperRecord={paperRecord}
          connectedPeers={connectedPeers}
          loadThumbnail={loadThumbnail}
          translateText={translateText}
          onNotifyError={onNotifyError}
          onClose={onClose}
          onSelectNode={onSelectNode}
          onOpenPaperPdf={onOpenPaperPdf}
          onOpenPaperNote={onOpenPaperNote}
        />
      ) : node.kind === 'ghost' ? (
        <GhostInspectorContent
          t={t}
          node={node}
          allNodeMap={allNodeMap}
          isImporting={isImportingGhost}
          translateText={translateText}
          onNotifyError={onNotifyError}
          onClose={onClose}
          onSelectNode={onSelectNode}
          onOpenPaperPdf={onOpenPaperPdf}
          onImportGhostPaper={onImportGhostPaper}
        />
      ) : (
        <NoteInspectorContent
          t={t}
          node={node}
          relationships={relationships}
          connectedPeers={connectedPeers}
          onClose={onClose}
          onSelectNode={onSelectNode}
          onOpenNote={onOpenNote}
          onOpenPaperNote={onOpenPaperNote}
        />
      )}
    </div>
  )
}

function ConnectedPeerList({
  title,
  peers,
  onSelectNode,
}: {
  title: string
  peers: readonly ConnectedPeer[]
  onSelectNode?: (nodeId: string) => void
}): ReactNode {
  if (!peers.length) return null
  return (
    <div className='mt-4 border-t border-border/70 pt-3.5'>
      <h4 className='m-0 font-medium text-foreground'>{title}</h4>
      <div className='mt-1.5 space-y-0.5'>
        {peers.map(({ node: peer, relation }) => (
          <button
            key={peer.id}
            type='button'
            title={peer.title}
            className={cn(
              controlReset,
              'flex w-full cursor-pointer items-center gap-2 rounded-md p-1.5 text-left transition-colors hover:bg-muted',
            )}
            onClick={() => onSelectNode?.(peer.id)}
          >
            <span aria-hidden className={peerDotClass(peer.kind)} />
            <span className='min-w-0 flex-1 truncate'>{nodeShortLabel(peer)}</span>
            <span className='ml-auto shrink-0 text-muted-foreground tabular-nums'>
              {relation}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

function toRelatedPaperItem(
  peer: GraphNode,
  onSelectNode?: (nodeId: string) => void,
  onOpenPaperPdf?: (node: GraphPaperNode) => void,
): RelatedPaperItem {
  const subtitle =
    peer.kind === 'paper' || peer.kind === 'ghost'
      ? [formatAuthors(peer.authors, 2), peer.year].filter(Boolean).join(' · ')
      : undefined
  return {
    id: peer.id,
    title: peer.title,
    subtitle,
    onClick: () => onSelectNode?.(peer.id),
    onOpen:
      peer.kind === 'paper' && onOpenPaperPdf
        ? () => onOpenPaperPdf(peer)
        : undefined,
  }
}

function PaperInspectorContent({
  t,
  node,
  paperRecord,
  connectedPeers,
  loadThumbnail,
  translateText,
  onNotifyError,
  onClose,
  onSelectNode,
  onOpenPaperPdf,
  onOpenPaperNote,
}: {
  t: LibraryT
  node: GraphPaperNode
  paperRecord?: PaperRow
  connectedPeers: readonly ConnectedPeer[]
  loadThumbnail?: (ref: string, signal?: AbortSignal) => Promise<Blob | null>
  translateText?: (text: string, signal?: AbortSignal) => Promise<string>
  onNotifyError?: (message: string) => void
  onClose: () => void
  onSelectNode?: (nodeId: string) => void
  onOpenPaperPdf?: (node: GraphPaperNode) => void
  onOpenPaperNote?: (node: GraphPaperNode | GraphPaperNoteNode) => void
}): ReactNode {
  const venue = node.venue || paperRecord?.venue || null
  const year = node.year ?? (paperRecord?.year ? Number(paperRecord.year) || null : null)
  const abstract = paperRecord?.abstract?.trim() || node.excerpt?.trim() || ''
  const citationCount = node.citationCount ?? paperRecord?.citationCount ?? null
  const authors = node.authors.length > 0
    ? node.authors
    : paperRecord?.authors
      ? paperRecord.authors.split(/,\s*/).filter(Boolean)
      : []

  const relatedPapers = useMemo(
    () =>
      connectedPeers
        .slice(0, 3)
        .map(({ node: peer }) =>
          toRelatedPaperItem(peer, onSelectNode, onOpenPaperPdf),
        ),
    [connectedPeers, onSelectNode, onOpenPaperPdf],
  )

  return (
    <GraphPaperCoverCard
      t={t}
      paperId={node.id}
      title={node.title}
      authors={authors}
      year={year}
      venue={venue}
      abstract={abstract || null}
      citationCount={citationCount}
      paperPath={node.path || node.id}
      loadThumbnail={loadThumbnail}
      translateText={translateText}
      onNotifyError={onNotifyError}
      onOpenPdf={onOpenPaperPdf ? () => onOpenPaperPdf(node) : undefined}
      openPdfLabel={t('openPaper')}
      onOpenNotes={onOpenPaperNote ? () => onOpenPaperNote(node) : undefined}
      openNotesLabel={t('openNotes')}
      onClose={onClose}
      closeLabel={t('graphCloseInspector')}
      citedLabel={t('graphCited')}
      relatedTitle={t('graphRelatedPapers')}
      relatedPapers={relatedPapers}
    />
  )
}

function GhostInspectorContent({
  t,
  node,
  allNodeMap,
  isImporting,
  translateText,
  onNotifyError,
  onClose,
  onSelectNode,
  onOpenPaperPdf,
  onImportGhostPaper,
}: {
  t: LibraryT
  node: GraphGhostNode
  allNodeMap: ReadonlyMap<string, GraphNode>
  isImporting: boolean
  translateText?: (text: string, signal?: AbortSignal) => Promise<string>
  onNotifyError?: (message: string) => void
  onClose: () => void
  onSelectNode?: (nodeId: string) => void
  onOpenPaperPdf?: (node: GraphPaperNode) => void
  onImportGhostPaper?: (node: GraphGhostNode) => void
}): ReactNode {
  const citerPeers = useMemo<RelatedPaperItem[]>(
    () =>
      node.coCitedBy.slice(0, 3).flatMap((id) => {
        const peer = allNodeMap.get(id)
        if (!peer) return []
        return [toRelatedPaperItem(peer, onSelectNode, onOpenPaperPdf)]
      }),
    [node.coCitedBy, allNodeMap, onSelectNode, onOpenPaperPdf],
  )

  return (
    <GraphPaperCoverCard
      t={t}
      paperId={node.id}
      title={node.title}
      authors={node.authors}
      year={node.year}
      venue={node.venue}
      citationCount={null}
      translateText={translateText}
      onNotifyError={onNotifyError}
      isExternal
      statusLabel={t('graphExternal')}
      extraStats={
        <span>
          {t('graphCoCitedByCount', { count: node.coCitedBy.length })}
        </span>
      }
      openPdfLabel={t('openPaper')}
      onImport={onImportGhostPaper ? () => onImportGhostPaper(node) : undefined}
      importLabel={
        isImporting ? t('graphImportingPaper') : t('graphImportPaper')
      }
      importing={isImporting}
      onClose={onClose}
      closeLabel={t('graphCloseInspector')}
      citedLabel={t('graphCited')}
      relatedTitle={t('graphCoCitedByLabel')}
      relatedPapers={citerPeers}
    />
  )
}

function NoteInspectorContent({
  t,
  node,
  relationships,
  connectedPeers,
  onClose,
  onSelectNode,
  onOpenNote,
  onOpenPaperNote,
}: {
  t: LibraryT
  node: GraphNoteNode | GraphPaperNoteNode
  relationships: NodeRelationships
  connectedPeers: readonly ConnectedPeer[]
  onClose: () => void
  onSelectNode?: (nodeId: string) => void
  onOpenNote?: (node: GraphNoteNode) => void
  onOpenPaperNote?: (node: GraphPaperNode | GraphPaperNoteNode) => void
}): ReactNode {
  const totalLinks = relationships.wikis + relationships.bridges
  const visibleTags = node.tags.slice(0, 3)

  return (
    <>
      <div className='flex items-center justify-between gap-2 text-muted-foreground'>
        <div className='flex min-w-0 items-center gap-2'>
          <span
            aria-hidden
            className={
              node.kind === 'paper_note'
                ? 'ml-0.5 size-2.5 shrink-0 rounded-full border border-[#2563eb] bg-[#2563eb]/20 dark:border-[#60a5fa] dark:bg-[#60a5fa]/25'
                : 'ml-0.5 size-2.5 shrink-0 rounded-full bg-[#6d5ce7] dark:bg-[#a78bfa]'
            }
          />
          <span className='truncate'>
            {node.kind === 'paper_note'
              ? t('graphKindPaperNote')
              : t('graphKindNote')}
          </span>
        </div>
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          aria-label={t('graphCloseInspector')}
          title={t('graphCloseInspector')}
          onClick={onClose}
          className='size-6 shrink-0 text-muted-foreground hover:text-foreground'
        >
          <X className='size-3.5' aria-hidden />
        </Button>
      </div>

      <h3 className='mt-3 mb-0 text-base leading-snug font-semibold tracking-tight text-foreground [overflow-wrap:anywhere]'>
        {node.title}
      </h3>

      {node.excerpt ? (
        <p className='mt-2 mb-0 line-clamp-3 leading-relaxed text-muted-foreground'>
          {node.excerpt}
        </p>
      ) : null}

      {totalLinks > 0 || visibleTags.length > 0 ? (
        <div className='my-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground tabular-nums'>
          {totalLinks > 0 ? (
            <span>{t('graphStatLinks', { count: totalLinks })}</span>
          ) : null}
          {visibleTags.map(tag => (
            <span key={tag}>{tag.startsWith('#') ? tag : `#${tag}`}</span>
          ))}
        </div>
      ) : (
        <div className='mt-3' />
      )}

      <div className='flex flex-wrap gap-1.5'>
        <Button
          type='button'
          variant='outline'
          size='sm'
          className='flex-1'
          onClick={() => {
            if (node.kind === 'paper_note') {
              onOpenPaperNote?.(node)
            } else {
              onOpenNote?.(node)
            }
          }}
        >
          <FileText className='size-3.5' aria-hidden />
          {t('openNotes')}
        </Button>
      </div>

      <ConnectedPeerList
        title={t('graphKnowledge')}
        peers={connectedPeers}
        onSelectNode={onSelectNode}
      />
    </>
  )
}
