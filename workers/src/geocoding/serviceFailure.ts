import type { ServiceFailure } from './types.ts'

const RETRYABLE_CLIENT_STATUSES = new Set([408, 425, 429])

/**
 * 呼び出し側が再試行を判断できるよう分類する。ここでは再試行しない。
 * 5xx、408、425、429、タイムアウトとネットワーク障害は再試行可能とする。
 *
 * `status` が 100〜599 の整数ならそれを使う。無いときだけ、メッセージ末尾の
 * 「(HTTP 404)」や「: 404」のような HTTP エラーの書き方だけを読む。
 * 「timeout after 300 ms」のような時間や住所中の数字はステータスにしない。
 */
export function describeServiceFailure(error: unknown): ServiceFailure {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error
  const message = error instanceof Error ? error.message : ''
  const status = structuredStatus(error) ?? structuredStatus(cause) ?? statusInMessage(message)
  if (status !== null) {
    return failureForStatus(status)
  }
  const name = cause instanceof Error ? cause.name : ''
  if (name === 'TimeoutError' || name === 'AbortError' || /timeout/i.test(message)) {
    return { kind: 'timeout', retryable: true }
  }
  if (/network|connection lost|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN/i.test(message)) {
    return { kind: 'network', retryable: true }
  }
  return { kind: 'upstream', retryable: false }
}

function failureForStatus(status: number): ServiceFailure {
  const retryable = (status >= 500 && status <= 599) || RETRYABLE_CLIENT_STATUSES.has(status)
  return { kind: 'upstream', retryable }
}

function structuredStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('status' in error)) {
    return null
  }
  const status = error.status
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
    return status
  }
  return null
}

function statusInMessage(message: string): number | null {
  const match = /(?:\(HTTP ([1-5]\d{2})\)|:\s*(404|408|425|429|5\d{2}))\s*$/.exec(message)
  return match ? Number(match[1] ?? match[2]) : null
}
