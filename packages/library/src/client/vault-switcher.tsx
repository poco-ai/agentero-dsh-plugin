import { Check, ChevronDown, ChevronsUpDown, FolderGit2, HardDrive } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import type { ReactNode } from 'react'
import { LibraryMenuContent } from './library-controls'
import { vaultDisplayName, type LibraryT, type VaultInfo } from './papers'
import { cn, controlReset } from './utils'

type VaultSwitcherProps = {
  t: LibraryT
  vault: VaultInfo | null
  workspaceCwd: string
  busy?: boolean
  compact?: boolean
  variant?: 'title' | 'compact'
  onSelectVault?: (input: { path?: string, followWorkspace?: boolean }) => void | Promise<void>
}

const menuItem =
  'flex cursor-default select-none items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs outline-none data-highlighted:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50'

/** Workspace/Vault badge or page-header title trigger that opens a dropdown listing all CLI-readable vaults. */
export function VaultSwitcher({
  t,
  vault,
  workspaceCwd,
  busy = false,
  compact = false,
  variant = 'compact',
  onSelectVault,
}: VaultSwitcherProps): ReactNode {
  if (vault === null) {
    if (variant !== 'title') return null
    return (
      <span
        data-library-workspace-badge
        className='inline-flex h-7 max-w-[18rem] shrink-0 items-center gap-1 rounded-md px-1.5 text-sm font-medium text-foreground'
      >
        <span className='truncate'>{t('title')}</span>
      </span>
    )
  }

  const vaults = (vault.availableVaults && vault.availableVaults.length > 0)
    ? vault.availableVaults
    : vault.recentVaults
  const hasActiveVault = vault.path !== ''
  const rawName = vaultDisplayName(vault, workspaceCwd)
  const displayName = hasActiveVault && rawName !== '' ? rawName : t('vaultSelectPlaceholder')
  const isFollowingWorkspace = vault.source === 'workspace'
    || (vault.source !== 'configured' && vault.followWorkspace !== false && workspaceCwd !== '')
  const tooltip = hasActiveVault
    ? t(isFollowingWorkspace ? 'workspaceFollowing' : 'workspaceConfigured', { path: vault.path })
    : t('vaultSwitcherLabel')

  const isTitle = variant === 'title'
  const triggerClassName = isTitle
    ? cn(
        controlReset,
        'inline-flex h-7 max-w-[18rem] shrink-0 items-center gap-1 rounded-md px-1.5 text-sm font-medium text-foreground transition-colors',
        onSelectVault !== undefined && 'cursor-pointer hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-muted/70',
      )
    : cn(
        controlReset,
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-md border text-xs transition-colors',
        compact ? 'max-w-[9.5rem] px-1.5' : 'max-w-[14rem] px-2',
        isFollowingWorkspace && hasActiveVault
          ? 'border-primary/25 bg-primary/8 text-foreground'
          : 'border-border/60 bg-muted/40 text-muted-foreground',
        onSelectVault !== undefined && 'cursor-pointer hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-muted/70 data-[state=open]:text-foreground',
      )

  const icon = isTitle
    ? null
    : isFollowingWorkspace && hasActiveVault
      ? <FolderGit2 className='size-3.5 shrink-0 text-primary' aria-hidden />
      : <HardDrive className='size-3.5 shrink-0 text-muted-foreground' aria-hidden />

  if (onSelectVault === undefined) {
    if (!isTitle && (!hasActiveVault || rawName === '')) return null
    return (
      <span
        data-library-workspace-badge
        data-workspace-source={isFollowingWorkspace ? 'workspace' : 'configured'}
        title={tooltip}
        aria-label={t('workspaceBadgeLabel', { name: displayName })}
        className={triggerClassName}
      >
        {icon}
        <span className='truncate font-medium'>{displayName}</span>
      </span>
    )
  }

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type='button'
          disabled={busy}
          data-library-workspace-badge
          data-library-vault-switcher
          data-workspace-source={isFollowingWorkspace ? 'workspace' : 'configured'}
          title={tooltip}
          aria-label={hasActiveVault ? t('workspaceBadgeLabel', { name: displayName }) : t('vaultSwitcherLabel')}
          className={triggerClassName}
        >
          {icon}
          <span className='truncate font-medium'>{displayName}</span>
          {isTitle
            ? <ChevronsUpDown className='size-3.5 shrink-0 text-muted-foreground/80' aria-hidden />
            : <ChevronDown className='size-3 shrink-0 opacity-60' aria-hidden />}
        </button>
      </DropdownMenu.Trigger>
      <LibraryMenuContent align='start' className='max-h-80 w-72 overflow-y-auto rounded-xl border-border/60 p-1.5 shadow-xl'>
        <DropdownMenu.Label className='px-2 py-1 text-xs font-medium text-muted-foreground'>
          {t('vaultRecentTitle')}
        </DropdownMenu.Label>
        {vaults.length === 0 ? (
          <div className='px-2 py-2 text-xs text-muted-foreground'>
            {t('vaultListEmpty')}
          </div>
        ) : (
          vaults.map((item) => {
            const active = item.path === vault.path
            return (
              <DropdownMenu.Item
                key={item.path}
                className={menuItem}
                disabled={busy}
                title={item.path}
                onSelect={() => { void onSelectVault({ path: item.path, followWorkspace: false }) }}
              >
                {active
                  ? <Check className='size-3.5 shrink-0 text-foreground' aria-hidden />
                  : <span className='size-3.5 shrink-0' aria-hidden />}
                <span className='min-w-0 flex-1'>
                  <span className='block truncate text-sm font-normal text-foreground'>{item.name}</span>
                  <span className='block truncate text-xs text-muted-foreground' title={item.path}>
                    {item.path}
                  </span>
                </span>
              </DropdownMenu.Item>
            )
          })
        )}
      </LibraryMenuContent>
    </DropdownMenu.Root>
  )
}
