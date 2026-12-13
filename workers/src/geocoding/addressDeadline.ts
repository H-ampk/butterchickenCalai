import { AsyncLocalStorage } from 'node:async_hooks'

type Deadline = {
  signal: AbortSignal
  check: () => void
}

export const addressDeadline = new AsyncLocalStorage<Deadline>()

/** 変換全体の待ち時間を制限する。同期処理の CPU 時間は Workers の上限に従う。 */
export async function withAddressDeadline<T>(
  action: () => Promise<T>,
  waitUntil: (cleanup: Promise<void>) => void,
  timeoutMs = 8_000,
): Promise<T> {
  const expiresAt = Date.now() + timeoutMs
  const controller = new AbortController()
  const error = Object.assign(new Error('住所変換の全体期限を超えました'), {
    name: 'TimeoutError',
    retryable: false,
  })
  const expire = () => controller.abort(error)
  const check = () => {
    if (Date.now() >= expiresAt) {
      expire()
    }
    controller.signal.throwIfAborted()
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<T> | undefined
  try {
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expire()
        reject(error)
      }, timeoutMs)
    })
    pending = addressDeadline.run({ signal: controller.signal, check }, action)
    const result = await Promise.race([expired, pending])
    check()
    return result
  } finally {
    clearTimeout(timer)
    if (controller.signal.aborted && pending) {
      // バックオフ中なら、次の取得を拒否して fetch ガードを復元するまで実行を保持する。
      waitUntil(pending.then(() => {}, () => {}))
    }
  }
}
