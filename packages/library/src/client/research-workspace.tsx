import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import { FileText, LibraryBig, MessagesSquare, NotebookPen, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { controlButtonClass } from './library-columns'
import type { LibraryT, PaperRow } from './papers'
import { closePaper, INITIAL_TABS, openResource, restoreTabs, type WorkspaceTabs } from './workspace-tabs'

export type ResearchSlots = PropsRenderSlots<'agentero.workspace.reader' | 'agentero.workspace.notes'> & {
  panels: {
    subscribe(listener: () => void): () => void
    reader(): boolean
    notes(): boolean
  }
}

export function useReadingTabs(scope: string) {
  const key = scope ? 'agentero:open-papers:' + scope : ''
  const saved = useMemo(() => {
    try { return key ? restoreTabs(sessionStorage.getItem(key)) : INITIAL_TABS }
    catch { return INITIAL_TABS }
  }, [key])
  const [state, setState] = useState(() => ({ scope, tabs: saved }))
  const currentScope = useRef(scope)
  currentScope.current = scope
  // Never render a previous vault's document against a new workspace, even for one frame.
  const tabs = state.scope === scope ? state.tabs : saved
  useEffect(() => {
    if (!key) return
    try {
      sessionStorage.setItem(key, JSON.stringify(tabs.papers.map(({ path, notesOpen }) => ({ path, notesOpen }))))
    } catch { /* Session storage is optional. */ }
  }, [key, tabs.papers])
  const change = useCallback((update: (current: WorkspaceTabs) => WorkspaceTabs) => {
    if (currentScope.current !== scope) return
    setState(prev => ({ scope, tabs: update(prev.scope === scope ? prev.tabs : saved) }))
  }, [scope, saved])
  const openTarget = useCallback((kind: 'paper' | 'note', id: string) => {
    if (!id.trim()) return false
    change(current => openResource(current, kind, id))
    return true
  }, [change])
  return { tabs, change, openTarget }
}

type WorkspaceProps = ReturnType<typeof useReadingTabs> & ResearchSlots & {
  t: LibraryT
  activeSession: string
  byId: Map<string, PaperRow>
  vaultSwitcher: ReactNode
  children: ReactNode
  downloadPdf(path: string): Promise<void>
  openInChat(path: string): boolean
  notifyError(message: string): void
  ready: boolean
}

export function ResearchWorkspace({
  t, tabs, change, openTarget, renderSlot, panels, downloadPdf, activeSession, byId, vaultSwitcher, children, openInChat, notifyError, ready,
}: WorkspaceProps) {
  const hasReader = useSyncExternalStore(panels.subscribe, panels.reader)
  const hasNotes = useSyncExternalStore(panels.subscribe, panels.notes)
  const strip = useRef<HTMLDivElement>(null)
  const activePaper = tabs.papers.find(tab => tab.path === tabs.active)
  const select = (active: string) => change(current => ({ ...current, active }))
  const close = (path: string) => change(current => closePaper(current, path))
  const rememberNote = useCallback((notePath: string) => {
    change(current => current.notePath === notePath ? current : { ...current, notePath })
  }, [change])
  const title = (path: string) => byId.get(path)?.title || path.split('/').pop() || path
  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [tabs.active])

  return (
    <div className="agentero-workspace" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', overflow: 'hidden' }}>
      <div className="agentero-library agentero-surface research-tabs" style={{ paddingLeft: 'max(10px, var(--dsh-frame-leading-clearance, 0px))' }}>
        <div className="research-vault">{vaultSwitcher}</div>
        <div className="research-strip" ref={strip} role="navigation" aria-label={t('openDocuments')}>
          <button type="button" title={t('libraryRoot')} aria-label={t('libraryRoot')} aria-current={tabs.active === 'library' ? 'page' : undefined} onClick={() => select('library')}>
            <LibraryBig /><span>{t('libraryRoot')}</span>
          </button>
          <button type="button" title={hasNotes ? t('vaultNotes') : t('notesDisabled')} aria-label={t('vaultNotes')} disabled={!ready || !hasNotes} aria-current={tabs.active === 'notes' ? 'page' : undefined} onClick={() => select('notes')}>
            <NotebookPen /><span>{t('vaultNotes')}</span>
          </button>
          <div className="research-documents">
            {tabs.papers.map(tab => (
              <div className="research-document" key={tab.path}>
                <button type="button" title={title(tab.path)} aria-current={tabs.active === tab.path ? 'page' : undefined}
                  onClick={() => select(tab.path)} onAuxClick={event => { if (event.button === 1) close(tab.path) }}>
                  <FileText /><span className="truncate">{title(tab.path)}</span>
                </button>
                <button type="button" aria-label={t('closePaper', { title: title(tab.path) })} onClick={() => close(tab.path)}><X /></button>
              </div>
            ))}
          </div>
        </div>
        {activePaper && (
          <button type="button" className={controlButtonClass()} title={t('readWithChat')} aria-label={t('readWithChat')}
            onClick={() => { if (!openInChat(activePaper.target)) notifyError(t('pdfDisabled')) }}>
            <MessagesSquare className="size-4" />
          </button>
        )}
      </div>
      <div style={{ display: tabs.active === 'library' ? 'flex' : 'none', minHeight: 0, flex: 1, flexDirection: 'column' }}>
        {children}
      </div>
      {tabs.active === 'notes' && (
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
          {!hasNotes ? <p role="status">{t('notesDisabled')}</p> : renderSlot('agentero.workspace.notes', { activeSession, openTarget, notePath: tabs.notePath, rememberNote })}
        </div>
      )}
      {activePaper && (
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }} key={activePaper.path}>
          {!hasReader ? <p role="status">{t('pdfDisabled')}</p> : renderSlot('agentero.workspace.reader', {
            downloadPdf: () => downloadPdf(activePaper.path),
            activeSession, openTarget, target: activePaper.target, notePath: activePaper.notePath,
            onJumpHandled: () => change(current => ({
              ...current, papers: current.papers.map(item => item === activePaper ? { ...item, target: item.path } : item),
            })),
            notesOpen: activePaper.notesOpen,
            onNotesOpen: notesOpen => change(current => ({
              ...current, papers: current.papers.map(item => item.path === activePaper.path ? { ...item, notesOpen } : item),
            })),
          })}
        </div>
      )}
    </div>
  )
}
