export interface PaperTab {
  path: string
  target: string
  notesOpen: boolean
  notePath?: string
}

export interface WorkspaceTabs {
  active: string
  papers: PaperTab[]
  notePath?: string
}

export const INITIAL_TABS: WorkspaceTabs = { active: 'library', papers: [] }

/** Jump anchors and linked paper notes belong to the same document tab. */
export function openResource(tabs: WorkspaceTabs, kind: 'paper' | 'note', id: string): WorkspaceTabs {
  const target = id.trim().replaceAll('\\', '/')
  if (!target) return tabs
  const base = target.split(/[?#]/, 1)[0]
  const paperNote = kind === 'note' && /^papers\/.+\/[^/]+\.md$/i.test(base)
  if (kind === 'note' && !paperNote) return { ...tabs, active: 'notes', notePath: base }
  const path = paperNote ? base.slice(0, base.lastIndexOf('/')) : base
  if (!path) return tabs
  const old = tabs.papers.find(tab => tab.path === path)
  const tab: PaperTab = paperNote
    ? { path, target: path, notesOpen: true, notePath: base }
    : { ...old, path, target, notesOpen: old?.notesOpen ?? false }
  return {
    ...tabs,
    active: path,
    papers: old ? tabs.papers.map(item => item === old ? tab : item) : [...tabs.papers, tab],
  }
}

export function closePaper(tabs: WorkspaceTabs, path: string): WorkspaceTabs {
  const index = tabs.papers.findIndex(tab => tab.path === path)
  if (index < 0) return tabs
  const papers = tabs.papers.filter(item => item.path !== path)
  const active = tabs.active === path ? (papers[index] ?? papers[index - 1])?.path ?? 'library' : tabs.active
  return { ...tabs, active, papers }
}

/** Reopen only paths; don't restore stale jump anchors, paper contents or drafts. */
export function restoreTabs(raw: string | null): WorkspaceTabs {
  if (!raw) return INITIAL_TABS
  try {
    const rows: unknown = JSON.parse(raw)
    if (!Array.isArray(rows)) return INITIAL_TABS
    const papers: PaperTab[] = []
    for (const row of rows) {
      const path = row?.path
      if (typeof path !== 'string' || !path.startsWith('papers/') || path.split('/').includes('..')) continue
      if (papers.some(tab => tab.path === path)) continue
      papers.push({ path, target: path, notesOpen: row.notesOpen === true })
    }
    return { active: 'library', papers }
  } catch {
    return INITIAL_TABS
  }
}

/** A successful catalog move also moves the paper's note. A trashed paper loses its tab. */
export function remapPapers(tabs: WorkspaceTabs, changes: ReadonlyMap<string, string | null>): WorkspaceTabs {
  const papers: PaperTab[] = []
  for (const tab of tabs.papers) {
    const next = changes.get(tab.path)
    if (next === null) continue
    if (!next || next === tab.path) {
      papers.push(tab)
      continue
    }
    papers.push({
      ...tab, path: next, target: next + tab.target.slice(tab.path.length),
      ...(tab.notePath && { notePath: next + tab.notePath.slice(tab.path.length) }),
    })
  }
  const active = changes.has(tabs.active) ? changes.get(tabs.active) ?? 'library' : tabs.active
  return { ...tabs, active, papers }
}
