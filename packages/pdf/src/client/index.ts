import type { RegisterExcerpt } from '../../../workspace-slots'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { en, zh } from './locale'
import { pdfChatActions } from './chat-actions'
import {
  parseCitationCheckResults,
  parsePdfReferences,
  parseImportedVaultPath,
  referenceFallbackBibtex,
  referenceImportIdentifier,
} from './citations'
import { OCR_LAYOUT_FILES } from './ocr-engine'
import { normalizeHighlightColor } from './palette'
import {
  PdfPanel,
  PdfTitle,
  WorkspaceReader,
  type AddMarkResult,
  type ExternalPaperJump,
  type PaintMark,
  type PdfInjected,
} from './pdf-panel'
import { parsePdfVariants, parseTranslateConfig, parseTranslateResponse } from './translate-config'
import {
  isAbsolutePath,
  joinPath,
  lastSegment,
  paperAddress,
  parseFileResource,
  parsePaperAddress,
  parsePaperTarget,
  resourceName,
  vaultRelative,
} from './resource-path'

/** Right-sidebar tab identity. The body registers under this key. */
const TAB_ID = 'agentero-dsh-pdf'

/** One PDF page per pane. Opening again focuses it and replaces the paper. */
const TAB_KIND = 'agentero.pdf'

const NS = 'agentero.pdf'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'agentero.pdf.notes': {
      kind: 'single'
      scope: 'session'
      owner: { paperPath: string, registerExcerpt: RegisterExcerpt }
    }
  }
}

interface HostVaultSummary {
  path: string
  scope: string
  name?: string
  workspaceInitError?: string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Opener registry and HTTP bridge from the host browser plugin. */
    agentero: {
      registerOpener(kind: 'paper' | 'note', opener: (id: string) => void): () => void
      open?(kind: 'paper' | 'note', id: string): boolean
      request(url: string, init?: RequestInit): Promise<Response>
      requestForSession?(sessionId: string | undefined, url: string, init?: RequestInit): Promise<Response>
      getVault(): Promise<HostVaultSummary>
      getVaultForSession?(sessionId?: string): Promise<HostVaultSummary>
      getActiveWorkspace?(): string
      subscribeActiveWorkspace?(listener: (cwd: string) => void): () => void
    }
  }
}

interface LayoutServiceLike {
  panelInfo?: {
    getSnapshot?(): { activePanelId?: unknown } | undefined
  }
  selectPanel?(panelId: null): void
}

interface SidebarRightServiceLike {
  mounted?: {
    getSnapshot?(): unknown
    subscribe?(listener: () => void): () => void
  }
}

const RIGHT_SIDEBAR_MOUNT_TIMEOUT_MS = 1500

function isMountedSession(value: unknown): boolean {
  return typeof value === 'string' ? value.trim() !== '' : Boolean(value)
}

function runInRightSidebar(ctx: Context, action: () => void): void {
  let layout: LayoutServiceLike | undefined
  try {
    layout = (ctx as unknown as { get?: (key: string) => unknown }).get?.('layout') as LayoutServiceLike | undefined
  } catch {
    layout = undefined
  }
  const activePanelId = layout?.panelInfo?.getSnapshot?.()?.activePanelId
  if (activePanelId !== undefined && activePanelId !== null) {
    layout?.selectPanel?.(null)
  }

  const sidebarRight = (ctx as unknown as { sidebarRight?: SidebarRightServiceLike }).sidebarRight
  const mounted = sidebarRight?.mounted
  const readMounted = mounted?.getSnapshot
  if (mounted === undefined || typeof readMounted !== 'function') {
    try {
      action()
    } catch {
      // Ignore when right sidebar is unavailable in older mocks/hosts.
    }
    return
  }

  if (isMountedSession(readMounted())) {
    action()
    return
  }

  if (typeof mounted.subscribe !== 'function') {
    try {
      action()
    } catch {
      // Ignore when right sidebar is unavailable in older mocks/hosts.
    }
    return
  }

  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let unsubscribe: (() => void) | undefined
  const cleanup = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    unsubscribe?.()
    unsubscribe = undefined
  }

  const rawUnsubscribe = mounted.subscribe(() => {
    if (settled) return
    if (!isMountedSession(readMounted())) return
    settled = true
    cleanup()
    action()
  })
  if (settled) {
    rawUnsubscribe()
    return
  }
  unsubscribe = rawUnsubscribe

  if (isMountedSession(readMounted())) {
    settled = true
    cleanup()
    action()
    return
  }

  timer = setTimeout(() => {
    if (settled) return
    settled = true
    cleanup()
  }, RIGHT_SIDEBAR_MOUNT_TIMEOUT_MS)
}

function errorText(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object' || !('error' in body)) return undefined
  const error = body.error
  if (typeof error === 'string' && error.trim() !== '') return error
  if (error !== null && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return undefined
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text.trim() === '') return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function envelopeData(body: unknown): Record<string, unknown> | undefined {
  const record = recordOf(body)
  if (record === undefined) return undefined
  return recordOf(record.data) ?? record
}

function markRect(value: unknown): { x: number, y: number, w: number, h: number } | undefined {
  const record = recordOf(value)
  if (record === undefined) return undefined
  const { x, y, w, h } = record
  if (typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number') return undefined
  if (w <= 0 || h <= 0) return undefined
  return { x, y, w, h }
}

/** One mark as the host reads it off disk (`/agentero/api/marks`). */
function markFromWire(value: unknown, scope: string): PaintMark | undefined {
  const record = recordOf(value)
  if (record === undefined) return undefined
  const id = typeof record.id === 'string' ? record.id : ''
  const kind = typeof record.kind === 'string' ? record.kind : ''
  const page = typeof record.page === 'number' ? record.page : 0
  if (id === '' || kind === '' || page < 1) return undefined
  const rawRects = Array.isArray(record.rects) ? record.rects : []
  const rects = rawRects
    .map(markRect)
    .filter((rect): rect is { x: number, y: number, w: number, h: number } => rect !== undefined)
  const note = typeof record.note === 'string'
    ? record.note
    : typeof record.comment === 'string'
      ? record.comment
      : typeof record.question === 'string'
        ? record.question
        : ''
  const quote = typeof record.quote === 'string' && record.quote.trim() !== '' ? record.quote.trim() : undefined
  const space = record.space === 'pt' ? 'pt' : 'norm'
  const asset = typeof record.asset === 'string' && record.asset !== ''
    ? `/agentero/api/marks/asset?${new URLSearchParams({ path: record.asset, ...(scope === '' ? {} : { scope }) }).toString()}`
    : undefined
  const color = typeof record.color === 'string' && record.color.trim() !== ''
    ? normalizeHighlightColor(record.color)
    : undefined
  return {
    id,
    revision: typeof record.revision === 'string' ? record.revision : undefined,
    kind,
    page,
    rects,
    space,
    note,
    ...(quote === undefined ? {} : { quote }),
    ...(asset === undefined ? {} : { asset }),
    ...(color === undefined ? {} : { color }),
  }
}

function parseAddMarkResult(body: unknown): AddMarkResult {
  const data = envelopeData(body)
  let translation: string | undefined
  const marks = data?.marks
  if (Array.isArray(marks)) {
    for (const mark of marks) {
      const record = recordOf(mark)
      if (typeof record?.result === 'string' && record.result.trim() !== '') {
        translation = record.result
        break
      }
    }
  }
  const ids = Array.isArray(data?.ids)
    ? data.ids.filter((item): item is string => typeof item === 'string' && item !== '')
    : []
  const singleId = typeof data?.id === 'string' && data.id !== '' ? data.id : ids[0]
  const path = typeof data?.path === 'string' && data.path !== '' ? data.path : undefined
  return {
    ...(translation === undefined ? {} : { translation }),
    ...(singleId === undefined ? {} : { id: singleId }),
    ...(path === undefined ? {} : { path }),
  }
}

/** Browser plugin name. */
export const name = 'agentero-pdf'

/** Slot services, the opener registry, and the session's right sidebar. */
export const inject = ['slots', 'locale', 'agentero', 'sidebarRight', 'sidebarRightTabs', 'sessions', 'conversation']

/**
 * Register the PDF page in the session's right sidebar and the paper opener.
 * The library and notes wikilinks call `agentero.open('paper', ...)`.
 */
export function apply(ctx: Context): void {
  const source = ctx.agentero
  let fallbackVaultPath: string | undefined
  const vaultCacheByWorkspace = new Map<string, HostVaultSummary>()
  void source.getVault().then((info) => {
    fallbackVaultPath = info.path
    vaultCacheByWorkspace.set('__default__', info)
  }).catch(() => {})

  const sessionCwd = (sessionId: string | undefined): string | undefined => {
    if (sessionId === undefined || sessionId === '') return undefined
    const cwd = ctx.sessions.list.getSnapshot().byId[sessionId as SessionId]?.cwd
    return typeof cwd === 'string' && cwd.trim() !== '' ? cwd.trim() : undefined
  }

  const requestFor = async (sessionId: string | undefined, url: string, init?: RequestInit): Promise<Response> => {
    const cwd = sessionCwd(sessionId)
    const headers = new Headers(init?.headers)
    if (cwd !== undefined) {
      headers.set('x-agentero-workspace', encodeURIComponent(cwd))
    }
    const nextInit: RequestInit = { ...init, headers }
    if (typeof source.requestForSession === 'function') {
      return source.requestForSession(sessionId, url, nextInit)
    }
    return source.request(url, nextInit)
  }

  const vaultFor = async (sessionId: string | undefined): Promise<HostVaultSummary> => {
    const cwd = sessionCwd(sessionId)
    const cacheKey = cwd ?? '__default__'
    if (typeof source.getVaultForSession === 'function') {
      const info = await source.getVaultForSession(sessionId)
      vaultCacheByWorkspace.set(cacheKey, info)
      if (info.path !== '') fallbackVaultPath = info.path
      return info
    }
    if (cwd !== undefined) {
      const cached = vaultCacheByWorkspace.get(cacheKey)
      if (cached !== undefined) return cached
      try {
        const res = await fetch('/agentero/api/vault', {
          cache: 'no-store',
          headers: { 'x-agentero-workspace': encodeURIComponent(cwd) },
        })
        const parsed = recordOf(await parseBody(res))
        if (res.ok && typeof parsed?.path === 'string' && typeof parsed.scope === 'string') {
          const summary: HostVaultSummary = {
            path: parsed.path,
            scope: parsed.scope,
            ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
          }
          vaultCacheByWorkspace.set(cacheKey, summary)
          if (summary.path !== '') fallbackVaultPath = summary.path
          return summary
        }
      } catch {
        // Fall back to default host vault query below.
      }
    }
    const info = await source.getVault()
    vaultCacheByWorkspace.set(cacheKey, info)
    if (info.path !== '') fallbackVaultPath = info.path
    return info
  }

  let latestPaperJump: ExternalPaperJump | undefined
  const jumpListeners = new Set<() => void>()
  let jumpNonce = 0
  const publishPaperJump = (jump: Omit<ExternalPaperJump, 'nonce'>): void => {
    jumpNonce += 1
    latestPaperJump = { ...jump, nonce: jumpNonce }
    for (const listener of jumpListeners) listener()
  }

  const vaultRefOf = (address: string, explicitSessionId?: string): string | undefined => {
    const file = parseFileResource(address)
    if (file === undefined) return undefined
    const sid = file.scope === 'session' ? file.sessionId : explicitSessionId
    const cwd = sessionCwd(sid)
    const activeVaultPath = (cwd !== undefined ? vaultCacheByWorkspace.get(cwd)?.path : undefined)
      ?? cwd
      ?? fallbackVaultPath

    if (file.scope === 'session' && file.path.startsWith('papers/')) {
      return file.path.replace(/^\/+/, '')
    }
    if (activeVaultPath === undefined || activeVaultPath === '') return undefined
    if (file.scope === 'absolute') {
      return vaultRelative(activeVaultPath, file.path)
        ?? (fallbackVaultPath !== undefined ? vaultRelative(fallbackVaultPath, file.path) : undefined)
    }
    if (cwd === undefined || !isAbsolutePath(cwd)) return undefined
    return vaultRelative(activeVaultPath, joinPath(cwd, file.path))
  }

  ctx.effect(() => ctx.locale.register(NS, { zh, en }))
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID,
    kind: TAB_KIND,
    keepMounted: true,
    patterns: ['*.pdf', 'dsh-resource://agentero-paper/**'],
    canOpen: address => parsePaperAddress(address) !== undefined || vaultRefOf(address) !== undefined,
    title: address => {
      const paper = parsePaperAddress(address)
      return (paper === undefined ? resourceName(address) : lastSegment(paper)) ?? t('title')
    },
  }))
  ctx.effect(() => ctx.agentero.registerOpener('paper', (id) => {
    const target = parsePaperTarget(id)
    runInRightSidebar(ctx, () => {
      ctx.sidebarRight.openResource(paperAddress(id))
      if (target !== undefined && (target.page !== undefined || target.markId !== undefined)) {
        publishPaperJump({
          ref: target.ref,
          ...(target.page === undefined ? {} : { page: target.page }),
          ...(target.markId === undefined ? {} : { markId: target.markId }),
        })
      }
    })
  }))

  const makeSessionFace = (sessionId: SessionId | undefined): Omit<PdfInjected, 'ask' | 'notesAvailable'> => {
    const req = (url: string, init?: RequestInit) => requestFor(sessionId, url, init)
    return {
      workspace: {
        getSnapshot: () => sessionCwd(sessionId) ?? '',
        subscribe: (listener: () => void) => ctx.sessions.list.subscribe(listener),
      },
      externalJump: {
        getSnapshot: () => latestPaperJump,
        subscribe: (listener: () => void) => {
          jumpListeners.add(listener)
          return () => { jumpListeners.delete(listener) }
        },
      },
      openPaper(targetId) {
        if (typeof source.open === 'function') {
          source.open('paper', targetId)
        } else {
          runInRightSidebar(ctx, () => {
            ctx.sidebarRight.openResource(paperAddress(targetId))
          })
        }
      },
      resolveAddress: address => vaultRefOf(address, sessionId) ?? '',
      async loadPdf(ref, variant) {
        const query = new URLSearchParams({ ref, ...(variant === undefined ? {} : { variant }) })
        const response = await req(`/agentero/api/pdf?${query.toString()}`, { cache: 'no-store' })
        if (!response.ok) {
          const body = await parseBody(response)
          throw new Error(errorText(body) ?? '')
        }
        return response.arrayBuffer()
      },
      async loadMarks(ref) {
        const response = await req(`/agentero/api/marks?ref=${encodeURIComponent(ref)}`, { cache: 'no-store' })
        const body = await parseBody(response)
        if (!response.ok) throw new Error(errorText(body) ?? '')
        const data = envelopeData(body)
        const items = Array.isArray(data?.marks) ? data.marks : []
        let scope = ''
        try {
          scope = (await vaultFor(sessionId)).scope
        } catch {
          scope = ''
        }
        return items
          .map((item) => markFromWire(item, scope))
          .filter((mark): mark is PaintMark => mark !== undefined)
      },
      async addMark(body) {
        const wireKind = body.kind
        const wirePayload = {
          ...body,
          quote: body.quote.trim() === '' ? (body.comment ?? body.question ?? `[p.${body.page}]`) : body.quote,
          ...(body.imageBase64 === undefined
            ? {}
            : {
                imageBase64: body.imageBase64,
                asset: { mediaType: 'image/png', data: body.imageBase64 },
              }),
        }
        let response = await req('/agentero/api/marks', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(wirePayload),
          cache: 'no-store',
        })
        // Fallback to `visual` when running against an older host that only knew `visual` instead of `region`.
        if (response.status === 400 && wireKind === 'region') {
          response = await req('/agentero/api/marks', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...wirePayload, kind: 'visual' }),
            cache: 'no-store',
          })
        }
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
        return parseAddMarkResult(parsed)
      },
      async updateMark({ revision, ...body }) {
        const response = await req('/agentero/api/marks', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', ...(revision ? { 'if-match': revision } : {}) },
          body: JSON.stringify(body),
          cache: 'no-store',
        })
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
      },
      async removeMark(ref, id, revision) {
        const response = await req('/agentero/api/marks', {
          method: 'DELETE',
          headers: { 'content-type': 'application/json', ...(revision ? { 'if-match': revision } : {}) },
          body: JSON.stringify({ ref, id }),
          cache: 'no-store',
        })
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
      },
      async saveBookmarks(ref, nodes) {
        const response = await req('/agentero/api/pdf/bookmarks', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ref, nodes }),
          cache: 'no-store',
        })
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
      },
      async loadLayout(ref, signal) {
        const paper = ref.toLowerCase().endsWith('.pdf') ? ref.slice(0, ref.lastIndexOf('/')) : ref
        const response = await req(`/agentero/api/notes/file?path=${encodeURIComponent(`${paper}/source/layout.json`)}`, { signal, cache: 'no-store' })
        if (response.status === 404) return undefined
        const body = await parseBody(response)
        if (!response.ok) throw new Error(errorText(body) ?? 'Could not load PDF layout')
        const text = envelopeData(body)?.text
        if (typeof text !== 'string') return undefined
        try { return JSON.parse(text) as unknown } catch { return undefined }
      },
      async loadOcrLayout(ref, signal) {
        const paper = ref.toLowerCase().endsWith('.pdf') ? ref.slice(0, ref.lastIndexOf('/')) : ref
        for (const filename of OCR_LAYOUT_FILES) {
          try {
            const response = await req(`/agentero/api/notes/file?path=${encodeURIComponent(`${paper}/source/${filename}`)}`, { signal, cache: 'no-store' })
            if (!response.ok) continue
            const body = await parseBody(response)
            const text = envelopeData(body)?.text
            if (typeof text !== 'string') continue
            const parsed = JSON.parse(text) as unknown
            if (parsed !== null && typeof parsed === 'object') return parsed
          } catch {
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
          }
        }
        try {
          const response = await req(`/agentero/api/pdf/regions?ref=${encodeURIComponent(ref)}`, { signal, cache: 'no-store' })
          if (!response.ok) return undefined
          return await parseBody(response)
        } catch {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
          return undefined
        }
      },
      async loadRegions(ref, signal) {
        const [vaultInfo, response] = await Promise.all([
          vaultFor(sessionId).catch(() => undefined),
          req(`/agentero/api/pdf/regions?ref=${encodeURIComponent(ref)}`, { signal, cache: 'no-store' }),
        ])
        if (response.status === 404) return undefined
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
        const root = recordOf(parsed)
        const data = recordOf(root?.data) ?? root
        const items = Array.isArray(data?.items) ? data.items : undefined
        if (!items) return parsed
        const cwd = sessionCwd(sessionId)
        const scope = vaultInfo?.scope ?? ''
        const enriched = items.map((entry) => {
          const rec = recordOf(entry)
          if (!rec || typeof rec.image !== 'string' || rec.image.trim() === '') return entry
          const params = new URLSearchParams({ path: rec.image.trim() })
          if (scope !== '') params.set('scope', scope)
          if (cwd !== undefined) params.set('workspace', cwd)
          return { ...rec, imageUrl: `/agentero/api/notes/asset?${params.toString()}` }
        })
        if (root?.data && typeof root.data === 'object') {
          return { ...root, data: { ...data, items: enriched } }
        }
        return { ...(root ?? {}), items: enriched }
      },
      async loadReferences(ref, signal) {
        const response = await req(`/agentero/api/pdf/references?ref=${encodeURIComponent(ref)}`, { signal, cache: 'no-store' })
        if (response.status === 404) return []
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
        return parsePdfReferences(parsed)
      },
      async checkCitations(items, signal, online = false) {
        const response = await req('/agentero/api/pdf/citation-check', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ items, online }),
          signal,
          cache: 'no-store',
        })
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
        return parseCitationCheckResults(parsed)
      },
      async importReference(item) {
        const identifier = referenceImportIdentifier(item)
        if (identifier !== undefined) {
          const response = await req('/agentero/api/import', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: identifier }),
            cache: 'no-store',
          })
          if (response.ok) return { vaultPath: parseImportedVaultPath(await parseBody(response)) }
        }
        const bibResponse = await req('/agentero/api/import/bib', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: referenceFallbackBibtex(item) }),
          cache: 'no-store',
        })
        const parsed = await parseBody(bibResponse)
        if (!bibResponse.ok) throw new Error(errorText(parsed) ?? '')
        return { vaultPath: parseImportedVaultPath(parsed) }
      },
      async loadCjkFont(signal) {
        const response = await req('/agentero/api/pdf/cjk-font', { signal, cache: 'no-store' })
        if (response.status === 404) return undefined
        if (!response.ok) return undefined
        const buffer = await response.arrayBuffer()
        return buffer.byteLength > 0 ? new Uint8Array(buffer) : undefined
      },
      async saveTranslatedPdf(body, signal) {
        const response = await req('/agentero/api/pdf/translations', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal,
          cache: 'no-store',
        })
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
        const data = envelopeData(parsed)
        const savedPath = typeof data?.path === 'string' ? data.path : ''
        return { path: savedPath }
      },
      async translate(text, signal, options) {
        const response = await req('/agentero/api/translate', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(options?.to === undefined ? { text } : { text, to: options.to }),
          signal,
          cache: 'no-store',
        })
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
        const data = envelopeData(parsed)
        const translated = data?.text
        if (typeof translated !== 'string' || translated.trim() === '') throw new Error('')
        return translated
      },
      async translateRich(text, options) {
        const payload: Record<string, unknown> = { text }
        if (options.to !== undefined) payload.to = options.to
        if (options.noCache === true) payload.noCache = true
        if (options.stageId !== undefined && options.stageId !== '') payload.stageId = options.stageId
        if (typeof options.reuseAcrossProviders === 'boolean') payload.reuseAcrossProviders = options.reuseAcrossProviders
        const response = await req('/agentero/api/translate', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: options.signal,
          cache: 'no-store',
        })
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
        const meta = parseTranslateResponse(parsed)
        if (meta === undefined) throw new Error('')
        return meta
      },
      async commitTranslateStage(stageId) {
        const response = await req('/agentero/api/translate/stage', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'commit', stageId }),
          cache: 'no-store',
        })
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
      },
      async discardTranslateStage(stageId) {
        const response = await req('/agentero/api/translate/stage', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'discard', stageId }),
          cache: 'no-store',
        })
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
      },
      async loadTranslateConfig() {
        const response = await req('/agentero/api/translate/config', { cache: 'no-store' })
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
        return parseTranslateConfig(parsed)
      },
      async saveTranslateConfig(patch) {
        const response = await req('/agentero/api/translate/config', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(patch),
          cache: 'no-store',
        })
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
        return parseTranslateConfig(parsed)
      },
      async loadVariants(ref) {
        const response = await req(`/agentero/api/pdf/variants?ref=${encodeURIComponent(ref)}`, { cache: 'no-store' })
        if (response.status === 404) return []
        const parsed = await parseBody(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
        return parsePdfVariants(parsed)
      },
    }
  }

  const workspaceFace = (activeSession: string): PdfInjected => {
    const sessionId = activeSession ? activeSession as SessionId : undefined
    return {
      ...makeSessionFace(sessionId),
      ask: sessionId ? pdfChatActions(ctx, sessionId).ask : async () => { throw new Error(t('noSession')) },
      notesAvailable: {
        getSnapshot: () => ctx.slots.entries('agentero.workspace.paper-notes').length > 0,
        subscribe: listener => ctx.slots.subscribe('agentero.workspace.paper-notes', listener),
      },
    }
  }
  ctx.effect(() => ctx.slots.inject('agentero.workspace.reader', () => ctx.slots.register({
    name: 'agentero.workspace.reader',
    locale: NS,
    children: { 'agentero.workspace.paper-notes': { kind: 'single', scope: 'root' } },
    inject: () => ({ workspaceFace }),
  }, WorkspaceReader)))
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: TAB_ID,
    locale: NS,
    children: { 'agentero.pdf.notes': { kind: 'single', scope: 'session' } },
    inject: (sessionId) => ({
      ...makeSessionFace(sessionId),
      ...pdfChatActions(ctx, sessionId),
      notesAvailable: {
        getSnapshot: () => ctx.slots.entries('agentero.pdf.notes').length > 0,
        subscribe: (listener: () => void) => ctx.slots.subscribe('agentero.pdf.notes', listener),
      },
    }),
  }, PdfPanel)))
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: TAB_ID,
    locale: NS,
  }, PdfTitle)))
}
