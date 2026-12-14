import { createGmailAuth, GmailAuthError, type GmailSecrets } from './auth.ts'
import { discard, FetchFailure, readJson, record, retryAfter } from './response.ts'
import { extractMail } from './message.ts'

const endpoint = 'https://gmail.googleapis.com/gmail/v1/users/me/messages'
const statuses = {
  401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 429: 'rate_limited',
} as const

function messageId(id: unknown): string {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new FetchFailure('structure')
  return id
}

function pageToken(token: unknown): string {
  if (typeof token !== 'string' || !/^[!-~]{1,2048}$/.test(token)) throw new FetchFailure('structure')
  return token
}

export function gmailClient(env: GmailSecrets, request: typeof fetch, until: number, timeout = 5000) {
  let auth: ReturnType<typeof createGmailAuth> | undefined
  async function get(url: URL) {
    let token: string
    try {
      auth ??= createGmailAuth(env, request, until)
      token = await auth.getAccessToken()
    } catch (error) {
      if (error instanceof GmailAuthError) {
        if (error.code === 'network_error') throw new FetchFailure('network')
        if (error.code === 'timeout' || error.code === 'rate_limited' || error.code === 'google_unavailable') {
          throw new FetchFailure(error.code, error.retryAt)
        }
      }
      throw new FetchFailure('auth')
    }
    const remaining = until - Date.now()
    if (remaining <= 0) throw new FetchFailure('deadline')
    const controller = new AbortController()
    const deadline = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new FetchFailure('timeout')))
    })
    const timer = setTimeout(() => controller.abort(), Math.min(timeout, remaining))
    async function send() {
      const response = await request(url.href, {
        method: 'GET', redirect: 'manual', signal: controller.signal,
        headers: { Authorization: 'Bearer ' + token },
      })
      const status = response.status
      if (response.redirected || status !== 200) {
        discard(response)
        if (response.redirected || (status >= 300 && status < 400)) throw new FetchFailure('redirect')
        if (status in statuses) throw new FetchFailure(statuses[status as keyof typeof statuses], retryAfter(response))
        throw new FetchFailure(status >= 500 ? 'google_unavailable' : 'http_error', retryAfter(response))
      }
      return readJson(response, 262144)
    }
    try {
      return await Promise.race([send(), deadline])
    } catch (error) {
      if (controller.signal.aborted) throw new FetchFailure('timeout')
      if (error instanceof FetchFailure) throw error
      throw new FetchFailure('network')
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async list(token?: string) {
      const url = new URL(endpoint)
      url.searchParams.set('q', 'in:inbox subject:SDGS -in:drafts')
      url.searchParams.set('maxResults', '20')
      if (token !== undefined) url.searchParams.set('pageToken', pageToken(token))
      const page = record(await get(url))
      const messages = page.messages === undefined ? [] : page.messages
      if ('error' in page || !Array.isArray(messages) || messages.length > 20 ||
          (!('messages' in page) && !('nextPageToken' in page) && page.resultSizeEstimate !== 0)) {
        throw new FetchFailure('structure')
      }
      return {
        ids: messages.map(m => messageId(record(m).id)),
        next: page.nextPageToken === undefined ? undefined : pageToken(page.nextPageToken),
      }
    },
    async detail(id: string) {
      const url = new URL(endpoint + '/' + encodeURIComponent(messageId(id)))
      url.searchParams.set('format', 'full')
      return extractMail(await get(url), id)
    },
  }
}
