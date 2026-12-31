import { BookOpen, Copy, MessageSquareText, NotebookPen, X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useState } from 'react'
import { comparisonFields, comparisonMarkdown } from './comparison'
import { chatContextText, type LibraryT, type PaperRow } from './papers'
import type { RowActions } from './library-paper-row'

export function PaperComparison({ t, papers, actions, copyText, onClose }: {
  t: LibraryT
  papers: PaperRow[]
  actions: RowActions
  copyText(text: string): Promise<void>
  onClose(): void
}) {
  const [notice, setNotice] = useState('')
  const copy = async (value: string) => {
    try {
      await copyText(value)
      setNotice(t('copied', { count: papers.length }))
    } catch { setNotice(t('copyFailed')) }
  }
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="agentero-library fixed inset-0 z-50 bg-black/30 backdrop-blur-[1px]" />
        <Dialog.Content className="agentero-library agentero-surface paper-comparison fixed top-1/2 left-1/2 z-50 flex max-h-[85dvh] w-[min(70rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl outline-none"
          style={{ height: 'auto' }}>
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <Dialog.Title className="m-0 text-base font-semibold">{t('comparePapers')}</Dialog.Title>
            <Dialog.Description className="m-0 mr-auto text-xs text-muted-foreground">{t('selectedCount', { count: papers.length })}</Dialog.Description>
            <Dialog.Close aria-label={t('close')}><X /></Dialog.Close>
          </div>
          <div className="min-h-0 overflow-auto">
            <table>
              <thead>
                <tr>
                  <th scope="col">{t('colTitle')}</th>
                  {papers.map(paper => (
                    <th key={paper.openId} scope="col">
                      {paper.title || paper.openId}
                      <div className="mt-2 flex flex-wrap gap-1">
                        <button type="button" onClick={() => { onClose(); actions.onOpen(paper.openId) }}>
                          <BookOpen />{t('openPaper')}
                        </button>
                        <button type="button" onClick={() => { onClose(); actions.onOpenNotes(paper) }}>
                          <NotebookPen />{t('openNotes')}
                        </button>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {comparisonFields(papers, t).map(field => (
                  <tr key={field.label}>
                    <th scope="row">{field.label}</th>
                    {field.values.map((value, i) => <td key={papers[i]!.openId}>{value || '—'}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
            <button type="button" onClick={() => void copy(comparisonMarkdown(papers, t))}><Copy />{t('copyComparison')}</button>
            <button type="button" onClick={() => void copy(chatContextText(papers) + '\n\n' + t('comparePrompt'))}>
              <MessageSquareText />{t('copyPrompt')}
            </button>
            <span role="status" className="text-xs text-muted-foreground">{notice}</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
