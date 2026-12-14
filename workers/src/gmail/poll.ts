import type { GmailSecrets } from './auth.ts'
import { gmailClient } from './client.ts'
import { FetchFailure, type Failure } from './response.ts'

export interface Key { mailboxId: string; messageId: string }
export type Rejection = 'mime' | 'decode' | 'body_size' | 'response_size' | 'not_found' | 'subject'
export interface ReceivedMail extends Key { subject: string; body: string }

export interface Intake {
  rejectOnce?(key: Key, code: Rejection): Promise<void>
  has(key: Key): Promise<boolean>
  // 一意キーの確保と再処理可能な仕事の引き渡しを一緒に確定する。
  enqueueOnce(mail: ReceivedMail): Promise<'received' | 'duplicate'>
}

export interface Cursor {
  mailboxId: string
  pending: string[]
  next?: string
  recent: string[]
}

export interface Options {
  env: GmailSecrets
  mailboxId: string
  intake: Intake
  cursor?: Cursor
  request?: typeof fetch
  timeoutMs?: number
}

export async function pollGmail(options: Options) {
  const { mailboxId, env, intake, cursor } = options
  const until = Date.now() + 30000
  const client = gmailClient(env, options.request ?? fetch, until, options.timeoutMs)
  const errors: Failure[] = []
  const seen = new Set<string>()
  const state: Cursor = cursor?.mailboxId === mailboxId
    ? { ...cursor, pending: [...cursor.pending], recent: [...cursor.recent] }
    : { mailboxId, pending: [], recent: [] }
  let pages = 0
  let examined = 0
  let received = 0
  const result = (resume?: Cursor, failure?: Failure, retryAt?: number) =>
    ({ pages, examined, received, errors, resume, failure, retryAt })

  // 外部実装の待ち時間も制限する。遅れて確定しても一意キーで再照合可能。
  async function store<T>(operation: () => Promise<T>) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error()), Math.max(0, until - Date.now()))
      })
      return await Promise.race([operation(), deadline])
    } catch {
      throw new FetchFailure('intake')
    } finally {
      clearTimeout(timer)
    }
  }

  while (true) {
    if (Date.now() >= until) {
      errors.push('deadline')
      return result(state, 'deadline')
    }
    try {
      if (!state.pending.length) {
        if (state.next === undefined && pages > 0) return result()
        if (pages >= 5 || examined >= 20) return result(state)
        const page = await client.list(state.next)
        pages++
        if (page.next && state.recent.includes(page.next)) throw new FetchFailure('cycle')
        if (page.next) state.recent = [...state.recent.slice(-31), page.next]
        state.pending = page.ids
        state.next = page.next
        if (!state.pending.length) continue
      }
      if (examined >= 20) return result(state)
      const messageId = state.pending[0]
      const key = { mailboxId, messageId }
      examined++
      if (!seen.has(messageId) && !await store(() => intake.has(key))) {
        seen.add(messageId)
        const mail = await client.detail(messageId)
        if (!mail && intake.rejectOnce) await store(() => intake.rejectOnce!(key, 'subject'))
        if (mail && await store(() => intake.enqueueOnce({ ...key, ...mail })) === 'received') received++
      }
    } catch (error) {
      const code = error instanceof FetchFailure ? error.code : 'structure'
      errors.push(code)
      if (code === 'cycle' || (!state.pending.length && code === 'http_error')) return result(undefined, code)
      if (state.pending.length && intake.rejectOnce && (code === 'mime' || code === 'decode' ||
          code === 'body_size' || code === 'response_size' || code === 'not_found')) {
        try {
          await store(() => intake.rejectOnce!({ mailboxId, messageId: state.pending[0] }, code))
        } catch {
          errors.push('intake')
          return result(state, 'intake')
        }
      } else if (intake.rejectOnce || code === 'intake' || !state.pending.length || ['auth', 'unauthorized', 'forbidden', 'rate_limited',
        'google_unavailable', 'network', 'timeout', 'deadline', 'redirect'].includes(code)) {
        return result(state, code, error instanceof FetchFailure ? error.retryAt : undefined)
      }
    }
    state.pending.shift()
    if (!state.pending.length && !state.next) return result()
  }
}
