import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { flushAutosaves } from './autosave-queue'
import { NotesArtwork, NotesPanel } from './notes-panel'
import { paperDirOfNote, rememberPaperNote, requestNote } from './note-requests'
import { PaperNotes } from './paper-notes'
import type { NoteFile, NoteListItem, NotesChat, NotesFace, NotesListing, PaperNoteItem } from './types'

/** Right-sidebar tab identity. The body registers under this key. */
const TAB_ID = 'agentero-dsh-notes'

/** Page kind opened from the session guide. */
const TAB_KIND = 'agentero.notes'

const NS = 'agentero.notes'

const zh = {
  title: '笔记',
  guideDescription: '打开这个会话的笔记',
  loading: '加载中…',
  empty: '没有笔记',
  loadFailed: '无法加载笔记',
  vaultMissing: '尚未配置 Vault',
  invalid: '无法读取笔记',
  missing: '找不到笔记',
  readFailed: '无法打开笔记',
  saveFailed: '无法保存笔记',
  edit: '编辑',
  save: '保存',
  cancel: '取消',
  select: '选择一篇笔记',
  collapseList: '收起笔记列表',
  expandList: '展开笔记列表',
  paperEmpty: '这篇论文还没有笔记',
  find: '查找',
  replace: '替换',
  findNext: '下一个',
  findPrevious: '上一个',
  replaceOne: '替换',
  replaceAll: '全部替换',
  bold: '加粗',
  italic: '斜体',
  strike: '删除线',
  code: '代码',
  heading: '标题',
  bulletList: '无序列表',
  numberedList: '有序列表',
  quote: '引用',
  link: '链接',
  table: '表格',
  equation: '公式',
  inlineEquation: '行内公式',
  equationPlaceholder: '输入 TeX，例如 \\ce{H2O}',
  equationDone: '完成',
  sourceMode: '查看 Markdown 源码',
  richMode: '返回富文本编辑',
  sourceLabel: 'Markdown 源码',
  words: '字',
  characters: '字符',
  sendToChat: '添加到对话',
  sendSelectionToChat: '将选中内容添加到对话',
  sentToChat: '已添加到对话',
  sendFailed: '无法添加到对话',
  properties: '属性',
  editInSource: '在源码中编辑',
  newNote: '新建笔记',
  newFolder: '新建文件夹',
  newNoteIn: '在此文件夹中新建笔记',
  rename: '重命名',
  delete: '删除',
  deleteConfirm: '删除“{name}”？此操作无法撤销。',
  search: '搜索笔记',
  clearSearch: '清除搜索',
  noMatches: '没有匹配的笔记',
  namePlaceholder: '名称',
  folderPlaceholder: '文件夹名称',
  exists: '已存在同名文件',
  invalidName: '名称无效',
  createFailed: '无法创建',
  renameFailed: '无法重命名',
  deleteFailed: '无法删除',
  unsupported: '需要更新 Agentero Host 才能执行此操作',
  mainNote: '主笔记',
  paperNotes: '论文笔记',
  switchNote: '切换笔记',
  untitled: '未命名',
}

const en: typeof zh = {
  title: 'Notes',
  guideDescription: 'Open notes for this session',
  loading: 'Loading…',
  empty: 'No notes',
  loadFailed: 'Could not load notes',
  vaultMissing: 'Vault is not configured',
  invalid: 'Could not read notes',
  missing: 'Note not found',
  readFailed: 'Could not open the note',
  saveFailed: 'Could not save the note',
  edit: 'Edit',
  save: 'Save',
  cancel: 'Cancel',
  select: 'Select a note',
  collapseList: 'Hide notes',
  expandList: 'Show notes',
  paperEmpty: 'This paper has no notes yet',
  find: 'Find',
  replace: 'Replace',
  findNext: 'Next',
  findPrevious: 'Previous',
  replaceOne: 'Replace',
  replaceAll: 'Replace all',
  bold: 'Bold',
  italic: 'Italic',
  strike: 'Strikethrough',
  code: 'Code',
  heading: 'Heading',
  bulletList: 'Bulleted list',
  numberedList: 'Numbered list',
  quote: 'Quote',
  link: 'Link',
  table: 'Table',
  equation: 'Equation',
  inlineEquation: 'Inline equation',
  equationPlaceholder: 'TeX, e.g. \\ce{H2O}',
  equationDone: 'Done',
  sourceMode: 'Show Markdown source',
  richMode: 'Back to rich text',
  sourceLabel: 'Markdown source',
  words: 'words',
  characters: 'characters',
  sendToChat: 'Add to chat',
  sendSelectionToChat: 'Add selection to chat',
  sentToChat: 'Added to chat',
  sendFailed: 'Could not add to chat',
  properties: 'Properties',
  editInSource: 'Edit in source',
  newNote: 'New note',
  newFolder: 'New folder',
  newNoteIn: 'New note in this folder',
  rename: 'Rename',
  delete: 'Delete',
  deleteConfirm: 'Delete “{name}”? This cannot be undone.',
  search: 'Search notes',
  clearSearch: 'Clear search',
  noMatches: 'No matching notes',
  namePlaceholder: 'Name',
  folderPlaceholder: 'Folder name',
  exists: 'A file with this name already exists',
  invalidName: 'Invalid name',
  createFailed: 'Could not create',
  renameFailed: 'Could not rename',
  deleteFailed: 'Could not delete',
  unsupported: 'Update the Agentero host to use this action',
  mainNote: 'Main note',
  paperNotes: 'Paper notes',
  switchNote: 'Switch note',
  untitled: 'Untitled',
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Notes panel copy. */
    'agentero.notes': keyof typeof zh
  }

  interface SlotMap {
    /** Notes column beside an open PDF. Declared by the PDF panel. */
    'agentero.pdf.notes': {
      kind: 'single'
      scope: 'session'
      owner: { paperPath: string }
    }
  }
}

interface AgenteroSource {
  request(url: string, init?: RequestInit): Promise<Response>
  registerOpener?(kind: 'paper' | 'note', opener: (id: string) => void): () => void
  open?(kind: 'paper' | 'note', id: string): boolean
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

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  return typeof value === 'string' ? value : ''
}

function listingFrom(body: unknown): NotesListing {
  const record = recordOf(body)
  if (record === undefined || !Array.isArray(record.notes)) throw new Error('invalid notes response')
  const notes: NoteListItem[] = []
  for (const item of record.notes) {
    const entry = recordOf(item)
    if (entry === undefined) continue
    const path = stringField(entry, 'path')
    if (path === '') continue
    notes.push({ path, title: stringField(entry, 'title') })
  }
  const folders = Array.isArray(record.folders)
    ? record.folders.filter((item): item is string => typeof item === 'string' && item !== '')
    : []
  return { notes, folders }
}

function noteFileFrom(body: unknown): NoteFile {
  const record = recordOf(body)
  const path = record === undefined ? '' : stringField(record, 'path')
  const text = record !== undefined && typeof record.text === 'string' ? record.text : undefined
  if (path === '' || text === undefined) throw new Error('invalid notes response')
  return { path, text }
}

function pathFrom(body: unknown, fallback: string): { path: string } {
  const record = recordOf(body)
  const path = record === undefined ? '' : stringField(record, 'path') || stringField(record, 'to')
  return { path: path === '' ? fallback : path }
}

function paperNotesFrom(body: unknown, paperDir: string): PaperNoteItem[] | undefined {
  const record = recordOf(body)
  if (record === undefined || !Array.isArray(record.notes)) return undefined
  const prefix = `${paperDir}/`
  const notes: PaperNoteItem[] = []
  for (const item of record.notes) {
    const entry = recordOf(item)
    if (entry === undefined) continue
    const path = stringField(entry, 'path')
    // An older host ignores `?paper=` and answers with `notes/`; never mix those in.
    if (!path.startsWith(prefix) || path.slice(prefix.length).includes('/') || !/\.md$/i.test(path)) continue
    const name = stringField(entry, 'name') || path.slice(prefix.length)
    notes.push({
      path,
      name,
      title: stringField(entry, 'title'),
      isDefault: entry.isDefault === true || name === 'NOTES.md',
    })
  }
  if (notes.length === 0 && typeof record.paperPath !== 'string') return undefined
  return notes.sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.name.localeCompare(right.name))
}

async function bodyOf(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => '')
  if (text.trim() === '') return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function failure(response: Response, body: unknown): Error {
  if (response.status === 409) return new Error(errorText(body) ?? 'exists')
  if (response.status === 405 || (response.status === 404 && errorText(body) === undefined)) return new Error('unsupported')
  return new Error(errorText(body) ?? (response.ok ? 'invalid notes response' : ''))
}

function fileUrl(notePath: string): string {
  return `/agentero/api/notes/file?${new URLSearchParams({ path: notePath }).toString()}`
}

const CHAT_LIMIT = 40_000

/** Browser plugin name. */
export const name = 'agentero-notes'

/**
 * Slot, locale and sidebar services. The panels receive note IO through their
 * inject face and do not take the plugin context.
 */
export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs']

/**
 * Register the notes library as one page in the session's right sidebar and
 * the paper-note rail beside an open PDF.
 * @param ctx - Browser plugin context.
 */
export function apply(ctx: Context): void {
  let source: AgenteroSource | undefined
  const agentero = (): AgenteroSource | undefined => source ??= ctx.get('agentero') as AgenteroSource | undefined
  const request = (url: string, init?: RequestInit): Promise<Response> => {
    const client = agentero()
    if (client === undefined) return Promise.reject(new Error('vault is not configured'))
    return client.request(url, init)
  }
  const call = async (url: string, init?: RequestInit): Promise<unknown> => {
    const response = await request(url, { cache: 'no-store', ...init })
    const body = await bodyOf(response)
    if (!response.ok) throw failure(response, body)
    return body
  }
  const postFile = (payload: Record<string, unknown>): Promise<unknown> => call('/agentero/api/notes/file', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })

  ctx.effect(() => ctx.locale.register(NS, { zh, en }))
  const t = ctx.locale.bind(NS)

  const face: NotesFace = {
    async loadNotes() {
      return listingFrom(await call('/agentero/api/notes'))
    },
    async readNote(notePath) {
      return noteFileFrom(await call(fileUrl(notePath)))
    },
    async writeNote(notePath, text) {
      return pathFrom(await call(fileUrl(notePath), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      }), notePath)
    },
    async createNote(notePath, text = '') {
      try {
        return pathFrom(await postFile({ op: 'create', path: notePath, text }), notePath)
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'unsupported') throw error
        // Older hosts only know PUT: refuse to overwrite an existing note.
        const exists = await face.readNote(notePath).then(() => true, () => false)
        if (exists) throw new Error('exists')
        return face.writeNote(notePath, text)
      }
    },
    async createFolder(folderPath) {
      return pathFrom(await postFile({ op: 'mkdir', path: folderPath }), folderPath)
    },
    async renameNote(from, to) {
      return pathFrom(await postFile({ op: 'rename', from, to }), to)
    },
    async deleteNote(notePath) {
      try {
        await call(fileUrl(notePath), { method: 'DELETE' })
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'unsupported') throw error
        await postFile({ op: 'delete', path: notePath })
      }
    },
    async listPaperNotes(paperPath) {
      const paperDir = paperPath.replaceAll('\\', '/').replace(/\/+$/, '')
      try {
        const body = await call(`/agentero/api/notes?${new URLSearchParams({ paper: paperDir }).toString()}`)
        return paperNotesFrom(body, paperDir)
      } catch {
        return undefined
      }
    },
  }

  const chatFor = (sessionId: unknown): NotesChat => ({
    async sendToChat(text) {
      const body = text.length > CHAT_LIMIT ? `${text.slice(0, CHAT_LIMIT)}\n…` : text
      await call('/agentero/api/context', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: String(sessionId), text: body }),
      })
    },
  })

  // Leaving the page or hiding the tab flushes every pending draft.
  ctx.effect(() => {
    const flush = (): void => { void flushAutosaves() }
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') flush()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flush)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flush)
    }
  })

  // `agentero.open('note', path)`: Vault notes open in the notes page; paper
  // notes open the paper, whose rail switches to that note.
  ctx.effect(() => {
    const client = agentero()
    if (client?.registerOpener === undefined) return () => {}
    return client.registerOpener('note', (notePath) => {
      const paperDir = paperDirOfNote(notePath)
      if (paperDir !== undefined) {
        rememberPaperNote(paperDir, notePath)
        requestNote(notePath)
        client.open?.('paper', paperDir)
        return
      }
      requestNote(notePath)
      ctx.sidebarRight.openTab(TAB_KIND)
    })
  })

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID,
    kind: TAB_KIND,
    title: () => t('title'),
    guide: [{
      id: 'notes',
      order: 50,
      title: () => t('title'),
      description: () => t('guideDescription'),
      icon: NotesArtwork,
    }],
  }))
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: TAB_ID,
    locale: NS,
    inject: sessionId => ({ ...face, ...chatFor(sessionId) }),
  }, NotesPanel)))
  ctx.effect(() => ctx.slots.inject('agentero.pdf.notes', () => ctx.slots.register({
    name: 'agentero.pdf.notes',
    locale: NS,
    inject: sessionId => ({ ...face, ...chatFor(sessionId) }),
  }, PaperNotes)))
}
