import { Check, ChevronDown, FolderGit2, HardDrive } from 'lucide-react'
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
  onSelectVault?: (input: { path?: string, followWorkspace?: boolean }) => void | Promise<void>
}

const menuItem =
  'flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-highlighted:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50'

/** Workspace/Vault badge that opens a dropdown listing all CLI-readable vaults when interactive. */
export function VaultSwitcher({
  t,
  vault,
  workspaceCwd,
  busy = false,
  compact = false,
  onSelectVault,
}: VaultSwitcherProps): ReactNode {
  if (vault === null) return null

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
  const workspaceDir = (vault.workspacePath ?? workspaceCwd).trim()

  const badgeClassName = cn(
    controlReset,
    'inline-flex h-6 shrink-0 items-center gap-1 rounded-md border text-xs transition-colors',
    compact ? 'max-w-[9.5rem] px-1.5' : 'max-w-[14rem] px-2',
    isFollowingWorkspace && hasActiveVault
      ? 'border-primary/25 bg-primary/8 text-foreground'
      : 'border-border/60 bg-muted/40 text-muted-foreground',
    onSelectVault !== undefined && 'cursor-pointer hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-muted/70 data-[state=open]:text-foreground',
  )

  const icon = isFollowingWorkspace && hasActiveVault
    ? <FolderGit2 className='size-3.5 shrink-0 text-primary' aria-hidden />
    : <HardDrive className='size-3.5 shrink-0 text-muted-foreground' aria-hidden />

  if (onSelectVault === undefined) {
    if (!hasActiveVault || rawName === '') return null
    return (
      <span
        data-library-workspace-badge
        data-workspace-source={isFollowingWorkspace ? 'workspace' : 'configured'}
        title={tooltip}
        aria-label={t('workspaceBadgeLabel', { name: displayName })}
        className={badgeClassName}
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
          className={badgeClassName}
        >
          {icon}
          <span className='truncate font-medium'>{displayName}</span>
          <ChevronDown className='size-3 shrink-0 opacity-60' aria-hidden />
        </button>
      </DropdownMenu.Trigger>
      <LibraryMenuContent align='start' className='max-h-80 w-72 overflow-y-auto'>
        {workspaceDir !== '' ? (
          <>
            <DropdownMenu.Item
              className={menuItem}
              disabled={busy}
              onSelect={() => { void onSelectVault({ followWorkspace: true }) }}
            >
              {vault.source === 'workspace' && vault.followWorkspace !== false
                ? <Check className='size-3.5 shrink-0 text-primary' aria-hidden />
                : <FolderGit2 className='size-3.5 shrink-0 text-muted-foreground' aria-hidden />}
              <span className='min-w-0 flex-1'>
                <span className='block truncate font-medium text-foreground'>{t('vaultFollowWorkspace')}</span>
                <span className='block truncate font-mono text-[11px] text-muted-foreground' title={workspaceDir}>
                  {workspaceDir}
                </span>
              </span>
            </DropdownMenu.Item>
            <DropdownMenu.Separator className='my-1 h-px bg-border' />
          </>
        ) : null}
        <DropdownMenu.Label className='px-2 py-1 text-[11px] font-medium text-muted-foreground'>
          {t('vaultListHeader', { count: vaults.length })}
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
                  ? <Check className='size-3.5 shrink-0 text-primary' aria-hidden />
                  : <span className='size-3.5 shrink-0' aria-hidden />}
                <span className='min-w-0 flex-1'>
                  <span className='block truncate font-medium text-foreground'>{item.name}</span>
                  <span className='block truncate font-mono text-[11px] text-muted-foreground' title={item.path}>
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
