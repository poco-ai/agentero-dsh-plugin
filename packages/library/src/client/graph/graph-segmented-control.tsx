// Ported from motif (Copyright (c) 2026 poco-ai, MIT).

import type { ReactNode } from 'react'
import { cn, controlReset } from '../utils'

export interface SegmentedOption<T extends string | number> {
  value: T
  label: ReactNode
  icon?: ReactNode
  title?: string
  ariaLabel?: string
}

export interface GraphSegmentedControlProps<T extends string | number> {
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  surface?: 'glass' | 'muted'
  fullWidth?: boolean
  className?: string
  itemClassName?: string
}

export function GraphSegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  surface = 'glass',
  fullWidth = false,
  className,
  itemClassName,
}: GraphSegmentedControlProps<T>): ReactNode {
  return (
    <div
      className={cn(
        'relative flex items-center rounded-lg p-0.5 text-xs',
        surface === 'glass'
          ? 'border border-border/70 bg-popover/85 shadow-md backdrop-blur-md'
          : 'bg-muted',
        className,
      )}
    >
      {options.map((option) => {
        const selected = option.value === value
        return (
          <button
            key={String(option.value)}
            type='button'
            aria-pressed={selected}
            aria-label={option.ariaLabel ?? option.title}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={cn(
              controlReset,
              'relative z-10 flex cursor-pointer items-center justify-center gap-1 rounded-[6px] px-2.5 py-1 font-medium transition-[background-color,color,box-shadow] duration-150 ease-out outline-none focus-visible:ring-1 focus-visible:ring-ring',
              fullWidth && 'flex-1',
              selected
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground',
              itemClassName,
            )}
          >
            {option.icon}
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
