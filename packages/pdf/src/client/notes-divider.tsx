import { useRef, useState } from 'react'

const KEY = 'agentero:reader:notes-width'
const DEFAULT = 36
const clamp = (value: number) => Math.min(55, Math.max(26, Math.round(value)))

export function useNotesWidth() {
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(KEY))
      return saved ? clamp(saved) : DEFAULT
    } catch { return DEFAULT }
  })
  const resize = (value: number, save = true) => {
    const next = clamp(value)
    setWidth(next)
    if (save) {
      try { localStorage.setItem(KEY, String(next)) } catch { /* Browser storage is optional. */ }
    }
  }
  return { width, resize }
}

/** Split vertically on a narrow pane, horizontally when there is room to read side by side. */
export function NotesDivider({ width, resize, label }: ReturnType<typeof useNotesWidth> & { label: string }) {
  const drag = useRef<{ start: number, width: number, total: number } | null>(null)
  return (
    <div className="notes-divider" role="separator" aria-orientation="vertical"
      tabIndex={0} aria-label={label} title={label} aria-valuemin={26} aria-valuemax={55} aria-valuenow={width}
      onDoubleClick={() => resize(DEFAULT)}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        resize(event.key === 'Home' ? 26 : event.key === 'End' ? 55 : width + (event.key === 'ArrowLeft' ? 2 : -2))
      }}
      onPointerDown={event => {
        const total = event.currentTarget.parentElement?.clientWidth
        if (!total || event.button !== 0) return
        drag.current = { start: event.clientX, width, total }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={event => {
        const state = drag.current
        if (state) resize(state.width + 100 * (state.start - event.clientX) / state.total, false)
      }}
      onLostPointerCapture={() => { drag.current = null; resize(width) }}
    />
  )
}
