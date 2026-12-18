// Ported from motif (Copyright (c) 2026 poco-ai, MIT).

import { Maximize2, Minus, Plus } from 'lucide-react'
import type { ReactNode, RefObject } from 'react'
import { Button } from '../button'
import type { LibraryT } from '../papers'
import { cn } from '../utils'
import type { GraphCanvasHandle } from './graph-canvas'
import { MINIMAP_HEIGHT } from './graph-minimap'

export function GraphZoom({
  t,
  canvasRef,
  orientation = 'horizontal',
}: {
  t: LibraryT
  canvasRef: RefObject<GraphCanvasHandle | null>
  orientation?: 'horizontal' | 'vertical'
}): ReactNode {
  const zoomOutItem = {
    key: 'zoom-out',
    label: t('graphZoomOut'),
    onClick: () => canvasRef.current?.zoomOut(),
    icon: <Minus className='size-3.5' aria-hidden />,
  }
  const fitViewItem = {
    key: 'fit-view',
    label: t('graphFitView'),
    onClick: () => canvasRef.current?.fitView(false),
    icon: <Maximize2 className='size-3.5' aria-hidden />,
  }
  const zoomInItem = {
    key: 'zoom-in',
    label: t('graphZoomIn'),
    onClick: () => canvasRef.current?.zoomIn(),
    icon: <Plus className='size-3.5' aria-hidden />,
  }

  const isVertical = orientation === 'vertical'
  const items = isVertical
    ? [zoomInItem, fitViewItem, zoomOutItem]
    : [zoomOutItem, fitViewItem, zoomInItem]

  return (
    <div
      style={isVertical ? { height: MINIMAP_HEIGHT } : undefined}
      className={cn(
        'pointer-events-auto flex items-center border border-border/70 bg-popover/85 shadow-md backdrop-blur-md',
        isVertical
          ? 'flex-col justify-between rounded-[10px] p-1'
          : 'gap-0.5 rounded-lg p-0.5',
      )}
    >
      {items.map(item => (
        <Button
          key={item.key}
          type='button'
          variant='ghost'
          size='icon-xs'
          aria-label={item.label}
          title={item.label}
          onClick={item.onClick}
          className='cursor-pointer text-foreground/80 hover:text-foreground'
        >
          {item.icon}
        </Button>
      ))}
    </div>
  )
}
