import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createElement, type ReactNode } from 'react'
import { LibraryPanel } from './papers-library'
import { LibraryFeedback, type LibraryNotice } from './library-feedback'
import { en, zh } from './locale'
import {
  discoverItems,
  errorText,
  postJson,
  readJson,
  requestExport,
  setPaperRead,
  type LibraryFace,
  type VaultInfo,
} from './papers'

/** Right-sidebar tab identity. The body registers under this key. */
const TAB_ID = 'agentero-dsh-library'

/** Page kind opened from the session guide. */
const TAB_KIND = 'agentero.library'

const NS = 'agentero.library'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Library panel copy. */
    'agentero.library': keyof typeof zh
  }
}

/** Document opener the host client service provides, when that plugin is loaded. */
interface AgenteroLike {
  open(kind: 'paper' | 'note', id: string): boolean
  getVault(): Promise<VaultInfo>
  request(url: string, init?: RequestInit): Promise<Response>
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
 * Slot and locale services. `agentero` stays optional: a row asks
 * `ctx.get('agentero')` and reports a missing opener inside the panel.
 */
export const inject = ['slots', 'locale', 'sidebarRightTabs']

/**
 * Register the library as one page in the session's right sidebar.
 * The guide card opens it. The body does not replace the conversation.
 * @param ctx - Browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }))
  const t = ctx.locale.bind(NS)
  let source: AgenteroLike | undefined
  const agentero = (): AgenteroLike => {
    const service = source ??= ctx.get('agentero') as AgenteroLike | undefined
    if (service === undefined) throw new Error(t('vaultMissing'))
    return service
  }
  const request = (url: string, init?: RequestInit): Promise<Response> => agentero().request(url, init)
  const post = (url: string, body: unknown): Promise<unknown> => postJson(url, body, request)
  const notice = createSnapshotStore<LibraryNotice>(null)
  let sequence = 0
  ctx.effect(() => () => { notice.set(null) })
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'agentero-library.feedback',
    inject: () => ({ hooks: { notice }, dismiss: () => { notice.set(null) } }),
  }, LibraryFeedback))
  const opener = (): AgenteroLike | undefined => {
    const service = ctx.get('agentero') as AgenteroLike | undefined
    return service === undefined || typeof service.open !== 'function' ? undefined : service
  }
  const face: Omit<LibraryFace, 'addToChat'> = {
    notifyError(message) { notice.set({ text: message, sequence: ++sequence }) },
    notify(message) { notice.set({ text: message, sequence: ++sequence }) },
    loadVault() { return agentero().getVault() },
    async loadPapers() {
      const response = await request('/agentero/api/papers', { cache: 'no-store' })
      const body = await readJson(response)
      if (!response.ok) throw new Error(errorText(body) ?? '')
      if (body === undefined) throw new Error('invalid papers response')
      return body
    },
    openPaper(id) { return opener()?.open('paper', id) ?? false },
    openNote(path) { return opener()?.open('note', path) ?? false },
    async importId(text) {
      await post('/agentero/api/import', { text })
    },
    async importBib(text) {
      await post('/agentero/api/import/bib', { text })
    },
    exportPapers(input) { return requestExport(input, request) },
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
      await post('/agentero/api/papers/delete', { ref })
    },
    setRead(ref, read, revision) { return setPaperRead(ref, read, revision, request) },
    async download(ref) {
      await post('/agentero/api/papers/download', { ref })
    },
    copyText,
  }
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
    // Chat context is bound to the session that owns this tab.
    inject: (sessionId): LibraryFace => ({
      ...face,
      async addToChat(text) {
        if (sessionId === undefined || String(sessionId) === '') throw new Error(t('noSession'))
        await post('/agentero/api/context', { sessionId: String(sessionId), text })
      },
    }),
  }, LibraryPanel)))
}
