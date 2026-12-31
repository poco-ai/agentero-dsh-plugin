import type {} from '../../../workspace-slots'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createElement, type ReactNode } from 'react'
import type { VaultGraphSnapshot } from './graph/types'
import { LibraryMainPanel, LibraryPanel } from './papers-library'
import { LibraryFeedback, type LibraryNotice } from './library-feedback'
import { en, zh } from './locale'
import {
  customPropertiesFrom,
  discoverItems,
  errorText,
  extractTrashId,
  getJson,
  postJson,
  readJson,
  requestExport,
  requestOnlineSearch,
  parseDownloadOutcome,
  sendJson,
  setPaperRead,
  trashItemsFrom,
  withWorkspaceHeader,
  type LibraryFace,
  type Request,
  type VaultInfo,
} from './papers'

/** Right-sidebar tab identity. The body registers under this key. */
const TAB_ID = 'agentero-dsh-library'

/** Left-sidebar global panel identity and matching `main` slot key. */
const MAIN_PANEL_ID = 'agentero-library' as MainPanelId

/** Page kind opened from the session guide. */
const TAB_KIND = 'agentero.library'

const NS = 'agentero.library'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Library panel copy. */
    'agentero.library': keyof typeof zh
  }

  interface SlotMap {
    /** Left-sidebar panel launcher icon slot contributed by DSH `ui-sidebar`. */
    'sidebar.panellist': {
      kind: 'list'
      scope: 'root'
      owner: {
        size: number
        active: boolean
      }
    }
  }
}

type HostVaultInfo = VaultInfo & {
  workspaceInitError?: string
}

/** Document opener & workspace-aware HTTP client provided by `agentero-host`. */
interface AgenteroLike {
  open(kind: 'paper' | 'note', id: string): boolean
  getVault(): Promise<HostVaultInfo>
  getVaultForSession?(sessionId?: string): Promise<HostVaultInfo>
  selectVault?(input: { path?: string, followWorkspace?: boolean }): Promise<HostVaultInfo>
  subscribeVaultChange?(listener: () => void): () => void
  getActiveWorkspace?(): string
  subscribeActiveWorkspace?(listener: (cwd: string) => void): () => void
  request(url: string, init?: RequestInit): Promise<Response>
  requestForSession?(sessionId: string | undefined, url: string, init?: RequestInit): Promise<Response>
}

interface SessionSummaryLike {
  cwd?: string
  running?: boolean
  origin?: string
  updatedAt?: number
  retainedBy?: {
    mainView?: number
  }
}

/** Minimal face of `ctx.get('sessions')` so we never hard-depend on session internals. */
interface SessionsLike {
  list?: {
    getSnapshot(): {
      ids?: readonly string[]
      byId?: Record<string, SessionSummaryLike | undefined>
    }
    subscribe(listener: () => void): () => void
  }
}

/** Minimal face of `ctx.get('uiSession')` for active-session tracking in root panels. */
interface UiSessionLike {
  adapter?: {
    current?: {
      getSnapshot(): { key?: string | undefined }
      subscribe(listener: () => void): () => void
    }
  }
}

function LibrarySidebarIcon({ size = 18 }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return createElement('svg', {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
  createElement('path', { d: 'm16 6 4 14' }),
  createElement('path', { d: 'M12 6v14' }),
  createElement('path', { d: 'M8 8v12' }),
  createElement('path', { d: 'M4 4v16' }))
}

function LibraryArtwork({ size = 36, className }: { size?: number | undefined, className?: string | undefined }): ReactNode {
  return createElement('svg', {
    width: size,
    height: size,
    className,
    viewBox: '0 0 36 36',
    fill: 'none',
    'aria-hidden': true,
  },
  createElement('rect', { x: 8, y: 7, width: 20, height: 22, rx: 2, stroke: '#8AB4F8', strokeWidth: 2 }),
  createElement('path', { d: 'M13 14h10M13 19h10M13 24h6', stroke: '#8AB4F8', strokeWidth: 2, strokeLinecap: 'round' }))
}

/** Clipboard API first; the textarea fallback covers insecure origins and older WebViews. */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    // Fall through to the selection-based copy.
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  const ok = document.execCommand('copy')
  area.remove()
  if (!ok) throw new Error('')
}

/** Browser plugin name. */
export const name = 'agentero-library'

/**
 * Slot and locale services. `agentero` and `sessions` stay optional: a row asks
 * `ctx.get('agentero')` / `ctx.get('sessions')` safely at runtime.
 */
export const inject = ['slots', 'locale', 'sidebarRightTabs']

/**
 * Register the library as one page in the session's right sidebar.
 * Each tab instance binds to its owning `sessionId` and follows that session's workspace (`cwd`).
 * @param ctx - Browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }))
  const t = ctx.locale.bind(NS)
  let source: AgenteroLike | undefined
  const agenteroOptional = (): AgenteroLike | undefined => {
    try {
      return source ??= ctx.get('agentero') as AgenteroLike | undefined
    } catch {
      return undefined
    }
  }
  const agentero = (): AgenteroLike => {
    const service = agenteroOptional()
    if (service === undefined) throw new Error(t('vaultMissing'))
    return service
  }
  const sessions = (): SessionsLike | undefined => {
    try {
      return ctx.get('sessions') as SessionsLike | undefined
    } catch {
      return undefined
    }
  }
  const uiSession = (): UiSessionLike | undefined => {
    try {
      return ctx.get('uiSession') as UiSessionLike | undefined
    } catch {
      return undefined
    }
  }
  const readSessionCwd = (sid: string): string => {
    if (sid === '') return ''
    try {
      return sessions()?.list?.getSnapshot()?.byId?.[sid]?.cwd?.trim() ?? ''
    } catch {
      return ''
    }
  }
  const orderedSessionEntries = (): Array<[string, SessionSummaryLike]> => {
    try {
      const snap = sessions()?.list?.getSnapshot()
      const byId = snap?.byId
      if (byId === undefined) return []
      const seen = new Set<string>()
      const entries: Array<[string, SessionSummaryLike]> = []
      if (Array.isArray(snap?.ids)) {
        for (const id of snap.ids) {
          const row = byId[id]
          if (row !== undefined && !seen.has(id)) {
            seen.add(id)
            entries.push([id, row])
          }
        }
      }
      for (const [id, row] of Object.entries(byId)) {
        if (row !== undefined && !seen.has(id)) {
          entries.push([id, row])
        }
      }
      return entries
    } catch {
      return []
    }
  }
  const resolveActiveSessionId = (): string => {
    try {
      const currentKey = uiSession()?.adapter?.current?.getSnapshot?.()?.key
      if (typeof currentKey === 'string' && currentKey.trim() !== '') {
        return currentKey.trim()
      }
    } catch {
      // Fall through to sessions.list inspection.
    }
    const entries = orderedSessionEntries()
    for (const [id, row] of entries) {
      if ((row.retainedBy?.mainView ?? 0) > 0) return id
    }
    let bestRunningId = ''
    let bestRunningAt = -Infinity
    let bestAnyId = ''
    let bestAnyAt = -Infinity
    for (const [id, row] of entries) {
      if (row.origin === 'subagent') continue
      const cwd = row.cwd?.trim() ?? ''
      if (cwd === '') continue
      const updatedAt = typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : 0
      if (row.running === true && updatedAt > bestRunningAt) {
        bestRunningAt = updatedAt
        bestRunningId = id
      }
      if (updatedAt > bestAnyAt) {
        bestAnyAt = updatedAt
        bestAnyId = id
      }
    }
    return bestRunningId !== '' ? bestRunningId : bestAnyId
  }
  const resolveActiveWorkspace = (): string => {
    const service = agenteroOptional()
    if (typeof service?.getActiveWorkspace === 'function') {
      try {
        return service.getActiveWorkspace().trim()
      } catch {
        // Fall through to local session resolution.
      }
    }
    try {
      const currentKey = uiSession()?.adapter?.current?.getSnapshot?.()?.key
      if (typeof currentKey === 'string' && currentKey.trim() !== '') {
        return readSessionCwd(currentKey.trim())
      }
    } catch {
      // Fall through to sessions.list inspection.
    }
    const entries = orderedSessionEntries()
    for (const [, row] of entries) {
      if ((row.retainedBy?.mainView ?? 0) > 0) {
        return row.cwd?.trim() ?? ''
      }
    }
    let bestRunningCwd = ''
    let bestRunningAt = -Infinity
    let bestAnyCwd = ''
    let bestAnyAt = -Infinity
    for (const [, row] of entries) {
      if (row.origin === 'subagent') continue
      const cwd = row.cwd?.trim() ?? ''
      if (cwd === '') continue
      const updatedAt = typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : 0
      if (row.running === true && updatedAt > bestRunningAt) {
        bestRunningAt = updatedAt
        bestRunningCwd = cwd
      }
      if (updatedAt > bestAnyAt) {
        bestAnyAt = updatedAt
        bestAnyCwd = cwd
      }
    }
    return bestRunningCwd !== '' ? bestRunningCwd : bestAnyCwd
  }

  const notice = createSnapshotStore<LibraryNotice>(null)
  let sequence = 0
  ctx.effect(() => () => { notice.set(null) })
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'agentero-library.feedback',
    inject: () => ({ hooks: { notice }, dismiss: () => { notice.set(null) } }),
  }, LibraryFeedback))

  const opener = (): AgenteroLike | undefined => {
    const service = agenteroOptional()
    return service === undefined || typeof service.open !== 'function' ? undefined : service
  }

  const createLibraryFace = (
    resolveSessionId: () => string,
    getWorkspace: () => string,
    subscribeWorkspace: (listener: (cwd: string) => void) => () => void,
  ): LibraryFace => {
    const request: Request = (url, init) => {
      const service = agentero()
      const sid = resolveSessionId()
      const cwd = getWorkspace()
      const nextInit = withWorkspaceHeader(init, cwd)
      if (typeof service.requestForSession === 'function') {
        return service.requestForSession(sid || undefined, url, nextInit)
      }
      return service.request(url, nextInit)
    }

    const post = (url: string, body: unknown): Promise<unknown> => postJson(url, body, request)

    return {
      notifyError(message) { notice.set({ text: message, sequence: ++sequence }) },
      notify(message) { notice.set({ text: message, sequence: ++sequence }) },
      getWorkspace,
      subscribeWorkspace,
      async loadVault() {
        const service = agentero()
        const sid = resolveSessionId()
        const cwd = getWorkspace()
        if (sid !== '' && typeof service.getVaultForSession === 'function') {
          return service.getVaultForSession(sid)
        }
        if (cwd !== '') {
          const response = await fetch('/agentero/api/vault', withWorkspaceHeader({ cache: 'no-store' }, cwd))
          const body = await readJson(response)
          if (response.ok && body !== null && typeof body === 'object' && 'path' in body && 'scope' in body) {
            return body as HostVaultInfo
          }
        }
        if (typeof service.getVaultForSession === 'function') {
          return service.getVaultForSession(sid || undefined)
        }
        return service.getVault()
      },
      async selectVault(input) {
        const service = agentero()
        if (typeof service.selectVault === 'function') {
          return service.selectVault(input)
        }
        const response = await request('/agentero/api/vault', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input),
        })
        const body = await readJson(response)
        if (!response.ok || body === null || typeof body !== 'object' || !('path' in body) || !('scope' in body)) {
          throw new Error(errorText(body) ?? 'invalid vault')
        }
        return body as HostVaultInfo
      },
      subscribeVaultChange(listener) {
        return agenteroOptional()?.subscribeVaultChange?.(listener) ?? (() => {})
      },
      async loadPapers() {
        const response = await request('/agentero/api/papers', { cache: 'no-store' })
        const body = await readJson(response)
        if (!response.ok) throw new Error(errorText(body) ?? '')
        if (body === undefined) throw new Error('invalid papers response')
        return body
      },
      async loadThumbnail(ref, signal) {
        const params = new URLSearchParams({ ref })
        const response = await request(`/agentero/api/pdf/thumbnail?${params.toString()}`, { signal })
        if (!response.ok) return null
        return response.blob()
      },
      async loadGraph() {
        const body = await getJson('/agentero/api/graph', request)
        const unwrapped = body !== null && typeof body === 'object' && 'data' in body && (body as { data?: unknown }).data !== undefined
          ? (body as { data: unknown }).data
          : body
        if (
          unwrapped === null ||
          typeof unwrapped !== 'object' ||
          !Array.isArray((unwrapped as { nodes?: unknown }).nodes) ||
          !Array.isArray((unwrapped as { edges?: unknown }).edges)
        ) {
          throw new Error('invalid graph response')
        }
        return unwrapped as VaultGraphSnapshot
      },
      async translateText(text, signal) {
        const response = await request('/agentero/api/translate', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text }),
          cache: 'no-store',
          signal,
        })
        const parsed = await readJson(response)
        if (!response.ok) throw new Error(errorText(parsed) ?? '')
        if (parsed !== null && typeof parsed === 'object') {
          const rec = parsed as Record<string, unknown>
          if (rec.ok === false) throw new Error(errorText(parsed) ?? '')
          if (typeof rec.text === 'string') return rec.text
          const data = rec.data
          if (data !== null && typeof data === 'object' && typeof (data as Record<string, unknown>).text === 'string') {
            return (data as Record<string, unknown>).text as string
          }
        }
        throw new Error('invalid translate response')
      },
      openPaper(id) { return opener()?.open('paper', id) ?? false },
      openNote(path) { return opener()?.open('note', path) ?? false },
      async importId(text) {
        await post('/agentero/api/import', { text })
      },
      async importBib(text) {
        await post('/agentero/api/import/bib', { text })
      },
      async importPdfs(files, into) {
        const res = await post('/agentero/api/import/pdf', { files, into: into ?? 'papers' })
        if (res !== null && typeof res === 'object' && 'items' in res && Array.isArray((res as { items?: unknown }).items)) {
          return (res as { items: unknown[] }).items.length || files.length
        }
        return files.length
      },
      exportPapers(input) { return requestExport(input, request) },
      searchOnline(query, scope) { return requestOnlineSearch(query, scope, request) },
      async discover(keyword) {
        return discoverItems(await post('/agentero/api/discover', { keyword }))
      },
      async addTag(ref, tag) {
        await post('/agentero/api/papers/tags', { ref, op: 'add', tag })
      },
      async removeTag(ref, tag) {
        await post('/agentero/api/papers/tags', { ref, op: 'rm', tag })
      },
      async deletePaper(ref) {
        const res = await post('/agentero/api/papers/delete', { ref })
        return extractTrashId(res)
      },
      async download(ref) {
        return parseDownloadOutcome(await post('/agentero/api/papers/download', { ref }))
      },
      setRead(ref, read, revision) { return setPaperRead(ref, read, revision, request) },
      async updatePaper(patch) {
        await post('/agentero/api/papers/update', patch)
      },
      async loadProperties() {
        const response = await request('/agentero/api/papers/properties', { cache: 'no-store' })
        if (response.status === 404) return []
        const body = await readJson(response)
        if (!response.ok) throw new Error(errorText(body) ?? '')
        return customPropertiesFrom(body)
      },
      async saveProperties(properties) {
        const body = await sendJson('PUT', '/agentero/api/papers/properties', { properties }, request)
        return customPropertiesFrom(body)
      },
      async createFolder(path) {
        await post('/agentero/api/papers/folders', { op: 'create', path })
      },
      async renameFolder(path, to) {
        await post('/agentero/api/papers/folders', { op: 'rename', path, to })
      },
      async deleteFolder(path) {
        await post('/agentero/api/papers/folders', { op: 'delete', path })
      },
      async movePapers(refs, targetFolder) {
        await post('/agentero/api/papers/move', { refs, targetFolder })
      },
      async loadTrash() {
        return trashItemsFrom(await getJson('/agentero/api/trash', request))
      },
      async restoreTrash(id) {
        await post('/agentero/api/trash/restore', { id })
      },
      async purgeTrash(id) {
        await post('/agentero/api/trash/purge', { id })
      },
      async loadRelations(ref, direction) {
        const params = new URLSearchParams({ ref, direction })
        return getJson(`/agentero/api/papers/relations?${params.toString()}`, request)
      },
      async analyzePaper(ref) {
        await post('/agentero/api/papers/analyze', { ref, refresh: true })
      },
      async addToChat(text) {
        const sid = resolveSessionId()
        if (sid === '') throw new Error(t('noSession'))
        await post('/agentero/api/context', { sessionId: sid, text })
      },
      copyText,
    }
  }

  const createSessionFace = (rawSessionId: unknown): LibraryFace => {
    const sid = rawSessionId === undefined || rawSessionId === null ? '' : String(rawSessionId)
    const getWorkspace = (): string => readSessionCwd(sid)
    const subscribeWorkspace = (listener: (cwd: string) => void): (() => void) => {
      const list = sessions()?.list
      if (list === undefined || typeof list.subscribe !== 'function') return () => {}
      let last = getWorkspace()
      return list.subscribe(() => {
        const next = getWorkspace()
        if (next !== last) {
          last = next
          listener(next)
        }
      })
    }
    return createLibraryFace(() => sid, getWorkspace, subscribeWorkspace)
  }

  const createRootFace = (): LibraryFace => {
    const subscribeWorkspace = (listener: (cwd: string) => void): (() => void) => {
      const service = agenteroOptional()
      if (typeof service?.subscribeActiveWorkspace === 'function') {
        return service.subscribeActiveWorkspace(listener)
      }
      const current = uiSession()?.adapter?.current
      const list = sessions()?.list
      let last = resolveActiveWorkspace()
      const notifyIfChanged = (): void => {
        const next = resolveActiveWorkspace()
        if (next !== last) {
          last = next
          listener(next)
        }
      }
      const unsubCurrent = typeof current?.subscribe === 'function' ? current.subscribe(notifyIfChanged) : undefined
      const unsubList = typeof list?.subscribe === 'function' ? list.subscribe(notifyIfChanged) : undefined
      return () => {
        unsubCurrent?.()
        unsubList?.()
      }
    }
    return createLibraryFace(resolveActiveSessionId, resolveActiveWorkspace, subscribeWorkspace)
  }

  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: MAIN_PANEL_ID,
    order: 20,
    label: () => t('title'),
    locale: NS,
  }, LibrarySidebarIcon)))
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: MAIN_PANEL_ID,
    locale: NS,
    children: {
      'agentero.workspace.reader': { kind: 'single', scope: 'root' },
      'agentero.workspace.notes': { kind: 'single', scope: 'root' },
    },
    inject: () => ({
      ...createRootFace(),
      getActiveSession: resolveActiveSessionId,
      panels: {
        reader: () => ctx.slots.entries('agentero.workspace.reader').length > 0,
        notes: () => ctx.slots.entries('agentero.workspace.notes').length > 0,
        subscribe(listener: () => void) {
          const reader = ctx.slots.subscribe('agentero.workspace.reader', listener)
          const notes = ctx.slots.subscribe('agentero.workspace.notes', listener)
          return () => { reader(); notes() }
        },
      },
    }),
  }, LibraryMainPanel)))

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID,
    kind: TAB_KIND,
    title: () => t('title'),
    guide: [{
      id: 'library',
      order: 40,
      title: () => t('title'),
      description: () => t('guideDescription'),
      icon: LibraryArtwork,
    }],
  }))
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: TAB_ID,
    locale: NS,
    inject: sessionId => createSessionFace(sessionId),
  }, LibraryPanel)))
}
