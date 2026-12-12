export interface NoteListItem {
  path: string
  title: string
}

export interface NotesListing {
  notes: NoteListItem[]
  /** Folders under `notes/`, including empty ones (newer hosts only). */
  folders: string[]
}

export interface NoteFile {
  path: string
  text: string
}

/** One Markdown note inside a paper folder. */
export interface PaperNoteItem {
  path: string
  /** File name, e.g. `NOTES.md`. */
  name: string
  title: string
  /** The paper's canonical `NOTES.md`. */
  isDefault: boolean
}

export interface NotesFace {
  loadNotes(): Promise<NotesListing>
  readNote(path: string): Promise<NoteFile>
  writeNote(path: string, text: string): Promise<{ path: string }>
  /** Create a note; rejects with `exists` when the path is taken. */
  createNote(path: string, text?: string): Promise<{ path: string }>
  createFolder(path: string): Promise<{ path: string }>
  renameNote(from: string, to: string): Promise<{ path: string }>
  deleteNote(path: string): Promise<void>
  /** Notes in one paper folder; `undefined` when the host cannot list them. */
  listPaperNotes(paperPath: string): Promise<PaperNoteItem[] | undefined>
}

/** Bound to the sidebar's own session. */
export interface NotesChat {
  sendToChat(text: string): Promise<void>
}
