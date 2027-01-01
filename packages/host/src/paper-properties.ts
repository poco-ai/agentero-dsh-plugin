import type { CliCall, CliFailure } from './cli-run.js'
import {
  normalizeCustomPropertiesSchema,
  readCustomPropertiesSchema,
  writeCustomPropertiesSchema,
  type CustomPropertyColumn,
} from './venue-metrics.js'

export type PropertySource = 'cli' | 'local'
export type PropertySyncMode = 'cli' | 'legacy'

export interface CliPropertyOption {
  id: string
  name: string
  color?: string | null
}

export interface CliPropertyItem {
  id: string
  name: string
  type: 'select' | 'text'
  orderIndex?: number
  options: CliPropertyOption[]
  value: string | null
}

export interface SyncedPropertyColumn extends CustomPropertyColumn {
  source: PropertySource
}

export interface PropertiesSchemaPayload {
  mode: PropertySyncMode
  properties: SyncedPropertyColumn[]
}

export interface CreateCliPropertyInput {
  name: string
  type?: 'select' | 'text'
  options?: readonly string[]
  requestId?: string
}

export interface SetCliPropertyInput {
  paper: string
  property: string
  value?: string
  clear?: boolean
  createOption?: boolean
  ifRevision?: string
  requestId?: string
}

export interface SetCliPropertyResult {
  paper: string
  propertyId: string
  propertyName: string
  type: 'select' | 'text'
  value: string | null
  valueLabel: string | null
  revision: string
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseCliPropertyItem(raw: unknown): CliPropertyItem | undefined {
  const rec = recordOf(raw)
  if (rec === undefined) return undefined
  const id = textOf(rec.id)
  const name = textOf(rec.name)
  if (id === '' || name === '') return undefined
  const rawType = textOf(rec.type).toLowerCase()
  const type: 'select' | 'text' = rawType === 'text' ? 'text' : 'select'
  const options: CliPropertyOption[] = []
  if (Array.isArray(rec.options)) {
    for (const entry of rec.options) {
      const opt = recordOf(entry)
      if (opt === undefined) continue
      const optId = textOf(opt.id)
      const optName = textOf(opt.name)
      if (optId === '' && optName === '') continue
      const color = typeof opt.color === 'string' ? opt.color : opt.color === null ? null : undefined
      options.push({
        id: optId || optName,
        name: optName || optId,
        ...(color !== undefined ? { color } : {}),
      })
    }
  }
  const orderIndex = typeof rec.order_index === 'number' && Number.isFinite(rec.order_index)
    ? rec.order_index
    : undefined
  const value = typeof rec.value === 'string' ? rec.value : null
  return {
    id,
    name,
    type,
    ...(orderIndex !== undefined ? { orderIndex } : {}),
    options,
    value,
  }
}

export function cliItemToColumn(item: CliPropertyItem): SyncedPropertyColumn {
  const optionNames = item.options.map(opt => opt.name).filter(Boolean)
  return {
    id: item.id,
    name: item.name,
    type: item.type,
    ...(item.type === 'select' && optionNames.length > 0 ? { options: optionNames } : {}),
    source: 'cli',
  }
}

export async function listCliProperties(
  call: CliCall,
  paperRef?: string,
): Promise<{ ok: true, items: CliPropertyItem[] } | { ok: false, failure: CliFailure }> {
  const args = ['paper', 'property', 'list']
  const trimmedPaper = paperRef?.trim() ?? ''
  if (trimmedPaper !== '') args.push('--paper', trimmedPaper)
  const result = await call(args, 'agentero paper property list')
  if (!result.ok) return result
  const rec = recordOf(result.data)
  const rawItems = Array.isArray(rec?.items) ? rec.items : Array.isArray(result.data) ? result.data : []
  const items: CliPropertyItem[] = []
  for (const entry of rawItems) {
    const parsed = parseCliPropertyItem(entry)
    if (parsed !== undefined) items.push(parsed)
  }
  return { ok: true, items }
}

export async function createCliProperty(
  call: CliCall,
  input: CreateCliPropertyInput,
): Promise<{ ok: true, item: CliPropertyItem } | { ok: false, failure: CliFailure }> {
  const name = input.name.trim()
  const args = ['paper', 'property', 'create']
  const type = input.type ?? 'select'
  args.push('--type', type)
  if (type === 'select' && input.options !== undefined) {
    for (const option of input.options) {
      const trimmed = option.trim()
      if (trimmed !== '') args.push('--options', trimmed)
    }
  }
  const requestId = input.requestId?.trim() ?? ''
  if (requestId !== '') args.push('--request-id', requestId)
  args.push('--', name)

  const result = await call(args, 'agentero paper property create')
  if (!result.ok) return result
  const item = parseCliPropertyItem(result.data)
  if (item === undefined) {
    return {
      ok: false,
      failure: { code: 'invalid_json', message: 'agentero paper property create returned invalid payload' },
    }
  }
  return { ok: true, item }
}

export async function setCliProperty(
  call: CliCall,
  input: SetCliPropertyInput,
): Promise<{ ok: true, result: SetCliPropertyResult } | { ok: false, failure: CliFailure }> {
  const args = ['paper', 'property', 'set']
  if (input.createOption) args.push('--create-option')
  if (input.clear) args.push('--clear')
  const ifRevision = input.ifRevision?.trim() ?? ''
  if (ifRevision !== '') args.push('--if-revision', ifRevision)
  const requestId = input.requestId?.trim() ?? ''
  if (requestId !== '') args.push('--request-id', requestId)
  args.push('--', input.paper.trim(), input.property.trim())
  if (!input.clear && input.value !== undefined && input.value.trim() !== '') {
    args.push(input.value.trim())
  }

  const res = await call(args, 'agentero paper property set')
  if (!res.ok) return res
  const rec = recordOf(res.data)
  return {
    ok: true,
    result: {
      paper: textOf(rec?.paper) || input.paper.trim(),
      propertyId: textOf(rec?.property_id) || input.property.trim(),
      propertyName: textOf(rec?.property_name),
      type: textOf(rec?.type) === 'text' ? 'text' : 'select',
      value: typeof rec?.value === 'string' ? rec.value : null,
      valueLabel: typeof rec?.value_label === 'string' ? rec.value_label : null,
      revision: textOf(rec?.revision),
    },
  }
}

/**
 * Resolve raw SQLite `custom_props_json` values (`property_id -> option_id | text`)
 * into display-ready values keyed by `property_id` using CLI property definitions.
 */
export function resolveDesktopPropertyValuesById(
  rawDesktop: Readonly<Record<string, unknown>> | undefined,
  defs: readonly CliPropertyItem[],
): Record<string, unknown> {
  if (rawDesktop === undefined) return {}
  const byId = new Map<string, CliPropertyItem>()
  for (const def of defs) byId.set(def.id, def)
  const out: Record<string, unknown> = {}
  for (const [id, rawValue] of Object.entries(rawDesktop)) {
    if (rawValue === null || rawValue === undefined || rawValue === '') continue
    const def = byId.get(id)
    if (def !== undefined && def.type === 'select') {
      const valueStr = String(rawValue)
      const matched = def.options.find(opt => opt.id === valueStr)
      out[id] = matched ? matched.name : valueStr
    } else {
      out[id] = rawValue
    }
  }
  return out
}

function mergeCliAndLocalColumns(
  cliItems: readonly CliPropertyItem[],
  localCols: readonly CustomPropertyColumn[],
): SyncedPropertyColumn[] {
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()
  const out: SyncedPropertyColumn[] = []
  for (const item of cliItems) {
    seenIds.add(item.id)
    seenNames.add(item.name.toLowerCase())
    out.push(cliItemToColumn(item))
  }
  for (const col of localCols) {
    if (seenIds.has(col.id) || seenNames.has(col.name.toLowerCase())) continue
    seenIds.add(col.id)
    seenNames.add(col.name.toLowerCase())
    out.push({ ...col, source: 'local' })
  }
  return out
}

export async function readSyncedPropertiesSchema(
  call: CliCall,
  vault: string,
  hasCli: boolean,
): Promise<PropertiesSchemaPayload> {
  const local = await readCustomPropertiesSchema(vault)
  if (!hasCli) {
    return {
      mode: 'legacy',
      properties: local.map(col => ({ ...col, source: 'local' })),
    }
  }
  const listed = await listCliProperties(call)
  if (!listed.ok) {
    return {
      mode: 'legacy',
      properties: local.map(col => ({ ...col, source: 'local' })),
    }
  }
  return {
    mode: 'cli',
    properties: mergeCliAndLocalColumns(listed.items, local),
  }
}

function extractSourceHints(rawBody: unknown): Map<string, PropertySource> {
  const out = new Map<string, PropertySource>()
  const container = recordOf(rawBody)
  const list = Array.isArray(container?.properties)
    ? container.properties
    : Array.isArray(rawBody)
      ? rawBody
      : []
  for (const entry of list) {
    const rec = recordOf(entry)
    if (rec === undefined) continue
    const id = textOf(rec.id)
    const source = textOf(rec.source)
    if (id !== '' && (source === 'cli' || source === 'local')) {
      out.set(id, source)
    }
  }
  return out
}

function sameColumns(a: readonly CustomPropertyColumn[], b: readonly CustomPropertyColumn[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!
    const right = b[i]!
    if (left.id !== right.id || left.name !== right.name || left.type !== right.type) return false
    const lOpts = left.options ?? []
    const rOpts = right.options ?? []
    if (lOpts.length !== rOpts.length) return false
    for (let j = 0; j < lOpts.length; j += 1) {
      if (lOpts[j] !== rOpts[j]) return false
    }
  }
  return true
}

export async function saveSyncedPropertiesSchema(
  call: CliCall,
  vault: string,
  hasCli: boolean,
  rawBody: unknown,
): Promise<{ status: 200, payload: PropertiesSchemaPayload } | { status: 409 | 502, error: string }> {
  const incoming = normalizeCustomPropertiesSchema(rawBody)
  if (!hasCli) {
    const saved = await writeCustomPropertiesSchema(vault, incoming)
    return {
      status: 200,
      payload: {
        mode: 'legacy',
        properties: saved.map(col => ({ ...col, source: 'local' })),
      },
    }
  }

  const listed = await listCliProperties(call)
  if (!listed.ok) {
    return { status: 502, error: listed.failure.message }
  }
  const existingLocal = await readCustomPropertiesSchema(vault)
  const sourceHints = extractSourceHints(rawBody)
  const requestId = textOf(recordOf(rawBody)?.requestId)

  const cliIds = new Set(listed.items.map(item => item.id))
  const cliNames = new Set(listed.items.map(item => item.name.toLowerCase()))
  const localIds = new Set(existingLocal.map(col => col.id))

  const toCreate: CustomPropertyColumn[] = []
  const incomingLocal: CustomPropertyColumn[] = []

  for (const col of incoming) {
    if (cliIds.has(col.id) || cliNames.has(col.name.toLowerCase())) {
      continue
    }
    const hint = sourceHints.get(col.id)
    const isCliType = col.type === 'select' || col.type === 'text'
    if (isCliType && hint !== 'local' && !localIds.has(col.id)) {
      toCreate.push(col)
      continue
    }
    incomingLocal.push(col)
  }

  // Keep shadowed legacy entries that were deduplicated out of the CLI-merged view
  // so creating/editing unrelated columns never deletes legacy data in place.
  const incomingLocalById = new Map(incomingLocal.map(col => [col.id, col]))
  const nextLocal: CustomPropertyColumn[] = []
  for (const existing of existingLocal) {
    if (cliIds.has(existing.id) || cliNames.has(existing.name.toLowerCase())) {
      nextLocal.push(existing)
      continue
    }
    const replacement = incomingLocalById.get(existing.id)
    if (replacement !== undefined) {
      nextLocal.push(replacement)
      incomingLocalById.delete(existing.id)
    }
  }
  for (const remaining of incomingLocalById.values()) {
    nextLocal.push(remaining)
  }

  const updatedCliItems = [...listed.items]
  for (let i = 0; i < toCreate.length; i += 1) {
    const col = toCreate[i]!
    const itemRequestId = requestId === ''
      ? undefined
      : (toCreate.length === 1 ? requestId : `${requestId}:${i}`)
    const created = await createCliProperty(call, {
      name: col.name,
      type: col.type === 'text' ? 'text' : 'select',
      ...(col.type === 'select' && col.options !== undefined ? { options: col.options } : {}),
      ...(itemRequestId !== undefined ? { requestId: itemRequestId } : {}),
    })
    if (!created.ok) {
      return {
        status: created.failure.code === 'revision_conflict' ? 409 : 502,
        error: created.failure.message,
      }
    }
    updatedCliItems.push(created.item)
  }

  if (!sameColumns(existingLocal, nextLocal)) {
    await writeCustomPropertiesSchema(vault, nextLocal)
  }

  return {
    status: 200,
    payload: {
      mode: 'cli',
      properties: mergeCliAndLocalColumns(updatedCliItems, nextLocal),
    },
  }
}

function normalizePropertyScalar(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed === '' ? null : trimmed
  }
  return String(value).trim() || null
}

function selectValuesEqual(
  prop: CliPropertyItem,
  remoteOptionId: string | null,
  incoming: string | null,
): boolean {
  if (remoteOptionId === null && incoming === null) return true
  if (remoteOptionId === null || incoming === null) return false
  if (remoteOptionId === incoming) return true
  const remoteOpt = prop.options.find(opt => opt.id === remoteOptionId)
  if (remoteOpt !== undefined) {
    return remoteOpt.id === incoming || remoteOpt.name.toLowerCase() === incoming.toLowerCase()
  }
  return remoteOptionId.toLowerCase() === incoming.toLowerCase()
}

export interface ApplyCliPropertyChangesOptions {
  initialRevision?: string
  createOption?: boolean
  requestId?: string
}

export type ApplyCliPropertyChangesResult =
  | {
    ok: true
    localChanges: Record<string, unknown>
    updatedRevision: string
    updatedCount: number
  }
  | {
    ok: false
    status: 409 | 502
    error: string
  }

export async function applyCliPropertyChanges(
  call: CliCall,
  paperRef: string,
  rawCustomProps: Readonly<Record<string, unknown>>,
  options: ApplyCliPropertyChangesOptions = {},
): Promise<ApplyCliPropertyChangesResult> {
  const listed = await listCliProperties(call, paperRef)
  if (!listed.ok) {
    return { ok: false, status: 502, error: listed.failure.message }
  }

  const byId = new Map<string, CliPropertyItem>()
  const byName = new Map<string, CliPropertyItem>()
  for (const item of listed.items) {
    byId.set(item.id, item)
    byName.set(item.name.toLowerCase(), item)
  }

  const cliUpdates: Array<{ prop: CliPropertyItem, next: string | null }> = []
  const localChanges: Record<string, unknown> = {}

  for (const [key, rawValue] of Object.entries(rawCustomProps)) {
    const matched = byId.get(key) ?? byName.get(key.toLowerCase())
    if (matched === undefined) {
      localChanges[key] = rawValue
      continue
    }
    const next = normalizePropertyScalar(rawValue)
    const unchanged = matched.type === 'select'
      ? selectValuesEqual(matched, matched.value, next)
      : (matched.value?.trim() || null) === next
    if (!unchanged) {
      cliUpdates.push({ prop: matched, next })
    }
  }

  let currentRevision = options.initialRevision?.trim() ?? ''
  const requestId = options.requestId?.trim() ?? ''
  let updatedCount = 0

  for (let i = 0; i < cliUpdates.length; i += 1) {
    const { prop, next } = cliUpdates[i]!
    const itemRequestId = requestId === ''
      ? undefined
      : (cliUpdates.length === 1 ? requestId : `${requestId}:${i}`)
    const setResult = await setCliProperty(call, {
      paper: paperRef,
      property: prop.id,
      ...(next === null ? { clear: true } : { value: next }),
      ...(next !== null && prop.type === 'select' && options.createOption === true ? { createOption: true } : {}),
      ...(currentRevision !== '' ? { ifRevision: currentRevision } : {}),
      ...(itemRequestId !== undefined ? { requestId: itemRequestId } : {}),
    })
    if (!setResult.ok) {
      if (setResult.failure.code === 'revision_conflict') {
        return { ok: false, status: 409, error: 'Paper changed. Reload before saving.' }
      }
      return { ok: false, status: 502, error: setResult.failure.message }
    }
    if (setResult.result.revision !== '') {
      currentRevision = setResult.result.revision
    }
    updatedCount += 1
  }

  return { ok: true, localChanges, updatedRevision: currentRevision, updatedCount }
}
