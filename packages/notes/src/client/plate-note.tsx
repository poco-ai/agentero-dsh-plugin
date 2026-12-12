import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { ListStyleType, toggleList } from '@platejs/list'
import { insertTable } from '@platejs/table'
import {
  Bold,
  Code,
  Eye,
  FileCode2,
  Heading2,
  Italic,
  Link,
  List,
  ListOrdered,
  MessageSquarePlus,
  Quote,
  Radical,
  Search,
  Sigma,
  Strikethrough,
  Table,
} from 'lucide-react'
import { ElementApi, KEYS, NodeApi, type TElement, type TRange } from 'platejs'
import {
  Plate,
  PlateContent,
  useEditorRef,
  useEditorSelector,
  usePlateEditor,
  type PlateEditor,
} from 'platejs/react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { editorClassName, editorContainerClassName, editorContentClassName, editorTextStyle } from './editor-surface'
import {
  frontmatterInterior,
  joinNoteFrontmatter,
  parseFrontmatterProperties,
  splitNoteFrontmatter,
} from './frontmatter'
import { deserializeNoteMarkdown, serializeNoteMarkdown } from './markdown-kit'
import { messageOf, shown } from './messages'
import { noteFindPlugin, notePlugins } from './plate-kit'
import { plateDocumentText, textStats, type NoteStats } from './stats'
import { Toolbar, ToolbarButton } from './toolbar'
import { TooltipProvider } from './tooltip'

type NotesT = PropsLocale<'agentero.notes'>['t']

function findMatches(editor: PlateEditor, search: string): TRange[] {
  const query = search.trim().toLowerCase()
  if (query === '') return []
  const matches: TRange[] = []
  for (const [node, path] of editor.api.nodes({
    at: [],
    match: candidate => ElementApi.isElement(candidate) && editor.api.isBlock(candidate),
  })) {
    const block = node as TElement
    if (block.children.some(child => ElementApi.isElement(child) && editor.api.isBlock(child))) continue
    const texts = [...NodeApi.texts(block)]
    if (texts.length === 0) continue
    const bounds: { path: number[], start: number, end: number }[] = []
    let pos = 0
    for (const [text, relative] of texts) {
      bounds.push({ path: [...path, ...relative], start: pos, end: pos + text.text.length })
      pos += text.text.length
    }
    const content = texts.map(([text]) => text.text).join('').toLowerCase()
    let index = content.indexOf(query)
    while (index !== -1) {
      const end = index + query.length
      const pointAt = (offset: number) => {
        const segment = bounds.find(item => offset <= item.end) ?? bounds[bounds.length - 1]
        return { offset: offset - (segment?.start ?? 0), path: segment?.path ?? path }
      }
      matches.push({ anchor: pointAt(index), focus: pointAt(end) })
      index = content.indexOf(query, end)
    }
  }
  return matches
}

function formatChatContext(notePath: string | undefined, content: string, selection: boolean): string {
  const trimmed = content.trim()
  if (trimmed === '') return ''
  const label = notePath !== undefined && notePath !== '' ? `\`${notePath}\`` : 'note'
  return selection
    ? `From ${label}:\n\n> ${trimmed.replace(/\n/g, '\n> ')}`
    : `Note ${label}:\n\n\`\`\`markdown\n${trimmed}\n\`\`\``
}

export function PlateNote({
  markdown,
  notePath,
  placeholder,
  trailing,
  aside,
  onMarkdown,
  onSendToChat,
  t,
}: {
  markdown: string
  notePath?: string
  placeholder?: string
  trailing?: ReactNode
  aside?: ReactNode
  onMarkdown: (value: string) => void
  onSendToChat?: (text: string) => Promise<void>
  t: NotesT
}): ReactNode {
  const initialSplit = useMemo(() => splitNoteFrontmatter(markdown), [markdown])
  const [frontmatterRaw, setFrontmatterRaw] = useState(initialSplit.raw)
  const frontmatterRef = useRef(initialSplit.raw)
  frontmatterRef.current = frontmatterRaw

  const editor = usePlateEditor({
    plugins: notePlugins,
    value: next => deserializeNoteMarkdown(next, initialSplit.body),
  }, [])

  const baseline = useRef<string | null>(null)
  const latestRaw = useRef(markdown)
  const richDirty = useRef(false)

  const [mode, setMode] = useState<'rich' | 'source'>('rich')
  const [sourceText, setSourceText] = useState(markdown)
  const sourceInputRef = useRef<HTMLTextAreaElement>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [chatNotice, setChatNotice] = useState<{ kind: 'ok' | 'err', text: string } | undefined>(undefined)

  useEffect(() => {
    baseline.current = serializeNoteMarkdown(editor)
  }, [editor])

  useEffect(() => {
    if (chatNotice === undefined) return
    const timer = setTimeout(() => { setChatNotice(undefined) }, 2400)
    return () => { clearTimeout(timer) }
  }, [chatNotice])

  const enterSource = useCallback(() => {
    const full = richDirty.current
      ? joinNoteFrontmatter(frontmatterRef.current, serializeNoteMarkdown(editor))
      : latestRaw.current
    latestRaw.current = full
    setSourceText(full)
    setFindOpen(false)
    setMode('source')
  }, [editor])

  const exitSource = useCallback(() => {
    const nextSplit = splitNoteFrontmatter(sourceText)
    frontmatterRef.current = nextSplit.raw
    setFrontmatterRaw(nextSplit.raw)
    const nextValue = deserializeNoteMarkdown(editor, nextSplit.body)
    editor.tf.setValue(nextValue)
    baseline.current = serializeNoteMarkdown(editor, nextValue)
    latestRaw.current = sourceText
    richDirty.current = false
    setMode('rich')
  }, [editor, sourceText])

  const handleToggleMode = useCallback(() => {
    if (mode === 'rich') enterSource()
    else exitSource()
  }, [enterSource, exitSource, mode])

  const handleSendToChat = useCallback(async () => {
    if (onSendToChat === undefined) return
    let selected = ''
    if (mode === 'source') {
      const input = sourceInputRef.current
      if (input !== null && input.selectionStart !== input.selectionEnd) {
        selected = sourceText.slice(input.selectionStart, input.selectionEnd).trim()
      }
    } else if (editor.selection !== null) {
      selected = editor.api.string(editor.selection).trim()
    }
    const full = mode === 'source'
      ? sourceText
      : (richDirty.current ? joinNoteFrontmatter(frontmatterRef.current, serializeNoteMarkdown(editor)) : latestRaw.current)
    const payload = selected !== ''
      ? formatChatContext(notePath, selected, true)
      : formatChatContext(notePath, full, false)
    if (payload === '') return
    try {
      await onSendToChat(payload)
      setChatNotice({ kind: 'ok', text: t('sentToChat') })
    } catch (error) {
      setChatNotice({ kind: 'err', text: shown(messageOf(error), t('sendFailed'), t) })
    }
  }, [editor, mode, notePath, onSendToChat, sourceText, t])

  return (
    <Plate
      editor={editor}
      onChange={() => {
        if (mode !== 'rich' || baseline.current === null) return
        const next = serializeNoteMarkdown(editor)
        if (next === baseline.current) return
        baseline.current = next
        richDirty.current = true
        const joined = joinNoteFrontmatter(frontmatterRef.current, next)
        latestRaw.current = joined
        onMarkdown(joined)
      }}
    >
      <NoteSurface
        mode={mode}
        sourceText={sourceText}
        sourceInputRef={sourceInputRef}
        frontmatterRaw={frontmatterRaw}
        findOpen={findOpen}
        placeholder={placeholder}
        trailing={trailing}
        aside={aside}
        chatNotice={chatNotice}
        t={t}
        onFind={setFindOpen}
        onToggleMode={handleToggleMode}
        onEnterSource={enterSource}
        onSourceChange={(value) => {
          setSourceText(value)
          latestRaw.current = value
          onMarkdown(value)
        }}
        onSendToChat={onSendToChat === undefined ? undefined : () => { void handleSendToChat() }}
      />
    </Plate>
  )
}

function NoteSurface({
  mode,
  sourceText,
  sourceInputRef,
  frontmatterRaw,
  findOpen,
  placeholder,
  trailing,
  aside,
  chatNotice,
  t,
  onFind,
  onToggleMode,
  onEnterSource,
  onSourceChange,
  onSendToChat,
}: {
  mode: 'rich' | 'source'
  sourceText: string
  sourceInputRef: React.RefObject<HTMLTextAreaElement>
  frontmatterRaw: string
  findOpen: boolean
  placeholder?: string
  trailing?: ReactNode
  aside?: ReactNode
  chatNotice?: { kind: 'ok' | 'err', text: string }
  t: NotesT
  onFind: (open: boolean) => void
  onToggleMode: () => void
  onEnterSource: () => void
  onSourceChange: (next: string) => void
  onSendToChat?: () => void
}): ReactNode {
  return (
    <div className="@container/editor relative flex min-h-0 flex-1 flex-col" style={editorTextStyle}>
      <NoteFormatBar
        mode={mode}
        trailing={trailing}
        t={t}
        onFind={() => { onFind(true) }}
        onToggleMode={onToggleMode}
        onSendToChat={onSendToChat}
      />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {mode === 'rich' && findOpen ? <FindBar t={t} onClose={() => { onFind(false) }} /> : null}
          {mode === 'rich' ? (
            <>
              {frontmatterRaw !== '' ? (
                <FrontmatterBanner raw={frontmatterRaw} t={t} onEditInSource={onEnterSource} />
              ) : null}
              <PlateContent
                className={`${editorContainerClassName} ${editorClassName} ${editorContentClassName} min-h-0 flex-1 h-auto!`}
                placeholder={placeholder}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
                    event.preventDefault()
                    onFind(true)
                  }
                  if (event.key === 'Escape') onFind(false)
                }}
              />
            </>
          ) : (
            <textarea
              ref={sourceInputRef}
              aria-label={t('sourceLabel')}
              value={sourceText}
              placeholder={placeholder}
              spellCheck={false}
              onChange={(event) => { onSourceChange(event.target.value) }}
              className="min-h-0 w-full flex-1 resize-none overflow-y-auto bg-transparent px-4 pt-3 pb-12 font-mono text-foreground text-sm leading-relaxed outline-none"
            />
          )}
          <NoteStatusFooter mode={mode} sourceText={sourceText} chatNotice={chatNotice} t={t} />
        </div>
        {aside}
      </div>
    </div>
  )
}

function FrontmatterBanner({
  raw,
  t,
  onEditInSource,
}: {
  raw: string
  t: NotesT
  onEditInSource: () => void
}): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const interior = useMemo(() => frontmatterInterior(raw), [raw])
  const parsed = useMemo(() => parseFrontmatterProperties(interior), [interior])
  if (interior.trim() === '') return null
  const count = parsed.ok ? parsed.properties.length : interior.split('\n').filter(line => /^[^:\s#][^:]*:/.test(line)).length

  return (
    <div className="shrink-0 border-b border-border/70 bg-muted/25 px-3 py-1.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="inline-flex items-center gap-1.5 font-medium text-muted-foreground hover:text-foreground"
          onClick={() => { setExpanded(open => !open) }}
        >
          <span>{t('properties')}</span>
          {count > 0 ? <span className="rounded bg-muted px-1.5 py-0.2 text-[11px] tabular-nums">{count}</span> : null}
        </button>
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground hover:underline"
          onClick={onEditInSource}
        >
          {t('editInSource')}
        </button>
      </div>
      {expanded ? (
        parsed.ok && parsed.properties.length > 0 ? (
          <div className="mt-1.5 flex flex-col gap-1">
            {parsed.properties.map(prop => (
              <div key={prop.key} className="flex items-baseline gap-2">
                <span className="w-20 shrink-0 truncate font-mono text-[11px] text-muted-foreground">{prop.key}</span>
                <span className="min-w-0 flex-1 truncate text-foreground">
                  {prop.kind === 'list' ? prop.items.join(', ') : prop.value}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-muted-foreground">{interior}</pre>
        )
      ) : null}
    </div>
  )
}

function NoteStatusFooter({
  mode,
  sourceText,
  chatNotice,
  t,
}: {
  mode: 'rich' | 'source'
  sourceText: string
  chatNotice?: { kind: 'ok' | 'err', text: string }
  t: NotesT
}): ReactNode {
  const children = useEditorSelector(editor => editor.children, [])
  const [stats, setStats] = useState<NoteStats>(() => textStats(
    mode === 'source' ? splitNoteFrontmatter(sourceText).body : plateDocumentText(children),
  ))

  useEffect(() => {
    const timer = setTimeout(() => {
      const nextText = mode === 'source'
        ? splitNoteFrontmatter(sourceText).body
        : plateDocumentText(children)
      const next = textStats(nextText)
      setStats(prev => prev.words === next.words && prev.chars === next.chars ? prev : next)
    }, 180)
    return () => { clearTimeout(timer) }
  }, [children, mode, sourceText])

  return (
    <div
      role="status"
      className="flex h-6 shrink-0 select-none items-center justify-between gap-2 border-t border-border bg-background/90 px-3 text-muted-foreground text-xs tabular-nums"
    >
      <div className="min-w-0 truncate">
        {chatNotice !== undefined ? (
          <span className={chatNotice.kind === 'err' ? 'text-destructive' : 'text-foreground'}>{chatNotice.text}</span>
        ) : mode === 'source' ? (
          <span>{t('sourceLabel')}</span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span>{`${stats.words} ${t('words')}`}</span>
        <span aria-hidden className="h-3 w-px bg-border" />
        <span>{`${stats.chars} ${t('characters')}`}</span>
      </div>
    </div>
  )
}

function NoteFormatBar({
  mode,
  trailing,
  t,
  onFind,
  onToggleMode,
  onSendToChat,
}: {
  mode: 'rich' | 'source'
  trailing?: ReactNode
  t: NotesT
  onFind: () => void
  onToggleMode: () => void
  onSendToChat?: () => void
}): ReactNode {
  const editor = useEditorRef()
  const run = (apply: () => void): void => {
    editor.tf.focus()
    apply()
  }
  const rich = mode === 'rich'

  return (
    <div className="flex shrink-0 items-center border-b border-border bg-background">
      <TooltipProvider>
        <Toolbar className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5 px-1 py-0.5">
          {rich ? (
            <>
              <FormatButton label={t('bold')} onClick={() => { run(() => { editor.tf.toggleMark(KEYS.bold) }) }}>
                <Bold />
              </FormatButton>
              <FormatButton label={t('italic')} onClick={() => { run(() => { editor.tf.toggleMark(KEYS.italic) }) }}>
                <Italic />
              </FormatButton>
              <FormatButton label={t('strike')} onClick={() => { run(() => { editor.tf.toggleMark(KEYS.strikethrough) }) }}>
                <Strikethrough />
              </FormatButton>
              <FormatButton label={t('code')} onClick={() => { run(() => { editor.tf.toggleMark(KEYS.code) }) }}>
                <Code />
              </FormatButton>
              <BarGap />
              <FormatButton label={t('heading')} onClick={() => { run(() => { editor.tf.toggleBlock(KEYS.h2) }) }}>
                <Heading2 />
              </FormatButton>
              <FormatButton label={t('bulletList')} onClick={() => { run(() => { toggleList(editor, { listStyleType: ListStyleType.Disc }) }) }}>
                <List />
              </FormatButton>
              <FormatButton label={t('numberedList')} onClick={() => { run(() => { toggleList(editor, { listStyleType: ListStyleType.Decimal }) }) }}>
                <ListOrdered />
              </FormatButton>
              <FormatButton label={t('quote')} onClick={() => { run(() => { editor.tf.toggleBlock(KEYS.blockquote) }) }}>
                <Quote />
              </FormatButton>
              <BarGap />
              <FormatButton label={t('link')} onClick={() => { run(() => { insertLink(editor) }) }}>
                <Link />
              </FormatButton>
              <FormatButton label={t('table')} onClick={() => { run(() => { insertTable(editor, { rowCount: 3, colCount: 3 }) }) }}>
                <Table />
              </FormatButton>
              <FormatButton label={t('inlineEquation')} onClick={() => {
                run(() => {
                  editor.tf.insertNodes({
                    type: KEYS.inlineEquation,
                    texExpression: 'x_i',
                    children: [{ text: '' }],
                  })
                })
              }}>
                <Sigma />
              </FormatButton>
              <FormatButton label={t('equation')} onClick={() => {
                run(() => {
                  editor.tf.insertNodes({
                    type: KEYS.equation,
                    texExpression: 'E = mc^2',
                    children: [{ text: '' }],
                  })
                })
              }}>
                <Radical />
              </FormatButton>
              <BarGap />
              <FormatButton label={t('find')} onClick={onFind}>
                <Search />
              </FormatButton>
            </>
          ) : null}
          <FormatButton label={rich ? t('sourceMode') : t('richMode')} active={!rich} onClick={onToggleMode}>
            {rich ? <FileCode2 /> : <Eye />}
          </FormatButton>
          {onSendToChat !== undefined ? (
            <FormatButton label={t('sendToChat')} onClick={onSendToChat}>
              <MessageSquarePlus />
            </FormatButton>
          ) : null}
        </Toolbar>
      </TooltipProvider>
      {trailing === undefined ? null : <div className="shrink-0 pe-1">{trailing}</div>}
    </div>
  )
}

function BarGap(): ReactNode {
  return <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />
}

function FormatButton({
  label,
  active = false,
  onClick,
  children,
}: {
  label: string
  active?: boolean
  onClick: () => void
  children: ReactNode
}): ReactNode {
  return (
    <ToolbarButton
      tooltip={label}
      aria-label={label}
      aria-pressed={active || undefined}
      className={active ? 'bg-accent text-accent-foreground' : undefined}
      onMouseDown={(event) => { event.preventDefault() }}
      onClick={onClick}
    >
      {children}
    </ToolbarButton>
  )
}

function insertLink(editor: PlateEditor): void {
  const selected = editor.api.string(editor.selection ?? undefined).trim()
  const url = window.prompt('https://', selected.startsWith('http') ? selected : 'https://')
  if (url === null || url.trim() === '') return
  editor.tf.insertNodes({
    type: KEYS.a,
    url: url.trim(),
    children: [{ text: selected === '' ? url.trim() : selected }],
  })
}

function FindBar({ t, onClose }: { t: NotesT, onClose: () => void }): ReactNode {
  const editor = useEditorRef()
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [index, setIndex] = useState(0)
  const matches = findMatches(editor, query)
  const current = matches.length === 0 ? -1 : index % matches.length

  useEffect(() => {
    editor.setOption(noteFindPlugin, 'search', query.trim())
    editor.api.redecorate()
    return () => {
      editor.setOption(noteFindPlugin, 'search', '')
      editor.api.redecorate()
    }
  }, [editor, query])

  const go = (target: number): void => {
    if (matches.length === 0) return
    const next = (target + matches.length) % matches.length
    const range = matches[next]
    if (range === undefined) return
    setIndex(next)
    editor.tf.select(range)
    const node = editor.api.node(range.anchor)?.[0]
    if (node !== undefined) editor.api.toDOMNode(node)?.scrollIntoView({ block: 'nearest' })
  }

  const replaceCurrent = (): void => {
    const range = matches[current]
    if (range === undefined) return
    editor.tf.select(range)
    editor.tf.insertText(replacement)
    setIndex(current)
  }

  const replaceAll = (): void => {
    editor.tf.withoutNormalizing(() => {
      for (const range of [...matches].reverse()) editor.tf.insertText(replacement, { at: range })
    })
  }

  useEffect(() => {
    document.querySelector<HTMLInputElement>('[data-note-find]')?.focus()
  }, [])

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border bg-background px-2 py-1">
      <input
        data-note-find
        value={query}
        aria-label={t('find')}
        placeholder={t('find')}
        className="h-7 w-28 rounded-md border border-border bg-transparent px-2 text-sm outline-none"
        onChange={(event) => {
          setQuery(event.target.value)
          setIndex(0)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            go(event.shiftKey ? current - 1 : current + 1)
          }
        }}
      />
      <span className="text-muted-foreground text-xs">{matches.length === 0 ? '0' : `${current + 1}/${matches.length}`}</span>
      <TextButton label={t('findPrevious')} onClick={() => { go(current - 1) }} />
      <TextButton label={t('findNext')} onClick={() => { go(current + 1) }} />
      <input
        value={replacement}
        aria-label={t('replace')}
        placeholder={t('replace')}
        className="h-7 w-28 rounded-md border border-border bg-transparent px-2 text-sm outline-none"
        onChange={(event) => { setReplacement(event.target.value) }}
      />
      <TextButton label={t('replaceOne')} onClick={replaceCurrent} />
      <TextButton label={t('replaceAll')} onClick={replaceAll} />
    </div>
  )
}

function TextButton({ label, onClick }: { label: string, onClick: () => void }): ReactNode {
  return (
    <button type="button" className="h-7 rounded-md border-0 bg-transparent px-1.5 text-muted-foreground text-xs shadow-none hover:bg-muted hover:text-foreground" onMouseDown={(event) => { event.preventDefault() }} onClick={onClick}>
      {label}
    </button>
  )
}
