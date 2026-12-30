import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const hostDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(hostDir, '../..')

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim())
  assert.ok(match, `Invalid semver: ${version}`)
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.').map(part => (/^\d+$/.test(part) ? Number(part) : part)),
  }
}

function compareSemver(a, b) {
  const left = typeof a === 'string' ? parseSemver(a) : a
  const right = typeof b === 'string' ? parseSemver(b) : b
  if (left.major !== right.major) return left.major - right.major
  if (left.minor !== right.minor) return left.minor - right.minor
  if (left.patch !== right.patch) return left.patch - right.patch
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0
  if (left.prerelease.length === 0) return 1
  if (right.prerelease.length === 0) return -1
  const len = Math.max(left.prerelease.length, right.prerelease.length)
  for (let i = 0; i < len; i += 1) {
    const l = left.prerelease[i]
    const r = right.prerelease[i]
    if (l === undefined) return -1
    if (r === undefined) return 1
    if (l === r) continue
    const lNum = typeof l === 'number'
    const rNum = typeof r === 'number'
    if (lNum && rNum) return l - r
    if (lNum !== rNum) return lNum ? -1 : 1
    return String(l) < String(r) ? -1 : 1
  }
  return 0
}

function satisfiesRange(version, range) {
  const parsed = parseSemver(version)
  return range.split('||').some((orClause) => {
    const tokens = orClause.trim().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return false
    return tokens.every((token) => {
      if (token.startsWith('^')) {
        const base = parseSemver(token.slice(1))
        if (compareSemver(parsed, base) < 0) return false
        return base.major > 0
          ? parsed.major === base.major
          : parsed.major === 0 && parsed.minor === base.minor
      }
      const m = /^(>=|<=|>|<|=)?(.+)$/.exec(token)
      assert.ok(m, `Unsupported comparator: ${token}`)
      const op = m[1] ?? '='
      const cmp = compareSemver(parsed, parseSemver(m[2]))
      switch (op) {
        case '>=': return cmp >= 0
        case '<=': return cmp <= 0
        case '>': return cmp > 0
        case '<': return cmp < 0
        case '=': return cmp === 0
        default: return false
      }
    })
  })
}

test('engines.dsh accepts DSH 0.4.x and rejects 0.3.x and 0.5.0', () => {
  const rootPkg = readJson(join(repoRoot, 'package.json'))
  const dshRange = rootPkg.engines?.dsh
  assert.equal(typeof dshRange, 'string')

  for (const accepted of ['0.4.0-rc.1', '0.4.0-rc.2', '0.4.0-rc.3', '0.4.0', '0.4.9']) {
    assert.equal(satisfiesRange(accepted, dshRange), true, `Expected engines.dsh (${dshRange}) to accept ${accepted}`)
  }
  for (const rejected of ['0.2.1-rc.5', '0.3.0', '0.3.9', '0.4.0-alpha.3', '0.5.0']) {
    assert.equal(satisfiesRange(rejected, dshRange), false, `Expected engines.dsh (${dshRange}) to reject ${rejected}`)
  }
})

test('all subpackages accept Cordis 4.0.6-alpha.2 and 4.2.1', () => {
  for (const pkgName of ['host', 'library', 'notes', 'pdf']) {
    const pkg = readJson(join(repoRoot, 'packages', pkgName, 'package.json'))
    const cordisRange = pkg.peerDependencies?.['@deepseek-ai/cordis']
    assert.equal(typeof cordisRange, 'string', `${pkgName} missing @deepseek-ai/cordis peerDependency`)
    assert.equal(satisfiesRange('4.0.6-alpha.2', cordisRange), true, `${pkgName} cordis peer should accept 4.0.6-alpha.2`)
    assert.equal(satisfiesRange('4.2.1', cordisRange), true, `${pkgName} cordis peer should accept 4.2.1`)
    assert.equal(satisfiesRange('5.0.0', cordisRange), false, `${pkgName} cordis peer should reject 5.0.0`)
  }
})

test('client-only subpackages have zero runtime dependencies and host has zero client-only or peer-bearing deps', () => {
  for (const pkgName of ['library', 'notes', 'pdf']) {
    const pkg = readJson(join(repoRoot, 'packages', pkgName, 'package.json'))
    assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [], `${pkgName} must have zero runtime dependencies`)
  }

  const hostPkg = readJson(join(repoRoot, 'packages/host/package.json'))
  const hostDeps = Object.keys(hostPkg.dependencies ?? {})
  assert.deepEqual(hostDeps.sort(), ['@embedpdf/pdfium', 'fflate', 'pdf-lib', 'tar', 'yaml'])

  for (const forbidden of ['@embedpdf/core', 'lucide-react', 'radix-ui', 'motion', 'mermaid']) {
    assert.equal(hostDeps.includes(forbidden), false, `host dependencies must not include ${forbidden}`)
  }
  assert.equal(hostDeps.some(dep => dep.startsWith('@platejs/')), false, 'host dependencies must not include @platejs/*')

  // Verify host runtime dependencies and their transitive dependencies declare zero peerDependencies
  const visited = new Set()
  const queue = hostDeps.map(name => join(repoRoot, 'packages/host/node_modules', name))
  while (queue.length > 0) {
    const pkgDir = queue.shift()
    const manifestPath = join(pkgDir, 'package.json')
    if (!existsSync(manifestPath)) continue
    const depPkg = readJson(manifestPath)
    const id = `${depPkg.name}@${depPkg.version}`
    if (visited.has(id)) continue
    visited.add(id)
    assert.deepEqual(
      Object.keys(depPkg.peerDependencies ?? {}),
      [],
      `Transitive runtime dependency ${id} must have zero peerDependencies`,
    )
    for (const childName of Object.keys(depPkg.dependencies ?? {})) {
      const localChild = join(pkgDir, 'node_modules', childName)
      const hoistedChild = join(repoRoot, 'node_modules/.pnpm', 'node_modules', childName)
      const hostChild = join(repoRoot, 'packages/host/node_modules', childName)
      if (existsSync(join(localChild, 'package.json'))) queue.push(localChild)
      else if (existsSync(join(hostChild, 'package.json'))) queue.push(hostChild)
      else if (existsSync(join(hoistedChild, 'package.json'))) queue.push(hoistedChild)
    }
  }
})

test('DSH Market metadata, icon, locale files, and client externals are valid', () => {
  const rootPkg = readJson(join(repoRoot, 'package.json'))
  assert.equal(rootPkg.dsh?.manifestVersion, 1)
  assert.equal(rootPkg.dsh?.bundle?.listedByDefault, true)
  assert.equal(rootPkg.icon, './assets/icon.svg')

  const iconPath = join(repoRoot, 'assets/icon.svg')
  assert.equal(existsSync(iconPath), true, 'assets/icon.svg must exist')
  const iconStat = statSync(iconPath)
  assert.ok(iconStat.size > 0 && iconStat.size < 10 * 1024, 'assets/icon.svg must be < 10 KiB')

  assert.ok(Array.isArray(rootPkg.files) && rootPkg.files.includes('assets/icon.svg'))
  assert.ok(rootPkg.files.includes('README.md'))
  assert.ok(rootPkg.files.includes('locale'))

  for (const localeFile of ['locale/en.json', 'locale/zh.json']) {
    const parsed = readJson(join(repoRoot, localeFile))
    assert.equal(typeof parsed.meta?.title, 'string')
    assert.ok(parsed.meta.title.trim().length > 0)
    assert.equal(typeof parsed.meta?.description, 'string')
    assert.ok(parsed.meta.description.trim().length > 0)
    assert.equal(parsed.meta?.detail, 'README.md')
  }

  const hostPkg = readJson(join(repoRoot, 'packages/host/package.json'))
  assert.ok(hostPkg.dsh?.client?.external?.includes('@deepseek-ai/dsh-client-ui-primitives/client'))

  const libPkg = readJson(join(repoRoot, 'packages/library/package.json'))
  assert.deepEqual(libPkg.dsh?.client?.inject, [
    'agentero-dsh-host',
    '@deepseek-ai/dsh-client-ui-layout',
    '@deepseek-ai/dsh-client-ui-sidebar',
    '@deepseek-ai/dsh-client-ui-sidebar-right',
  ])
  assert.deepEqual(libPkg.dsh?.client?.external, [
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-primitives/client',
  ])
})
