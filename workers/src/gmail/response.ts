export type Failure =
  | 'auth' | 'unauthorized' | 'forbidden' | 'not_found' | 'rate_limited'
  | 'google_unavailable' | 'http_error' | 'redirect' | 'network' | 'timeout'
  | 'json' | 'structure' | 'response_size' | 'mime' | 'decode' | 'body_size'
  | 'cycle' | 'intake' | 'deadline'

export class FetchFailure extends Error {
  readonly code: Failure
  constructor(code: Failure) {
    super(code)
    this.code = code
  }
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FetchFailure('structure')
  return value as Record<string, unknown>
}

export function discard(response: Response) {
  void response.body?.cancel().catch(() => {})
}

export async function readJson(response: Response, limit: number): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > limit) {
    discard(response)
    throw new FetchFailure('response_size')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new FetchFailure('json')
  const buffer = new Uint8Array(limit)
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      void reader.cancel().catch(() => {})
      throw new FetchFailure('response_size')
    }
    buffer.set(value, size - value.byteLength)
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(buffer.subarray(0, size)))
  } catch {
    throw new FetchFailure('json')
  }
}
