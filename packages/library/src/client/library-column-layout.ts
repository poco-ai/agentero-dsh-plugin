export const COLUMN_ORDER = ['title', 'authors', 'venue', 'year', 'tags'] as const

export type BuiltinColumnKey = (typeof COLUMN_ORDER)[number]

export type ColumnKey = BuiltinColumnKey | `prop:${string}`

export function customColumnKey(propId: string): `prop:${string}` {
  return `prop:${propId}`
}

const defaultWidths: Record<BuiltinColumnKey, number | undefined> = {
  title: undefined,
  authors: 9.5,
  venue: 10.5,
  year: 4.5,
  tags: 9,
}

export function libraryColumnLayout(
  properties: readonly { id: string }[],
  widths: Readonly<Record<string, number>>,
) {
  const columns = [
    { key: 'selection', width: 2 },
    ...COLUMN_ORDER.map(key => ({ key, width: widths[key] ?? defaultWidths[key] })),
    ...properties.map(({ id }) => {
      const key = customColumnKey(id)
      return { key, width: widths[key] ?? 8 }
    }),
    { key: 'actions', width: 6 },
  ]
  // Fixed-layout tables ignore the title header's min-width. Reserve its space
  // in the table minimum while leaving the column free to take any extra width.
  const minWidthRem = properties.length === 0 && Object.keys(widths).length === 0
    ? undefined
    : columns.reduce((sum, column) => sum + (column.width ?? 14), 0)
  return { columns, minWidthRem }
}
