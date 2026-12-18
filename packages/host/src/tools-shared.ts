import type { ChildProcess } from 'node:child_process'
import type { CatalogSettings } from './catalog.js'
import { resolveCliBin } from './cli-install.js'
import { runCliJson } from './cli-run.js'

/** Local CLI command timeout (search, read, annotations, files, tables, vault). */
export const TOOL_CLI_MS = 30_000

/** Network-backed or heavy CLI command timeout (import, download, extract, analyze, feeds, online search). */
export const TOOL_NETWORK_MS = 120_000

export interface ToolExecutionContext {
  readonly agent?: {
    readonly id?: string
    readonly session?: {
      readonly header?: {
        readonly cwd?: string
      }
    }
  }
  readonly signal?: AbortSignal
}

export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render: (args: unknown, value: unknown) => { type: 'text', text: string }[]
  }
  execute: (args: unknown, exec?: ToolExecutionContext) => Promise<unknown>
}

export interface ToolRegistry {
  register(definition: ToolDefinition): () => void
}

export interface ToolTranslateOptions {
  to?: string
  from?: string
  noCache?: boolean
}

export interface ToolTranslateResult {
  text: string
  from: string
  to: string
  provider?: string
  model?: string
  cached?: boolean
}

export type ToolTranslateFn = (
  text: string,
  options: ToolTranslateOptions,
  exec?: ToolExecutionContext,
) => Promise<ToolTranslateResult>

export interface RegisterToolsOptions {
  translate?: ToolTranslateFn
}

export interface ToolsRuntime {
  readonly tools: ToolRegistry
  readonly settings: CatalogSettings
  readonly children: Set<ChildProcess>
  readonly translate?: ToolTranslateFn
  effectiveSettings(exec?: ToolExecutionContext): Promise<CatalogSettings>
  optionalSettings(exec?: ToolExecutionContext): Promise<CatalogSettings>
  register(definition: ToolDefinition): void
}

export const objectSchema = {
  type: 'object',
  additionalProperties: true,
} as const

export function textResult(_arguments: unknown, value: unknown): { type: 'text', text: string }[] {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

export function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

export function stringArg(args: unknown, key: string): string {
  const row = record(args)
  const value = row?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

export function rawStringArg(args: unknown, key: string): string | undefined {
  const row = record(args)
  const value = row?.[key]
  return typeof value === 'string' ? value : undefined
}

export function stringsArg(args: unknown, key: string): string[] {
  const row = record(args)
  const value = row?.[key]
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((s) => s.trim())
    : []
}

export function arrayArg(args: unknown, key: string): unknown[] | undefined {
  const row = record(args)
  const value = row?.[key]
  return Array.isArray(value) ? value : undefined
}

export function boolArg(args: unknown, key: string, fallback = false): boolean {
  const row = record(args)
  const value = row?.[key]
  return typeof value === 'boolean' ? value : fallback
}

export function numberArg(args: unknown, key: string): number | undefined {
  const row = record(args)
  const value = row?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback
  return Math.max(min, Math.min(max, Math.trunc(value)))
}

export function enumArg<T extends string>(args: unknown, key: string, allowed: readonly T[]): T | undefined {
  const value = stringArg(args, key)
  if (value === '') return undefined
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`${key} must be one of: ${allowed.join(', ')}`)
  }
  return value as T
}

export interface RunToolCliOptions {
  timeoutMs?: number
  stdin?: string
}

/** Run an `agentero` command against the resolved vault with `--json --no-input` and `exec?.signal`. */
export async function runVaultCli(
  rt: ToolsRuntime,
  exec: ToolExecutionContext | undefined,
  subArgs: readonly string[],
  label: string,
  options: RunToolCliOptions = {},
): Promise<{ active: CatalogSettings, data: unknown }> {
  const active = await rt.effectiveSettings(exec)
  const bin = await resolveCliBin(active.agenteroBin)
  const result = await runCliJson(
    bin,
    ['--vault', active.vault, '--json', '--no-input', ...subArgs],
    options.timeoutMs ?? TOOL_CLI_MS,
    rt.children,
    label,
    options.stdin,
    exec?.signal,
  )
  if (!result.ok) throw new Error(result.failure.message)
  return { active, data: result.data }
}

/**
 * Run an `agentero` command that works even without a configured vault (e.g. `paper search`, `feed *`, `translate`).
 * Passes `--vault <path>` only when a vault is resolved.
 */
export async function runOptionalVaultCli(
  rt: ToolsRuntime,
  exec: ToolExecutionContext | undefined,
  subArgs: readonly string[],
  label: string,
  options: RunToolCliOptions = {},
): Promise<{ active: CatalogSettings, data: unknown }> {
  const active = await rt.optionalSettings(exec)
  const bin = await resolveCliBin(active.agenteroBin)
  const prefix = active.vault !== '' ? ['--vault', active.vault] : []
  const result = await runCliJson(
    bin,
    [...prefix, '--json', '--no-input', ...subArgs],
    options.timeoutMs ?? TOOL_CLI_MS,
    rt.children,
    label,
    options.stdin,
    exec?.signal,
  )
  if (!result.ok) throw new Error(result.failure.message)
  return { active, data: result.data }
}
