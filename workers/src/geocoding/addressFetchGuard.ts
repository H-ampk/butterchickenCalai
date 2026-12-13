import * as geolonia from '@geolonia/normalize-japanese-addresses'

type FetchOptions = {
  offset?: number
  length?: number
}

type HttpHandler = (fileURL: URL, options?: FetchOptions) => Promise<Response>

const ADDRESS_FETCH_TIMEOUT_MS = 5_000
const ADDRESS_CSV_HEADERS = new Set([
  'blk_num,rsdt_num,rsdt_num2,lng,lat',
  'prc_num1,prc_num2,prc_num3,lng,lat',
])

/**
 * Node 向けの公開入口だけが `requestHandlers` を出す。
 * Workers が読む入口には取得関数の差し替えが無い。
 */
function nodeHttpHandlers(): { http: HttpHandler } | null {
  const exported = geolonia as unknown as { requestHandlers?: { http?: HttpHandler } }
  const handlers = exported.requestHandlers
  if (!handlers?.http) {
    return null
  }
  return handlers as { http: HttpHandler }
}

function upstreamStatus(status: number): Error {
  return Object.assign(new Error(`住所データの取得に失敗しました: ${status}`), { status })
}

function invalidBody(expected: number, actual: number): Error {
  return new Error(`住所データが壊れています: 期待 ${expected} バイト、実際 ${actual} バイト`)
}

async function rejectBadAddressResponse(response: Response, expectedLength: number | null): Promise<Response> {
  if (!response.ok) {
    await response.body?.cancel()
    throw upstreamStatus(response.status)
  }
  const bytes = await response.arrayBuffer()
  const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  if (expectedLength === null) {
    const parsed: unknown = JSON.parse(body)
    if (!parsed || typeof parsed !== 'object' || !('data' in parsed) || !Array.isArray(parsed.data)) {
      throw new Error('住所データの JSON に配列の data がありません')
    }
  } else {
    if (bytes.byteLength !== expectedLength) {
      throw invalidBody(expectedLength, bytes.byteLength)
    }
    const header = body.split(/\r?\n/, 2)[1]
    if (!header || !ADDRESS_CSV_HEADERS.has(header)) {
      throw new Error('住所データの CSV ヘッダーが不正です')
    }
  }
  return new Response(bytes, { status: response.status, headers: response.headers })
}

function rangeLength(init: RequestInit | undefined): number | null {
  const headers = new Headers(init?.headers)
  const range = headers.get('Range')
  const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
  if (!match) {
    return null
  }
  return Number(match[2]) - Number(match[1]) + 1
}

function isAddressRequest(input: RequestInfo | URL): boolean {
  const endpoint = new URL(geolonia.config.japaneseAddressesApi)
  const url = new URL(input instanceof Request ? input.url : input)
  const base = endpoint.pathname.replace(/\/$/, '')
  return url.origin === endpoint.origin &&
    (url.pathname === `${base}.json` || url.pathname.startsWith(`${base}/`))
}

let depth = 0
let restore: (() => void) | null = null

function install(): () => void {
  const originalFetch = globalThis.fetch
  const guardedFetch: typeof fetch = async (input, init) => {
    if (!isAddressRequest(input)) {
      return originalFetch(input, init)
    }
    const timeout = AbortSignal.timeout(ADDRESS_FETCH_TIMEOUT_MS)
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : null)
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout
    const response = await originalFetch(input, { ...init, signal, redirect: 'manual' })
    return rejectBadAddressResponse(response, rangeLength(init ?? (input instanceof Request ? input : undefined)))
  }
  globalThis.fetch = guardedFetch

  const handlers = nodeHttpHandlers()
  const originalHttp = handlers?.http
  if (handlers && originalHttp) {
    handlers.http = async (fileURL, options) => {
      const response = await originalHttp(fileURL, options)
      const expected = typeof options?.length === 'number' ? options.length : null
      return rejectBadAddressResponse(response, expected)
    }
  }

  return () => {
    globalThis.fetch = originalFetch
    if (handlers && originalHttp) {
      handlers.http = originalHttp
    }
  }
}

/**
 * 住所データ取得のあいだだけ、設定された API の非2xxと長さの違う本文を失敗にする。
 * ライブラリが本文をキャッシュする前に例外へする。ほかの通信は渡す。
 */
export async function withGuardedAddressFetch<T>(action: () => Promise<T>): Promise<T> {
  if (depth === 0) {
    restore = install()
  }
  depth += 1
  try {
    return await action()
  } finally {
    depth -= 1
    if (depth === 0 && restore) {
      restore()
      restore = null
    }
  }
}
