/**
 * Request admission and Host/Origin checks for `/agentero/api`.
 *
 * Across DSH versions, request trust and authentication flow through three paths:
 * 1. DSH 0.3.x+ (`WebRoute.auth` defaults to `'required'`): `webServer` runs
 *    `'webserver/authorize'` (Host/Origin/`trustedHosts` + browser auth) before
 *    invoking the route handler and passes the admitted `peer` as the 3rd arg.
 * 2. Direct `connection` service admission (`ctx.get('connection')`) when `peer`
 *    is not passed: calls `connection.admit(req)` (DSH 0.3.x & 0.2.2-rc.5+) or
 *    `connection.requestRejection(req)` (earlier DSH 0.2.x).
 * 3. Fallback when `connection` is unavailable (minimal/test hosts): checks
 *    `isAllowedApiHost(req.headers.host, bindHost)` so DNS-rebinding names stay
 *    rejected.
 */

export type ApiRejectionStatus = 401 | 403 | 503

export interface ApiAdmissionRequest {
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
  readonly method?: string | undefined
  readonly url?: string | undefined
  readonly socket?: { readonly destroyed: boolean } | undefined
}

/**
 * Structural subset of `@deepseek-ai/dsh-client-connection`'s `HostConnectionHandle`
 * across DSH 0.2.x (`requestRejection` / `admit`) and DSH 0.3.x+ (`admit`).
 */
export interface DshConnectionLike {
  admit?(request: ApiAdmissionRequest): { readonly peer: unknown } | { readonly rejection: number }
  requestRejection?(request: ApiAdmissionRequest): number | undefined
}

export interface ApiAdmissionOptions {
  /** Admitted PeerScope passed by DSH 0.3.x+ `webServer` after `'webserver/authorize'`. */
  readonly peer?: unknown
  /** Optional `ctx.get('connection')` service handle when mounted. */
  readonly connection?: DshConnectionLike | undefined
  /** Configured `webServer.host` bind address, used when `connection` is absent. */
  readonly bindHost?: string | undefined
}

function singleHeaderValue(value: string | readonly string[] | undefined): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.length === 1 && typeof value[0] === 'string' ? value[0] : undefined
  return undefined
}

function isPeerObject(value: unknown): value is { readonly signal?: { readonly aborted?: unknown } } {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isAbortedPeer(peer: { readonly signal?: { readonly aborted?: unknown } }): boolean {
  return peer.signal !== null && typeof peer.signal === 'object' && peer.signal.aborted === true
}

function normalizeRejectionStatus(status: number): ApiRejectionStatus {
  if (status === 401 || status === 403 || status === 503) return status
  return 403
}

/** Host header name without the port. Bracketed IPv6 keeps the address inside the brackets. */
export function requestHostName(header: string | readonly string[] | undefined): string | undefined {
  const single = singleHeaderValue(header)
  if (single === undefined) return undefined
  const value = single.trim().toLowerCase()
  if (value === '') return undefined
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    if (end < 2) return undefined
    return value.slice(1, end)
  }
  if (value === '::1') return value
  const colon = value.lastIndexOf(':')
  if (colon === -1) return value
  if (value.indexOf(':') !== colon) return undefined
  return value.slice(0, colon)
}

/** Bind address text, including unbracketed IPv6. A zone id is not a URL host. */
function bindHostName(host: string | undefined): string | undefined {
  if (host === undefined) return undefined
  const value = host.trim().toLowerCase()
  if (value === '') return undefined
  const zone = value.indexOf('%')
  const bare = zone === -1 ? value : value.slice(0, zone)
  if (bare.startsWith('[')) {
    const end = bare.indexOf(']')
    if (end < 2) return undefined
    return bare.slice(1, end)
  }
  return bare
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1'])
const WILDCARD = new Set(['0.0.0.0', '::', '::0'])

/**
 * True when the request Host is loopback, or the concrete address dsh web is bound to.
 * Wildcard binds are not treated as an allow-all.
 */
export function isAllowedApiHost(
  header: string | readonly string[] | undefined,
  bindHost: string | undefined,
): boolean {
  const name = requestHostName(header)
  if (name === undefined) return false
  if (LOOPBACK.has(name)) return true
  const bound = bindHostName(bindHost)
  if (bound === undefined || WILDCARD.has(bound) || LOOPBACK.has(bound)) return false
  return name === bound
}

/**
 * True when `origin` is absent, or matches `host` under `http:` or `https:`
 * after WHATWG authority normalization (case-insensitive hostname and
 * scheme-default port stripping, supporting HTTPS reverse proxies).
 */
export function isSameOriginAsHost(
  origin: string | readonly string[] | undefined,
  host: string | readonly string[] | undefined,
): boolean {
  if (origin === undefined) return true
  const rawOrigin = singleHeaderValue(origin)
  if (rawOrigin === undefined || rawOrigin.trim() !== rawOrigin) return false
  const rawHost = singleHeaderValue(host)
  if (rawHost === undefined) return false
  const trimmedHost = rawHost.trim()
  if (trimmedHost === '' || /[\s/\\?#@]/.test(trimmedHost)) return false
  let originUrl: URL
  try {
    originUrl = new URL(rawOrigin)
  } catch {
    return false
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false
  const prefix = `${originUrl.protocol}//`
  if (!rawOrigin.toLowerCase().startsWith(prefix)) return false
  const originAuthority = rawOrigin.slice(prefix.length)
  if (originAuthority === '' || /[\s/\\?#@]/.test(originAuthority)) return false
  if (originUrl.pathname !== '/' || originUrl.search !== '' || originUrl.hash !== ''
    || originUrl.username !== '' || originUrl.password !== '') {
    return false
  }
  let hostUrl: URL
  try {
    hostUrl = new URL(`${originUrl.protocol}//${trimmedHost}`)
  } catch {
    return false
  }
  return originUrl.host === hostUrl.host
}

/**
 * Decide whether `/agentero/api` should reject `req` before dispatch.
 * @returns HTTP rejection status (`401` | `403` | `503`), or `undefined` when admitted.
 */
export function apiRequestRejection(
  req: ApiAdmissionRequest,
  options: ApiAdmissionOptions,
): ApiRejectionStatus | undefined {
  if (isPeerObject(options.peer)) {
    return isAbortedPeer(options.peer) ? 401 : undefined
  }
  const connection = options.connection
  if (connection !== undefined && connection !== null) {
    if (typeof connection.admit === 'function') {
      let admission: unknown
      try {
        admission = connection.admit(req)
      } catch {
        return 503
      }
      if (admission !== null && typeof admission === 'object') {
        if ('rejection' in admission && typeof admission.rejection === 'number') {
          return normalizeRejectionStatus(admission.rejection)
        }
        if ('peer' in admission && isPeerObject(admission.peer)) {
          return isAbortedPeer(admission.peer) ? 401 : undefined
        }
      }
      return 403
    }
    if (typeof connection.requestRejection === 'function') {
      let rejection: unknown
      try {
        rejection = connection.requestRejection(req)
      } catch {
        return 503
      }
      if (rejection === undefined) return undefined
      return typeof rejection === 'number' ? normalizeRejectionStatus(rejection) : 403
    }
  }
  return isAllowedApiHost(req.headers.host, options.bindHost) ? undefined : 403
}

/** Clear JSON error message corresponding to an admission rejection status. */
export function apiRejectionMessage(status: ApiRejectionStatus): 'unauthorized' | 'forbidden' | 'service unavailable' {
  if (status === 401) return 'unauthorized'
  if (status === 503) return 'service unavailable'
  return 'forbidden'
}
