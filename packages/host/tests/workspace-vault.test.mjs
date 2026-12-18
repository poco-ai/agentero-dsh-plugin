import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  createWorkspaceVaultResolver,
  decodeWorkspaceHeader,
  discoverCliVaults,
  findWorkspaceVault,
  resolveVaultForWorkspace,
  selectVault,
} from '../src/vault.ts'

async function makeTempDir(prefix) {
  const raw = await mkdtemp(path.join(tmpdir(), prefix))
  return realpath(raw)
}

async function seedVault(dir) {
  await mkdir(path.join(dir, '.agentero'), { recursive: true })
  await writeFile(path.join(dir, '.agentero', 'catalog.sqlite'), '')
}

test('opens session workspace directly when workspace or ancestor is an Agentero vault', async () => {
  const root = await makeTempDir('agentero-ws-vault-')
  try {
    const vaultA = path.join(root, 'tool-agent')
    const subDir = path.join(vaultA, 'thesis', 'chapters')
    const fallbackVault = path.join(root, 'fallback-vault')
    await mkdir(subDir, { recursive: true })
    await mkdir(fallbackVault, { recursive: true })
    await seedVault(vaultA)
    await seedVault(fallbackVault)

    assert.equal(await findWorkspaceVault(vaultA), vaultA)
    assert.equal(await findWorkspaceVault(subDir), vaultA)

    const info = await resolveVaultForWorkspace(
      { vault: fallbackVault, recentVaults: [], followWorkspace: true },
      subDir,
      true,
    )
    assert.equal(info.path, vaultA)
    assert.equal(info.name, 'tool-agent')
    assert.equal(info.source, 'workspace')
    assert.equal(info.followWorkspace, true)
    assert.equal(info.configuredPath, fallbackVault)
    assert.equal(info.workspacePath, subDir)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('prefers the active session workspace over a configured fallback vault by default', async () => {
  const root = await makeTempDir('agentero-ws-active-')
  try {
    const vaultA = path.join(root, 'session-vault')
    const subDir = path.join(vaultA, 'chapters')
    const fallbackVault = path.join(root, 'fallback-vault')
    await mkdir(subDir, { recursive: true })
    await mkdir(fallbackVault, { recursive: true })
    await seedVault(vaultA)
    await seedVault(fallbackVault)

    const resolver = createWorkspaceVaultResolver({
      async initVault(dir) { return dir },
      async getActiveSessionCwd() { return subDir },
    })
    const info = await resolveVaultForWorkspace(
      { vault: fallbackVault, recentVaults: [], followWorkspace: true },
      undefined,
      true,
      resolver,
    )
    assert.equal(info.path, vaultA)
    assert.equal(info.source, 'workspace')
    assert.equal(info.configuredPath, fallbackVault)
    assert.equal(info.workspacePath, subDir)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('auto-initializes plain workspace directory once across concurrent requests', async () => {
  const root = await makeTempDir('agentero-ws-init-')
  try {
    const plainWs = path.join(root, 'fresh-workspace')
    await mkdir(plainWs, { recursive: true })
    let initCalls = 0
    const resolver = createWorkspaceVaultResolver({
      async initVault(realDir) {
        initCalls += 1
        await seedVault(realDir)
        return realDir
      },
    })

    const [r1, r2] = await Promise.all([
      resolveVaultForWorkspace({ vault: '', recentVaults: [], followWorkspace: true }, plainWs, false, resolver),
      resolveVaultForWorkspace({ vault: '', recentVaults: [], followWorkspace: true }, plainWs, false, resolver),
    ])
    assert.equal(initCalls, 1)
    assert.equal(r1.path, plainWs)
    assert.equal(r1.source, 'workspace')
    assert.equal(r2.path, plainWs)
    assert.equal(r2.source, 'workspace')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('respects followWorkspace=false and falls back to configured vault', async () => {
  const root = await makeTempDir('agentero-ws-fixed-')
  try {
    const vaultA = path.join(root, 'ws-vault')
    const fixedVault = path.join(root, 'fixed-vault')
    await mkdir(vaultA, { recursive: true })
    await mkdir(fixedVault, { recursive: true })
    await seedVault(vaultA)
    await seedVault(fixedVault)

    const resolver = createWorkspaceVaultResolver({
      async initVault(dir) { return dir },
    })
    const info = await resolveVaultForWorkspace(
      { vault: fixedVault, recentVaults: [], followWorkspace: false },
      vaultA,
      false,
      resolver,
    )
    assert.equal(info.path, fixedVault)
    assert.equal(info.source, 'configured')
    assert.equal(info.followWorkspace, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('decodes workspace header and supports clearing configured fallback vault', async () => {
  assert.equal(
    decodeWorkspaceHeader(encodeURIComponent('/Users/philfan/l/tool-agent')),
    '/Users/philfan/l/tool-agent',
  )
  let persisted = null
  const cleared = await selectVault(
    { vault: '/Users/philfan/l/tool-agent', recentVaults: [], followWorkspace: true },
    '   ',
    async (next) => { persisted = next },
  )
  assert.equal(cleared.vault, '')
  assert.deepEqual(cleared.recentVaults, ['/Users/philfan/l/tool-agent'])
  assert.deepEqual(persisted, cleared)
})

test('propagates workspaceInitError when initVault fails and recovers cleanly once CLI succeeds', async () => {
  const root = await makeTempDir('agentero-ws-init-err-')
  try {
    const plainWs = path.join(root, 'fresh-workspace')
    const fallbackVault = path.join(root, 'fallback-vault')
    await mkdir(plainWs, { recursive: true })
    await mkdir(fallbackVault, { recursive: true })
    await seedVault(fallbackVault)

    let shouldFail = true
    const resolver = createWorkspaceVaultResolver({
      async initVault(realDir) {
        if (shouldFail) {
          throw new Error('spawn agentero ENOENT\nmore details')
        }
        await seedVault(realDir)
        return realDir
      },
      async getActiveSessionCwd() {
        return plainWs
      },
    })

    // 1. Explicit request workspace failure with no fallback vault
    const noneInfo = await resolveVaultForWorkspace(
      { vault: '', recentVaults: [], followWorkspace: true },
      plainWs,
      false,
      resolver,
    )
    assert.equal(noneInfo.path, '')
    assert.equal(noneInfo.source, 'none')
    assert.equal(noneInfo.workspacePath, plainWs)
    assert.equal(noneInfo.workspaceInitError, 'spawn agentero ENOENT')
    assert.equal(noneInfo.canInitWorkspace, true)

    // 2. Active session workspace failure with configured fallback vault
    const fallbackInfo = await resolveVaultForWorkspace(
      { vault: fallbackVault, recentVaults: [], followWorkspace: true },
      undefined,
      true,
      resolver,
    )
    assert.equal(fallbackInfo.path, fallbackVault)
    assert.equal(fallbackInfo.source, 'configured')
    assert.equal(fallbackInfo.workspacePath, plainWs)
    assert.equal(fallbackInfo.workspaceInitError, 'spawn agentero ENOENT')

    // 3. Once CLI becomes available, subsequent resolution initializes and omits workspaceInitError
    shouldFail = false
    const recovered = await resolveVaultForWorkspace(
      { vault: fallbackVault, recentVaults: [], followWorkspace: true },
      plainWs,
      true,
      resolver,
    )
    assert.equal(recovered.path, plainWs)
    assert.equal(recovered.source, 'workspace')
    assert.equal(recovered.workspacePath, plainWs)
    assert.equal('workspaceInitError' in recovered, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('discoverCliVaults merges CLI, env, usage.sqlite, sync.json, and recent vaults without cap', async () => {
  const root = await makeTempDir('agentero-discover-vaults-')
  try {
    const cliVault = path.join(root, 'cli-vault')
    const cliAliasLink = path.join(root, 'cli-vault-link')
    const envVault = path.join(root, 'env-vault')
    const usageOnlyVaults = []
    for (let i = 0; i < 8; i += 1) {
      const dir = path.join(root, `usage-vault-${i}`)
      await seedVault(dir)
      usageOnlyVaults.push(dir)
    }
    const syncVault = path.join(root, 'sync-vault')
    const configTomlVault = path.join(root, 'toml-vault')
    const recentVault = path.join(root, 'recent-vault')
    const invalidDir = path.join(root, 'not-a-vault')
    const missingDir = path.join(root, 'does-not-exist')

    await Promise.all([
      seedVault(cliVault),
      seedVault(envVault),
      seedVault(syncVault),
      seedVault(configTomlVault),
      seedVault(recentVault),
      mkdir(invalidDir, { recursive: true }),
    ])
    await symlink(cliVault, cliAliasLink)

    const configTomlPath = path.join(root, 'config.toml')
    await writeFile(configTomlPath, `known_vaults = ["${configTomlVault}"]\n`)

    const usageDbPath = path.join(root, 'usage.sqlite')
    const db = new DatabaseSync(usageDbPath)
    db.exec('CREATE TABLE usage_vaults (path TEXT PRIMARY KEY, created_at TEXT NOT NULL, last_seen TEXT NOT NULL)')
    const insert = db.prepare('INSERT INTO usage_vaults (path, created_at, last_seen) VALUES (?, ?, ?)')
    usageOnlyVaults.forEach((dir, idx) => {
      insert.run(dir, '2026-12-01T00:00:00Z', `2026-12-${String(10 + idx).padStart(2, '0')}T00:00:00Z`)
    })
    insert.run(cliVault, '2026-12-01T00:00:00Z', '2026-12-20T00:00:00Z')
    db.close()

    const syncJsonPath = path.join(root, 'sync.json')
    await writeFile(syncJsonPath, JSON.stringify({
      vaults: {
        [syncVault]: { vaultId: 'v1' },
        [invalidDir]: { vaultId: 'bad' },
      },
    }))

    const found = await discoverCliVaults({
      activeVault: cliAliasLink,
      workspaceVault: cliAliasLink,
      cliVaults: [
        { path: cliVault, name: 'My CLI Research Vault' },
        { path: missingDir, name: 'Missing' },
      ],
      envVault,
      recentVaults: ['remote://ssh/lab/vault', recentVault, invalidDir],
      configTomlPath,
      usageDbPath,
      syncJsonPath,
    })

    // 1 (cliVault) + 1 (envVault) + 1 (configTomlVault) + 8 (usageOnlyVaults) + 1 (syncVault) + 1 (recentVault) = 13 (>8 uncapped)
    assert.equal(found.length, 13)
    assert.equal(found[0].path, cliVault)
    assert.equal(found[0].name, 'My CLI Research Vault')
    assert.ok(found.some(item => item.path === envVault && item.source === 'cli'))
    assert.ok(found.some(item => item.path === configTomlVault && item.source === 'cli'))
    assert.ok(found.some(item => item.path === syncVault && item.source === 'sync'))
    assert.ok(found.some(item => item.path === recentVault && item.source === 'recent'))
    assert.equal(found.some(item => item.path === invalidDir), false)
    assert.equal(found.some(item => item.path === missingDir), false)
    assert.equal(found.some(item => item.path.startsWith('remote://')), false)

    // usage_vaults rows sorted descending by last_seen (usage-vault-7 before usage-vault-0)
    const idx7 = found.findIndex(item => item.path === usageOnlyVaults[7])
    const idx0 = found.findIndex(item => item.path === usageOnlyVaults[0])
    assert.ok(idx7 >= 0 && idx0 > idx7)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
