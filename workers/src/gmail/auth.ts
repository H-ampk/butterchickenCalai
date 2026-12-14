import { discard, readJson, retryAfter } from './response.ts'

export interface GmailSecrets {
  GMAIL_CLIENT_ID?: string
  GMAIL_CLIENT_SECRET?: string
  GMAIL_REFRESH_TOKEN?: string
}

const endpoint = 'https://oauth2.googleapis.com/token'
const scope = 'https://www.googleapis.com/auth/gmail.readonly'

type AuthCode =
  | 'missing_config'
  | 'invalid_credentials'
  | 'invalid_grant'
  | 'forbidden'
  | 'invalid_response'
  | 'redirect'
  | 'timeout'
  | 'network_error'
  | 'rate_limited'
  | 'google_unavailable'

export class GmailAuthError extends Error {
  readonly code: AuthCode

  readonly retryAt?: number
  constructor(code: AuthCode, retryAt?: number) {
    super(code)
    this.code = code
    this.retryAt = retryAt
  }
}

function required(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new GmailAuthError('missing_config')
  if (/\s/.test(value)) throw new GmailAuthError('invalid_credentials')
  return value
}

function classify(status: number, data: unknown): AuthCode {
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'google_unavailable'
  if (status === 403) return 'forbidden'
  if (status === 400 || status === 401) {
    if (data && typeof data === 'object' && 'error' in data && data.error === 'invalid_grant') {
      return 'invalid_grant'
    }
    return 'invalid_credentials'
  }
  return 'invalid_response'
}

interface Token {
  value: string
  refreshAt: number
}

function parseToken(data: unknown, started: number): Token {
  if (!data || typeof data !== 'object' || 'error' in data ||
      !('access_token' in data) || typeof data.access_token !== 'string' ||
      !/^[a-zA-Z0-9._~+/-]+=*$/.test(data.access_token) ||
      !('expires_in' in data) || typeof data.expires_in !== 'number' ||
      !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0 ||
      ('scope' in data && data.scope !== scope) ||
      ('token_type' in data && (typeof data.token_type !== 'string' ||
        data.token_type.toLowerCase() !== 'bearer'))) {
    throw new GmailAuthError('invalid_response')
  }

  // 通信時間も含め、更新の余裕は寿命の半分を上限にする。
  const ttl = data.expires_in * 1000
  const refreshAt = started + ttl - Math.min(60_000, ttl / 2)
  if (!Number.isSafeInteger(refreshAt) || Date.now() >= refreshAt) {
    throw new GmailAuthError('invalid_response')
  }
  return { value: data.access_token, refreshAt }
}

async function refresh(body: URLSearchParams, request: typeof fetch, until: number): Promise<Token> {
  const controller = new AbortController()
  const started = Date.now()
  const deadline = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new GmailAuthError('timeout')))
  })
  if (started >= until) throw new GmailAuthError('timeout')
  const timer = setTimeout(() => controller.abort(), Math.min(10_000, until - started))

  async function exchange() {
    const response = await request(endpoint, {
      method: 'POST',
      body,
      redirect: 'manual',
      signal: controller.signal,
    })
    const { status } = response
    if (response.redirected || (status >= 300 && status < 400)) {
      discard(response)
      throw new GmailAuthError('redirect')
    }
    if (status !== 200 && status !== 400 && status !== 401) {
      discard(response)
      throw new GmailAuthError(classify(status, null), retryAfter(response))
    }
    const data = await readJson(response, 16_384).catch(() => null)
    if (status !== 200) throw new GmailAuthError(classify(status, data))
    return parseToken(data, started)
  }

  try {
    return await Promise.race([exchange(), deadline])
  } catch (error) {
    if (controller.signal.aborted) throw new GmailAuthError('timeout')
    if (error instanceof GmailAuthError) throw error
    throw new GmailAuthError('network_error')
  } finally {
    clearTimeout(timer)
  }
}

// 受信処理のイベントごとに生成する。別リクエストの I/O を共有しない。
export function createGmailAuth(env: GmailSecrets, request: typeof fetch = fetch, until = Infinity) {
  const body = new URLSearchParams({
    client_id: required(env.GMAIL_CLIENT_ID),
    client_secret: required(env.GMAIL_CLIENT_SECRET),
    refresh_token: required(env.GMAIL_REFRESH_TOKEN),
    grant_type: 'refresh_token',
  })
  let cached: Token | undefined
  let pending: Promise<Token> | undefined

  return {
    async getAccessToken(): Promise<string> {
      if (cached && Date.now() < cached.refreshAt) return cached.value
      cached = undefined
      pending ??= refresh(body, request, until)
        .then(token => {
          cached = token
          return token
        })
        .finally(() => {
          pending = undefined
        })
      return (await pending).value
    },
  }
}
