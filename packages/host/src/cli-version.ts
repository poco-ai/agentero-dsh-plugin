import { createRequire } from 'node:module'

/**
 * Oldest Agentero CLI this plugin can drive. Release 0.18 replaced every
 * command with a generated catalog (`agentero-core/src/ops/cli.json`), moved
 * errors to stderr, and dropped the `{ ok, data }` envelope.
 */
export const MIN_CLI_VERSION = '0.18.0'

/**
 * Advisory target version for full feature parity.
 * Upstream retired `table`, `analytics`, and `vault check/repair` in v0.21.0
 * and added `paper property` / `schema_meta` compatibility checks through v0.22.0.
 * Extended `paper export` (`--folder`/`--style`/`--flat`) shipped in 0.20.4;
 * `paper search`, structured `paper download` failure hints, `--fields`, and
 * `--dry-run` shipped in 0.20.5. Probe optional capabilities independently.
 */
export const RECOMMENDED_CLI_VERSION = '0.22.0'

const require = createRequire(import.meta.url)

/** Version of `agentero-dsh-host` read once from `package.json`. */
export const HOST_PACKAGE_VERSION: string = (() => {
  try {
    const pkg = require('../package.json') as { version?: unknown }
    return typeof pkg.version === 'string' && pkg.version.trim() !== '' ? pkg.version.trim() : '0.3.0'
  } catch {
    return '0.3.0'
  }
})()

export function hostUserAgent(contact = 'https://github.com/poco-ai/Agentero'): string {
  return `Agentero-DSH/${HOST_PACKAGE_VERSION} (${contact})`
}

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/, '')
}

/** Numeric core of a version, padded to three parts: `0.18` → `[0, 18, 0]`. */
function parts(raw: string): number[] {
  const core = normalizeVersion(raw).split(/[-+]/)[0] ?? ''
  const values = [0, 0, 0]
  core.split('.').slice(0, 3).forEach((part, index) => {
    const digits = /^\d+/.exec(part)?.[0]
    if (digits !== undefined) values[index] = Number(digits)
  })
  return values
}

/** Negative, zero, or positive when `left` is older than, the same as, or newer than `right`. */
export function compareVersions(left: string, right: string): number {
  const a = parts(left)
  const b = parts(right)
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

export function versionsEqual(a: string, b: string): boolean {
  return normalizeVersion(a) === normalizeVersion(b)
}

/** False for a CLI older than {@link MIN_CLI_VERSION}, which lacks the commands this plugin calls. */
export function isSupportedVersion(raw: string): boolean {
  return compareVersions(raw, MIN_CLI_VERSION) >= 0
}

export function isRecommendedVersion(raw: string): boolean {
  return compareVersions(raw, RECOMMENDED_CLI_VERSION) >= 0
}
