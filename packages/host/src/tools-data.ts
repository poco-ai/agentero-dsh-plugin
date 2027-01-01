import {
  rawStringArg,
  boolArg,
  objectSchema,
  runOptionalVaultCli,
  runVaultCli,
  stringArg,
  textResult,
  TOOL_NETWORK_MS,
  type ToolsRuntime,
} from './tools-shared.js'


export function registerDataAndSystemTools(rt: ToolsRuntime): void {
  // ── Vault Info & Translate ───────────────────────────────────────────────
  rt.register({
    name: 'agentero_vault_info',
    description: 'Inspect the active Agentero vault (id, path, name, current, catalog_state, paper_count) via `agentero vault info`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(_args, exec) {
      const { data } = await runVaultCli(rt, exec, ['vault', 'info'], 'agentero vault info')
      return data
    },
  })

  rt.register({
    name: 'agentero_translate',
    description: 'Translate text using the configured DSH/Agentero translation provider (with cache), falling back to `agentero translate` when host translation is unavailable.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'UTF-8 text to translate.' },
        to: { type: 'string', description: 'Optional target language code (e.g. zh-CN, en). Defaults to configured target language or zh-CN.' },
        from: { type: 'string', description: 'Optional source language code (default auto).' },
        noCache: { type: 'boolean', description: 'When true, bypass the translation cache.' },
      },
    },
    output: { schema: { ...objectSchema }, render: textResult },
    async execute(args, exec) {
      const text = rawStringArg(args, 'text')
      if (text === undefined || text.trim() === '') throw new Error('text is required')
      const to = stringArg(args, 'to') || undefined
      const from = stringArg(args, 'from') || undefined
      const noCache = boolArg(args, 'noCache', false)

      if (rt.translate !== undefined) {
        return rt.translate(text, {
          ...(to !== undefined ? { to } : {}),
          ...(from !== undefined ? { from } : {}),
          noCache,
        }, exec)
      }

      const cliArgs = ['translate', '--to', to ?? 'zh-CN']
      if (from !== undefined) cliArgs.push('--from', from)
      cliArgs.push('--input', '-')
      const { data } = await runOptionalVaultCli(rt, exec, cliArgs, 'agentero translate', {
        timeoutMs: TOOL_NETWORK_MS,
        stdin: text,
      })
      return data
    },
  })
}
