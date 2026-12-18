import { createHash } from 'node:crypto'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface VaultSettings {
  vault: string
  recentVaults: string[]
  followWorkspace?: boolean
}

export type VaultSource = 'workspace' | 'configured' | 'none'

export type VaultEntrySource = 'workspace' | 'cli' | 'usage' | 'sync' | 'recent'

export interface VaultEntry {
  path: string
  name: string
  source?: VaultEntrySource
}

export interface VaultInfo {
  path: string
  name: string
  scope: string
  source: VaultSource
  configuredPath: string
  workspacePath: string
  workspaceName: string
  canInitWorkspace: boolean
  followWorkspace: boolean
  workspaceInitError?: string
  recentVaults: { path: string, name: string }[]
  availableVaults: VaultEntry[]
  canPick: boolean
}

function pathKey(value: string): string {
  const normalized = path.normalize(value)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** Source identity, not an authorization token. Old pages must never address a newly selected vault. */
export function vaultScope(vault: string): string {
  return createHash('sha256').update(vault === '' ? '' : pathKey(path.resolve(vault))).digest('hex')
}

export function decodeWorkspaceHeader(raw: string | readonly string[] | null | undefined): string {
  const first = Array.isArray(raw) ? raw[0] : raw
  if (typeof first !== 'string') return ''
  const trimmed = first.trim()
  if (trimmed === '') return ''
  try {
    return decodeURIComponent(trimmed).trim()
  } catch {
    return trimmed
  }
}

export function vaultInfo(
  settings: VaultSettings,
  canPick: boolean,
  extra: {
    resolvedVault?: string
    source?: VaultSource
    configuredPath?: string
    workspacePath?: string
    canInitWorkspace?: boolean
    workspaceInitError?: string
    availableVaults?: VaultEntry[]
  } = {},
): VaultInfo {
  const activeVault = extra.resolvedVault !== undefined ? extra.resolvedVault : settings.vault
  const followWorkspace = settings.followWorkspace !== false
  const source: VaultSource = extra.source
    ?? (activeVault !== '' ? 'configured' : 'none')
  const configuredPath = extra.configuredPath ?? settings.vault
  const workspacePath = extra.workspacePath ?? ''
  const seen = new Set<string>()
  const candidates = [activeVault, configuredPath, settings.vault, ...settings.recentVaults]
  const recentVaults = candidates
    .filter((value) => {
      if (value === '' || seen.has(pathKey(value))) return false
      seen.add(pathKey(value))
      return true
    })
    .slice(0, 8)
    .map(value => ({ path: value, name: path.basename(path.normalize(value)) || value }))
  const initError = typeof extra.workspaceInitError === 'string' && extra.workspaceInitError.trim() !== ''
    ? extra.workspaceInitError.trim()
    : undefined
  return {
    path: activeVault,
    name: activeVault === '' ? '' : path.basename(path.normalize(activeVault)) || activeVault,
    scope: vaultScope(activeVault),
    source,
    configuredPath,
    workspacePath,
    workspaceName: workspacePath === '' ? '' : path.basename(path.normalize(workspacePath)) || workspacePath,
    canInitWorkspace: extra.canInitWorkspace ?? (activeVault === '' && workspacePath !== ''),
    followWorkspace,
    ...(initError !== undefined ? { workspaceInitError: initError } : {}),
    recentVaults,
    availableVaults: extra.availableVaults ?? recentVaults,
    canPick,
  }
}

async function isType(filename: string, kind: 'file' | 'directory'): Promise<boolean> {
  try {
    const entry = await stat(filename)
    return kind === 'file' ? entry.isFile() : entry.isDirectory()
  } catch {
    return false
  }
}

async function isDirectoryEmpty(dir: string): Promise<boolean> {
  try {
    const entries = await readdir(dir)
    return entries.length === 0
  } catch {
    return false
  }
}

export async function isExistingVaultRoot(root: string): Promise<boolean> {
  if (!await isType(root, 'directory')) return false
  if (await isType(path.join(root, '.agentero', 'catalog.sqlite'), 'file')) return true
  const markers = await Promise.all(['.agentero', 'papers', 'notes'].map(name => isType(path.join(root, name), 'directory')))
  return markers.every(Boolean)
}

function isValidAbsoluteInput(value: string): boolean {
  if (value === '' || /[\u0000-\u001f]/.test(value) || !path.isAbsolute(value)) return false
  if (process.platform === 'win32' && path.parse(value).root.length < 3) return false
  return true
}

/** Match Agentero CLI's existing-vault markers; selection never initializes a directory. */
export async function validateVault(input: string): Promise<string> {
  const value = input.trim()
  if (!isValidAbsoluteInput(value)) throw new Error('invalid vault')
  let root: string
  try { root = await realpath(value) } catch { throw new Error('invalid vault') }
  if (await isExistingVaultRoot(root)) return root
  throw new Error('invalid vault')
}

/**
 * Walk `realDir` and its ancestor directories up to the filesystem root,
 * returning the nearest enclosing Agentero Vault root if one already exists.
 */
export async function findEnclosingVault(realDir: string): Promise<string | null> {
  let current = realDir
  for (;;) {
    if (await isExistingVaultRoot(current)) return current
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
}

export interface WorkspaceVaultResolution {
  path: string
  source: VaultSource
  workspacePath: string
  workspaceInitError?: string
}

function conciseInitError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const firstLine = raw.split(/\r?\n/).map(line => line.trim()).find(line => line !== '') ?? ''
  if (firstLine === '') return 'failed to initialize workspace vault'
  return firstLine.length > 240 ? `${firstLine.slice(0, 237)}...` : firstLine
}

export interface WorkspaceVaultResolverOptions {
  /** Initializes a plain empty workspace directory via `agentero vault create <dir>`. */
  initVault: (realDir: string) => Promise<string>
  /** Optional lookup of the most recently active DSH session's `cwd`. */
  getActiveSessionCwd?: () => Promise<string | undefined>
  /** Optional fallback vault lookup (e.g. most recent CLI-readable vault) when workspace is not a vault. */
  getFallbackVault?: () => Promise<string | undefined>
}

export interface WorkspaceVaultResolver {
  resolve(settings: VaultSettings, requestWorkspace?: string): Promise<WorkspaceVaultResolution>
}

/**
 * Create a cached, concurrency-safe workspace-to-vault resolver.
 * Concurrent initial requests for the same uninitialized workspace share one
 * in-flight `agentero vault create <cwd>` call.
 */
export function createWorkspaceVaultResolver(options: WorkspaceVaultResolverOptions): WorkspaceVaultResolver {
  const inFlight = new Map<string, Promise<string>>()
  const cachedByRealCwd = new Map<string, string>()

  const resolveOrInitWorkspaceDir = async (rawDir: string): Promise<{ vaultRoot: string, realCwd: string } | null> => {
    const trimmed = rawDir.trim()
    if (!isValidAbsoluteInput(trimmed)) return null
    let realCwd: string
    try {
      realCwd = await realpath(trimmed)
    } catch {
      return null
    }
    if (!await isType(realCwd, 'directory')) return null

    const key = pathKey(realCwd)
    const cached = cachedByRealCwd.get(key)
    if (cached !== undefined && await isExistingVaultRoot(cached)) {
      return { vaultRoot: cached, realCwd }
    }

    const existing = await findEnclosingVault(realCwd)
    if (existing !== null) {
      cachedByRealCwd.set(key, existing)
      return { vaultRoot: existing, realCwd }
    }

    // Do not auto-initialize a non-empty non-vault workspace (such as a code repository).
    if (!await isDirectoryEmpty(realCwd)) {
      return null
    }

    let pending = inFlight.get(key)
    if (pending === undefined) {
      pending = (async () => {
        const recheck = await findEnclosingVault(realCwd)
        if (recheck !== null) return recheck
        const created = await options.initVault(realCwd)
        const target = created.trim() !== '' ? created.trim() : realCwd
        const validated = await validateVault(target)
        cachedByRealCwd.set(key, validated)
        return validated
      })().finally(() => {
        inFlight.delete(key)
      })
      inFlight.set(key, pending)
    }

    const vaultRoot = await pending
    return { vaultRoot, realCwd }
  }

  return {
    async resolve(settings: VaultSettings, requestWorkspace = ''): Promise<WorkspaceVaultResolution> {
      const followWorkspace = settings.followWorkspace !== false
      const reqWs = requestWorkspace.trim()

      // 1. Follow explicit request workspace (`x-agentero-workspace` or `?workspace=`) when enabled.
      if (followWorkspace && reqWs !== '') {
        try {
          const resolved = await resolveOrInitWorkspaceDir(reqWs)
          if (resolved !== null) {
            return {
              path: resolved.vaultRoot,
              source: 'workspace',
              workspacePath: resolved.realCwd,
            }
          }
        } catch (error: unknown) {
          // If CLI binary is not installed yet, fall through cleanly to configured vault or none.
          const workspaceInitError = conciseInitError(error)
          if (settings.vault !== '') {
            return { path: settings.vault, source: 'configured', workspacePath: reqWs, workspaceInitError }
          }
          return { path: '', source: 'none', workspacePath: reqWs, workspaceInitError }
        }
      }

      // 2. When no request workspace was supplied, follow the most recently active
      //    session's `cwd` from `sessionController?.list` before using the configured fallback.
      //    This keeps "follow workspace" the default even for requests that only carry a session id.
      if (followWorkspace && reqWs === '' && options.getActiveSessionCwd !== undefined) {
        const activeCwd = (await options.getActiveSessionCwd().catch(() => undefined))?.trim() ?? ''
        if (activeCwd !== '') {
          try {
            const resolved = await resolveOrInitWorkspaceDir(activeCwd)
            if (resolved !== null) {
              return {
                path: resolved.vaultRoot,
                source: 'workspace',
                workspacePath: resolved.realCwd,
              }
            }
          } catch (error: unknown) {
            const workspaceInitError = conciseInitError(error)
            if (settings.vault !== '') {
              return { path: settings.vault, source: 'configured', workspacePath: activeCwd, workspaceInitError }
            }
            return { path: '', source: 'none', workspacePath: activeCwd, workspaceInitError }
          }
        }
      }

      // 3. Fall back to the manually configured vault when no workspace vault is available
      //    (or when `followWorkspace` is disabled).
      if (settings.vault !== '') {
        return {
          path: settings.vault,
          source: 'configured',
          workspacePath: reqWs,
        }
      }

      // 4. When workspace following is enabled and no workspace/configured vault is set,
      //    fall back to the most recent CLI-readable vault (e.g. when the workspace is a code repo).
      if (followWorkspace && options.getFallbackVault !== undefined) {
        const discovered = (await options.getFallbackVault().catch(() => undefined))?.trim() ?? ''
        if (discovered !== '' && await isExistingVaultRoot(discovered)) {
          return {
            path: discovered,
            source: 'configured',
            workspacePath: reqWs,
          }
        }
      }

      return {
        path: '',
        source: 'none',
        workspacePath: reqWs,
      }
    },
  }
}

/** Canonicalize a session workspace directory when it exists on disk. */
export async function resolveWorkspaceDir(cwd: string | null | undefined): Promise<string> {
  const value = typeof cwd === 'string' ? cwd.trim() : ''
  if (!isValidAbsoluteInput(value)) return ''
  let resolved: string
  try { resolved = await realpath(value) } catch { return '' }
  return await isType(resolved, 'directory') ? resolved : ''
}

/** Locate an existing Agentero Vault at `cwd` or any of its parent directories. */
export async function findWorkspaceVault(cwd: string | null | undefined): Promise<string | null> {
  const realDir = await resolveWorkspaceDir(cwd)
  if (realDir === '') return null
  return findEnclosingVault(realDir)
}

/** Resolve effective `VaultInfo` for a workspace directory without mutating disk when no `resolver` is supplied. */
export async function resolveVaultForWorkspace(
  settings: VaultSettings,
  workspaceCwd: string | null | undefined,
  canPick: boolean,
  resolver?: WorkspaceVaultResolver,
): Promise<VaultInfo> {
  if (resolver !== undefined) {
    const resolved = await resolver.resolve(settings, workspaceCwd ?? '')
    return vaultInfo(settings, canPick, {
      resolvedVault: resolved.path,
      source: resolved.source,
      configuredPath: settings.vault,
      workspacePath: resolved.workspacePath,
      canInitWorkspace: resolved.path === '' && resolved.workspacePath !== '',
      ...(resolved.workspaceInitError !== undefined ? { workspaceInitError: resolved.workspaceInitError } : {}),
    })
  }
  const workspacePath = await resolveWorkspaceDir(workspaceCwd)
  const followWorkspace = settings.followWorkspace !== false
  if (followWorkspace && workspacePath !== '') {
    const existing = await findEnclosingVault(workspacePath)
    if (existing !== null) {
      return vaultInfo(settings, canPick, {
        resolvedVault: existing,
        source: 'workspace',
        configuredPath: settings.vault,
        workspacePath,
        canInitWorkspace: false,
      })
    }
  }
  if (settings.vault.trim() !== '') {
    let active = settings.vault.trim()
    try { active = await validateVault(active) } catch { /* preserve configured path */ }
    return vaultInfo(settings, canPick, {
      resolvedVault: active,
      source: 'configured',
      configuredPath: settings.vault,
      workspacePath,
      canInitWorkspace: workspacePath !== '',
    })
  }
  return vaultInfo(settings, canPick, {
    resolvedVault: '',
    source: 'none',
    configuredPath: '',
    workspacePath,
    canInitWorkspace: workspacePath !== '',
  })
}

/** Validate first and publish through DSH's durable config writer. Empty input clears the manual fallback vault. */
export async function selectVault(
  settings: VaultSettings,
  input: string,
  persist: (next: VaultSettings) => Promise<void>,
): Promise<VaultSettings> {
  const trimmed = input.trim()
  if (trimmed === '') {
    const cleared: VaultSettings = {
      vault: '',
      recentVaults: vaultInfo({ vault: '', recentVaults: [settings.vault, ...settings.recentVaults], followWorkspace: settings.followWorkspace }, false).recentVaults.map(item => item.path),
      ...(settings.followWorkspace !== undefined ? { followWorkspace: settings.followWorkspace } : {}),
    }
    await persist(cleared)
    return cleared
  }
  const vault = await validateVault(trimmed)
  const next: VaultSettings = {
    vault,
    recentVaults: vaultInfo({ vault, recentVaults: [settings.vault, ...settings.recentVaults], followWorkspace: settings.followWorkspace }, false).recentVaults.map(item => item.path),
    ...(settings.followWorkspace !== undefined ? { followWorkspace: settings.followWorkspace } : {}),
  }
  await persist(next)
  return next
}

function xdgDir(envVar: string, winFallbackEnv: string | undefined, winSubdir: string, unixSubdir: string): string {
  const fromEnv = process.env[envVar]?.trim() ?? ''
  if (fromEnv !== '') return fromEnv
  if (process.platform === 'win32') {
    const winBase = (winFallbackEnv !== undefined ? process.env[winFallbackEnv]?.trim() : '') || path.join(homedir(), 'AppData', winSubdir)
    return winBase
  }
  return path.join(homedir(), unixSubdir)
}

/** Mirror `agentero_core::paths::agentero_config_dir`. */
export function agenteroConfigDir(): string {
  return path.join(xdgDir('XDG_CONFIG_HOME', 'APPDATA', 'Roaming', '.config'), 'agentero')
}

/** Mirror `agentero_core::paths::agentero_data_dir`. */
export function agenteroDataDir(): string {
  return path.join(xdgDir('XDG_DATA_HOME', 'LOCALAPPDATA', 'Local', '.local/share'), 'agentero')
}

export interface DiscoverCliVaultsOptions {
  activeVault?: string
  workspaceVault?: string
  configuredVault?: string
  recentVaults?: readonly string[]
  cliVaults?: readonly { path: string, name?: string }[]
  envVault?: string
  configTomlPath?: string
  usageDbPath?: string
  syncJsonPath?: string
}

async function readConfigTomlVaultPaths(configTomlPath: string): Promise<string[]> {
  try {
    const raw = await readFile(configTomlPath, 'utf8')
    const out: string[] = []
    const defaultMatch = /^\s*default_vault\s*=\s*(?:"([^"]*)"|'([^']*)')/m.exec(raw)
    if (defaultMatch !== null) {
      const val = (defaultMatch[1] ?? defaultMatch[2] ?? '').trim()
      if (val !== '') out.push(val)
    }
    const listMatch = /^\s*known_vaults\s*=\s*\[([\s\S]*?)\]/m.exec(raw)
    if (listMatch !== null) {
      const body = listMatch[1] ?? ''
      const itemRe = /"((?:\\.|[^"\\])*)"|'([^']*)'/g
      let match: RegExpExecArray | null
      while ((match = itemRe.exec(body)) !== null) {
        const val = (match[1] !== undefined ? match[1].replace(/\\(["\\])/g, '$1') : (match[2] ?? '')).trim()
        if (val !== '') out.push(val)
      }
    }
    return out
  } catch {
    return []
  }
}

function readUsageVaultPaths(usageDbPath: string): string[] {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(usageDbPath, { readOnly: true })
    const rows = db.prepare('SELECT path FROM usage_vaults ORDER BY last_seen DESC').all() as Array<{ path?: unknown }>
    return rows
      .map(row => (typeof row.path === 'string' ? row.path.trim() : ''))
      .filter(value => value !== '')
  } catch {
    return []
  } finally {
    try {
      db?.close()
    } catch {
      // Ignore close errors on read-only handles.
    }
  }
}

async function readSyncVaultPaths(syncJsonPath: string): Promise<string[]> {
  try {
    const raw = await readFile(syncJsonPath, 'utf8')
    const parsed = JSON.parse(raw) as { vaults?: unknown } | null
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return []
    const vaults = parsed.vaults
    if (vaults === null || typeof vaults !== 'object' || Array.isArray(vaults)) return []
    return Object.keys(vaults).map(key => key.trim()).filter(key => key !== '')
  } catch {
    return []
  }
}

/**
 * Discover all local vaults readable by the Agentero CLI and desktop stores:
 * active/workspace/configured paths, `agentero vault list`, `AGENTERO_VAULT`,
 * `usage.sqlite` (`usage_vaults`), `sync.json`, and configured `recentVaults`.
 */
export async function discoverCliVaults(options: DiscoverCliVaultsOptions = {}): Promise<VaultEntry[]> {
  const configTomlPath = options.configTomlPath ?? path.join(agenteroConfigDir(), 'config.toml')
  const usageDbPath = options.usageDbPath ?? path.join(agenteroDataDir(), 'usage.sqlite')
  const syncJsonPath = options.syncJsonPath ?? path.join(agenteroConfigDir(), 'sync.json')
  const envVault = options.envVault ?? (process.env.AGENTERO_VAULT ?? '')

  const [configTomlPaths, usagePaths, syncPaths] = await Promise.all([
    readConfigTomlVaultPaths(configTomlPath),
    Promise.resolve().then(() => readUsageVaultPaths(usageDbPath)),
    readSyncVaultPaths(syncJsonPath),
  ])

  const cliCustomNames = new Map<string, string>()
  for (const item of options.cliVaults ?? []) {
    const rawPath = item.path.trim()
    const customName = item.name?.trim() ?? ''
    if (!isValidAbsoluteInput(rawPath) || customName === '') continue
    try {
      const real = await realpath(rawPath)
      cliCustomNames.set(pathKey(real), customName)
    } catch {
      cliCustomNames.set(pathKey(rawPath), customName)
    }
  }

  const candidates: Array<{ path: string, name?: string, source: VaultEntrySource }> = []
  const pushCandidate = (rawPath: string | undefined, source: VaultEntrySource, name?: string): void => {
    const trimmed = rawPath?.trim() ?? ''
    if (trimmed === '') return
    candidates.push({ path: trimmed, ...(name !== undefined && name.trim() !== '' ? { name: name.trim() } : {}), source })
  }

  pushCandidate(options.activeVault, 'workspace')
  pushCandidate(options.workspaceVault, 'workspace')
  pushCandidate(options.configuredVault, 'recent')
  for (const item of options.cliVaults ?? []) {
    pushCandidate(item.path, 'cli', item.name)
  }
  pushCandidate(envVault, 'cli')
  for (const p of configTomlPaths) pushCandidate(p, 'cli')
  for (const p of usagePaths) pushCandidate(p, 'usage')
  for (const p of syncPaths) pushCandidate(p, 'sync')
  for (const p of options.recentVaults ?? []) pushCandidate(p, 'recent')

  const seen = new Set<string>()
  const entries: VaultEntry[] = []

  for (const candidate of candidates) {
    if (!isValidAbsoluteInput(candidate.path)) continue
    let realPath: string
    try {
      realPath = await realpath(candidate.path)
    } catch {
      continue
    }
    const key = pathKey(realPath)
    if (seen.has(key)) continue
    if (!await isExistingVaultRoot(realPath)) continue
    seen.add(key)
    const fallbackName = path.basename(path.normalize(realPath)) || realPath
    const resolvedName = cliCustomNames.get(key) ?? candidate.name ?? fallbackName
    entries.push({
      path: realPath,
      name: resolvedName,
      source: candidate.source,
    })
  }

  return entries
}
