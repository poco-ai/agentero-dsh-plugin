import type {} from '@deepseek-ai/dsh-client-ui-slots'

export type AppendExcerpt = (quote: string, paper: string, page: number) => void
export type RegisterExcerpt = (append: AppendExcerpt) => () => void

/** Main is a root slot. A vault can be browsed even with no active DSH conversation. */
interface WorkspaceOwner {
  activeSession: string
  openTarget(kind: 'paper' | 'note', id: string): boolean
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'agentero.workspace.reader': {
      kind: 'single'
      scope: 'root'
      owner: WorkspaceOwner & {
        target: string
        onJumpHandled(): void
        downloadPdf(): Promise<void>
        notePath?: string
        notesOpen: boolean
        onNotesOpen(open: boolean): void
      }
    }
    'agentero.workspace.notes': {
      kind: 'single'
      scope: 'root'
      owner: WorkspaceOwner & { notePath?: string, rememberNote(path: string): void }
    }
    'agentero.workspace.paper-notes': {
      kind: 'single'
      scope: 'root'
      owner: WorkspaceOwner & { paperPath: string, notePath?: string, registerExcerpt: RegisterExcerpt }
    }
  }
}
