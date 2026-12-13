import { config } from '@geolonia/normalize-japanese-addresses'
import { addressDeadline } from './addressDeadline.ts'

const ADDRESS_FETCH_TIMEOUT_MS = 5_000
const ADDRESS_CSV_HEADERS = new Set([
  'blk_num,rsdt_num,rsdt_num2,lng,lat',
  'prc_num1,prc_num2,prc_num3,lng,lat',
])

async function validateAddressResponse(response: Response, isCsv: boolean): Promise<Response> {
  if (!response.ok) {
    await response.body?.cancel()
    return response
  }
  const bytes = await response.arrayBuffer()
  const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  if (!isCsv) {
    const parsed: unknown = JSON.parse(body)
    if (!parsed || typeof parsed !== 'object' || !('data' in parsed) || !Array.isArray(parsed.data)) {
      throw new Error('住所データの JSON に配列の data がありません')
    }
  } else {
    const header = body.split(/\r?\n/, 2)[1]
    if (!header || !ADDRESS_CSV_HEADERS.has(header)) {
      throw new Error('住所データの CSV ヘッダーが不正です')
    }
  }
  return new Response(bytes, { status: response.status, headers: response.headers })
}

function isAddressRequest(input: RequestInfo | URL): boolean {
  const endpoint = new URL(config.japaneseAddressesApi)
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
    const deadline = addressDeadline.getStore()
    deadline?.check()
    const signals = [AbortSignal.timeout(ADDRESS_FETCH_TIMEOUT_MS)]
    if (deadline) signals.push(deadline.signal)
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : null)
    if (callerSignal) signals.push(callerSignal)
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    try {
      const response = await originalFetch(input, { ...init, signal: AbortSignal.any(signals), redirect: 'manual' })
      const validated = await validateAddressResponse(response, headers.has('Range'))
      deadline?.check()
      return validated
    } catch (error) {
      deadline?.check()
      throw error
    }
  }
  globalThis.fetch = guardedFetch

  return () => {
    globalThis.fetch = originalFetch
  }
}

/**
 * 正規化中だけ、住所データにタイムアウトと形式検証を追加する。
 * HTTP ステータス、Range のバイト長と再試行は Geolonia が扱う。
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
