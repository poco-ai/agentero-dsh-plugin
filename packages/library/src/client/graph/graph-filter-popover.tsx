// Ported from motif (Copyright (c) 2026 poco-ai, MIT).

import { Search, SlidersHorizontal, X } from 'lucide-react'
import { Popover } from 'radix-ui'
import { type ReactNode, useId } from 'react'
import { Button } from '../button'
import { Input } from '../input'
import type { LibraryT } from '../papers'
import { cn, controlReset } from '../utils'
import { GraphNodeStylePicker } from './graph-node-style-picker'
import { GraphSegmentedControl } from './graph-segmented-control'
import type {
  GraphDepth,
  GraphFilters,
  GraphNodeStyle,
  GraphSizeBy,
} from './types'

export interface GraphFilterPopoverProps {
  t: LibraryT
  open: boolean
  onOpenChange: (open: boolean) => void
  nodeStyle: GraphNodeStyle
  onNodeStyleChange: (style: GraphNodeStyle) => void
  filters: GraphFilters
  onToggleFilter: (key: keyof GraphFilters) => void
  depth: GraphDepth
  onDepthChange: (depth: GraphDepth) => void
  sizeBy: GraphSizeBy
  onSizeByChange: (sizeBy: GraphSizeBy) => void
  searchQuery: string
  onSearchQueryChange: (query: string) => void
  hasActiveFilters: boolean
}

function FilterSwitchRow({
  swatch,
  label,
  checked,
  onCheckedChange,
}: {
  swatch: ReactNode
  label: ReactNode
  checked: boolean
  onCheckedChange: () => void
}): ReactNode {
  const id = useId()
  return (
    <div className='-mx-1.5 flex items-center justify-between rounded-md px-1.5 py-1 transition-colors duration-150 ease-out hover:bg-muted/60'>
      <label
        htmlFor={id}
        className='flex flex-1 cursor-pointer items-center gap-2 pr-2'
      >
        {swatch}
        <span>{label}</span>
      </label>
      <button
        id={id}
        type='button'
        role='switch'
        aria-checked={checked}
        onClick={onCheckedChange}
        className={cn(
          controlReset,
          'relative inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
          checked ? 'bg-primary' : 'bg-input',
        )}
      >
        <span
          className={cn(
            'pointer-events-none block size-3 rounded-full bg-background shadow-sm transition-transform duration-150',
            checked ? 'translate-x-3.5' : 'translate-x-0.5',
          )}
        />
      </button>
    </div>
  )
}

export function GraphFilterPopover({
  t,
  open,
  onOpenChange,
  nodeStyle,
  onNodeStyleChange,
  filters,
  onToggleFilter,
  depth,
  onDepthChange,
  sizeBy,
  onSizeByChange,
  searchQuery,
  onSearchQueryChange,
  hasActiveFilters,
}: GraphFilterPopoverProps): ReactNode {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <Button
          type='button'
          variant='ghost'
          size='xs'
          aria-label={t('graphSettings')}
          title={t('graphSettings')}
          className={cn(
            'h-7 gap-1.5 rounded-lg border border-border/70 bg-popover/85 px-2 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur-md hover:text-foreground',
            open && 'text-foreground',
          )}
        >
          <SlidersHorizontal className='size-3.5 shrink-0' aria-hidden />
          <span>{t('graphSettings')}</span>
          {hasActiveFilters ? (
            <span
              aria-hidden
              className='size-1.5 shrink-0 rounded-full bg-brand'
            />
          ) : null}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align='end'
          sideOffset={8}
          collisionPadding={12}
          className='agentero-library agentero-surface z-50 max-h-[min(78vh,540px)] w-[268px] space-y-3 overflow-y-auto rounded-xl border border-border/80 bg-popover/95 p-3 text-xs text-popover-foreground shadow-lg backdrop-blur-md outline-none'
          style={{ height: 'auto' }}
        >
          <div className='relative'>
            <Search
              className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground'
              aria-hidden
            />
            <Input
              value={searchQuery}
              onChange={ev => onSearchQueryChange(ev.target.value)}
              placeholder={t('graphSearchPlaceholder')}
              aria-label={t('graphSearchPlaceholder')}
              className='h-7 rounded-lg bg-muted/70 pr-7 pl-8 text-xs'
            />
            {searchQuery ? (
              <Button
                type='button'
                variant='ghost'
                size='icon-xs'
                aria-label={t('graphClearSearch')}
                onClick={() => onSearchQueryChange('')}
                className='absolute top-1/2 right-1 size-5 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground'
              >
                <X className='size-3' aria-hidden />
              </Button>
            ) : null}
          </div>

          <GraphNodeStylePicker
            t={t}
            value={nodeStyle}
            onChange={onNodeStyleChange}
          />

          <div className='h-px bg-border/70' />

          <div className='space-y-0.5'>
            <div className='pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground'>
              {t('graphNodeLayers')}
            </div>

            <FilterSwitchRow
              swatch={
                <span
                  aria-hidden
                  className='inline-block size-2.5 rounded-full bg-[#6d5ce7] dark:bg-[#a78bfa]'
                />
              }
              label={t('graphLayerNotes')}
              checked={filters.showNotes}
              onCheckedChange={() => onToggleFilter('showNotes')}
            />

            <FilterSwitchRow
              swatch={
                <span
                  aria-hidden
                  className='inline-block size-2.5 rounded-[3px] bg-[#2563eb] dark:bg-[#60a5fa]'
                />
              }
              label={t('graphLayerPapers')}
              checked={filters.showPapers}
              onCheckedChange={() => onToggleFilter('showPapers')}
            />

            <FilterSwitchRow
              swatch={
                <span
                  aria-hidden
                  className='inline-block size-2.5 rounded-[3px] border border-dashed border-muted-foreground/75'
                />
              }
              label={t('graphLayerGhosts')}
              checked={filters.showGhosts}
              onCheckedChange={() => onToggleFilter('showGhosts')}
            />

            <FilterSwitchRow
              swatch={
                <span
                  aria-hidden
                  className='inline-block size-2.5 rounded-full border border-[#2563eb] bg-[#2563eb]/15 dark:border-[#60a5fa] dark:bg-[#60a5fa]/20'
                />
              }
              label={t('graphLayerPaperNotes')}
              checked={filters.expandPaperNotes}
              onCheckedChange={() => onToggleFilter('expandPaperNotes')}
            />
          </div>

          <div className='h-px bg-border/70' />

          <div className='space-y-0.5'>
            <div className='pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground'>
              {t('graphEdgeTypes')}
            </div>

            <FilterSwitchRow
              swatch={
                <span
                  aria-hidden
                  className='inline-block h-[2px] w-3.5 rounded-full bg-[#6d5ce7] dark:bg-[#a78bfa]'
                />
              }
              label={
                <>
                  {t('graphEdgeWikilinks')}{' '}
                  <span className='font-mono text-[10px] text-muted-foreground/80'>
                    [[ ]]
                  </span>
                </>
              }
              checked={filters.showWikilinks}
              onCheckedChange={() => onToggleFilter('showWikilinks')}
            />

            <FilterSwitchRow
              swatch={
                <span
                  aria-hidden
                  className='inline-block h-[2px] w-3.5 rounded-full bg-[#2563eb] dark:bg-[#60a5fa]'
                />
              }
              label={
                <>
                  {t('graphEdgeCitations')}{' '}
                  <span className='text-[10px] text-muted-foreground/80'>→</span>
                </>
              }
              checked={filters.showCitations}
              onCheckedChange={() => onToggleFilter('showCitations')}
            />

            <FilterSwitchRow
              swatch={
                <span
                  aria-hidden
                  className='inline-block h-[2px] w-3.5 rounded-full bg-[#d97706] dark:bg-[#f59e0b]'
                />
              }
              label={t('graphEdgeBridges')}
              checked={filters.showBridges}
              onCheckedChange={() => onToggleFilter('showBridges')}
            />
          </div>

          <div className='h-px bg-border/70' />

          <div className='grid grid-cols-2 gap-2'>
            <div className='space-y-1'>
              <div className='text-[11px] font-semibold text-muted-foreground'>
                {t('graphLocalDepth')}
              </div>
              <GraphSegmentedControl<GraphDepth>
                surface='muted'
                fullWidth
                value={depth}
                onChange={onDepthChange}
                itemClassName='px-1.5 py-1 text-[11px]'
                options={[
                  { value: 1, label: t('graphHop1') },
                  { value: 2, label: t('graphHop2') },
                ]}
              />
            </div>

            <div className='space-y-1'>
              <div className='text-[11px] font-semibold text-muted-foreground'>
                {t('graphNodeSize')}
              </div>
              <GraphSegmentedControl<GraphSizeBy>
                surface='muted'
                fullWidth
                value={sizeBy}
                onChange={onSizeByChange}
                itemClassName='px-1.5 py-1 text-[11px]'
                options={[
                  {
                    value: 'degree',
                    label: t('graphSizeDegree'),
                    title: t('graphSizeDegreeHint'),
                  },
                  {
                    value: 'citations',
                    label: t('graphSizeCitations'),
                    title: t('graphSizeCitationsHint'),
                  },
                ]}
              />
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
