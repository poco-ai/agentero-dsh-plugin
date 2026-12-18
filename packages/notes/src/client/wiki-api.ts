const CHAT_LIMIT = 40_000

export function wikiResolveUrl(target: string, baseNotePath?: string): string {
  const params = new URLSearchParams({ target: target.trim() })
  if (baseNotePath !== undefined && baseNotePath.trim() !== '') {
    params.set('baseNotePath', baseNotePath.trim())
  }
  return `/agentero/api/wiki/resolve?${params.toString()}`
}

export function buildNoteContextPayload(
  sessionId: string | undefined,
  text: string,
  scope?: string,
): { sessionId: string, text: string, scope?: string } {
  const sid = sessionId?.trim() ?? ''
  if (sid === '') throw new Error('missing session')
  const body = text.length > CHAT_LIMIT ? `${text.slice(0, CHAT_LIMIT)}\n…` : text
  const cleanScope = scope?.trim() ?? ''
  return {
    sessionId: sid,
    text: body,
    ...(cleanScope !== '' ? { scope: cleanScope } : {}),
  }
}

export interface ExportSurfaceLike {
  querySelector(selector: string): unknown
  querySelectorAll(selector: string): Iterable<{ complete?: boolean }>
}

/**
 * Wait until async Mermaid diagrams, `WikiEmbedCard` embeds, and `<img>` elements
 * inside the offscreen export surface have finished settling before rasterizing.
 */
export async function waitForExportSurfaceReady(
  surface: ExportSurfaceLike,
  options: { timeoutMs?: number, pollMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5000
  const pollMs = options.pollMs ?? 70
  const deadline = Date.now() + timeoutMs
  const hasPending = (): boolean => {
    if (surface.querySelector('[data-mermaid-status="loading"]') !== null) return true
    if (surface.querySelector('[data-wiki-embed-status="loading"]') !== null) return true
    for (const img of surface.querySelectorAll('img')) {
      if (img.complete === false) return true
    }
    return false
  }
  const nextFrame = (): Promise<void> => new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => { resolve() })
    } else {
      globalThis.setTimeout(resolve, 0)
    }
  })
  while (Date.now() < deadline) {
    if (!hasPending()) {
      await nextFrame()
      if (!hasPending()) break
    }
    await new Promise(resolve => globalThis.setTimeout(resolve, pollMs))
  }
  await nextFrame()
  await nextFrame()
}
