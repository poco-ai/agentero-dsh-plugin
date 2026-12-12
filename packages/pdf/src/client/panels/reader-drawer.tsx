import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { BookMarked, ImageIcon, MessageSquareText, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '../button'
import { cn } from '../cn'

type PdfT = PropsLocale<'agentero.pdf'>['t']

export type ReaderDrawerTab = 'figures' | 'references' | 'annotations'

export function ReaderSideDrawer({
  activeTab,
  onSelectTab,
  onClose,
  marksCount,
  referencesCount,
  children,
  t,
}: {
  activeTab: ReaderDrawerTab
  onSelectTab: (tab: ReaderDrawerTab) => void
  onClose: () => void
  marksCount: number
  referencesCount: number
  children: ReactNode
  t: PdfT
}): ReactNode {
  const tabs: { id: ReaderDrawerTab, label: string, icon: typeof ImageIcon, badge?: number }[] = [
    { id: 'figures', label: t('drawerFigures'), icon: ImageIcon },
    { id: 'references', label: t('drawerReferences'), icon: BookMarked, ...(referencesCount > 0 ? { badge: referencesCount } : {}) },
    { id: 'annotations', label: t('drawerAnnotations'), icon: MessageSquareText, ...(marksCount > 0 ? { badge: marksCount } : {}) },
  ]

  return (
    <aside
      data-reader-side-drawer={activeTab}
      aria-label={t(activeTab === 'figures' ? 'drawerFigures' : activeTab === 'references' ? 'drawerReferences' : 'drawerAnnotations')}
      className="flex h-1/2 min-h-0 min-w-0 flex-col border-t border-border bg-background @min-[700px]/pdf:h-auto @min-[700px]/pdf:w-80 @min-[700px]/pdf:border-t-0 @min-[700px]/pdf:border-l"
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-border/80 px-2">
        <div className="flex min-w-0 items-center gap-0.5" role="tablist">
          {tabs.map((tab) => {
            const Icon = tab.icon
            const selected = activeTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-drawer-tab={tab.id}
                aria-selected={selected}
                onClick={() => onSelectTab(tab.id)}
                className={cn(
                  'inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium outline-none transition-colors',
                  selected
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{tab.label}</span>
                {tab.badge !== undefined ? (
                  <span className="rounded-full bg-background/80 px-1 text-[10px] tabular-nums text-muted-foreground">
                    {tab.badge}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={t('close')}
          onClick={onClose}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>
      {children}
    </aside>
  )
}
