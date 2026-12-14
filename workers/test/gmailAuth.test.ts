import assert from 'node:assert/strict'
import test from 'node:test'
import { createGmailAuth, GmailAuthError } from '../src/gmail/auth.ts'

const env = {
  GMAIL_CLIENT_ID: 'fake-id',
  GMAIL_CLIENT_SECRET: 'fake+secret&',
  GMAIL_REFRESH_TOKEN: 'fake-refresh',
}
const success = { access_token: 'fake-access', expires_in: 3600, token_type: 'Bearer' }

function failure(code: string) {
  return (error: unknown) => {
    assert.ok(error instanceof GmailAuthError)
    assert.equal(error.code, code)
    assert.equal(error.message, code)
    assert.equal(error.cause, undefined)
    assert.doesNotMatch(error.stack + JSON.stringify(error), /fake|private/)
    return true
  }
}

test('設定は通信前に検証する', () => {
  for (const key of Object.keys(env)) {
    assert.throws(() => createGmailAuth({ ...env, [key]: ' ' }), failure('missing_config'))
  }
})

test('固定URLとフォーム、並行取得、期限前更新と期限切れ', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  let calls = 0
  const auth = createGmailAuth(env, async (url, init) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    assert.equal(init?.method, 'POST')
    assert.equal(init.redirect, 'manual')
    assert.ok(init.body instanceof URLSearchParams)
    assert.deepEqual(Object.fromEntries(init.body), {
      client_id: env.GMAIL_CLIENT_ID,
      client_secret: env.GMAIL_CLIENT_SECRET,
      refresh_token: env.GMAIL_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    })
    return Response.json({ ...success, access_token: 'token' + ++calls })
  })
  const get = auth.getAccessToken
  assert.deepEqual(await Promise.all([get(), get()]), ['token1', 'token1'])
  t.mock.timers.tick(3539999)
  assert.equal(await get(), 'token1')
  t.mock.timers.tick(1)
  assert.equal(await get(), 'token2')
  t.mock.timers.tick(3600000)
  assert.equal(await get(), 'token3')
})

for (const [status, code] of [
  [400, 'invalid_credentials'], [401, 'invalid_credentials'], [403, 'forbidden'],
  [429, 'rate_limited'], [500, 'google_unavailable'], [503, 'google_unavailable'],
  [302, 'redirect'], [307, 'redirect'],
] as const) {
  test('HTTP ' + status + ' は再試行せず次回復旧できる', async () => {
    let calls = 0
    const auth = createGmailAuth(env, async () => ++calls === 1
      ? new Response('private', { status, headers: { Location: 'https://example.invalid' } })
      : Response.json(success))
    await assert.rejects(auth.getAccessToken(), failure(code))
    assert.equal(calls, 1)
    assert.equal(await auth.getAccessToken(), success.access_token)
  })
}

test('失効と通信失敗でログ・例外に秘密を残さない', async t => {
  const logs = (['log', 'warn', 'error', 'info', 'debug'] as const)
    .map(key => t.mock.method(console, key, () => {}))
  let calls = 0
  const auth = createGmailAuth(env, async () => {
    if (++calls === 1) {
      return Response.json({ error: 'invalid_grant', error_description: 'private', ...env }, { status: 400 })
    }
    throw new Error(JSON.stringify(env))
  })
  await Promise.all([1, 2].map(() => assert.rejects(auth.getAccessToken(), failure('invalid_grant'))))
  assert.equal(calls, 1)
  await assert.rejects(auth.getAccessToken(), failure('network_error'))
  assert.equal(calls, 2)
  for (const log of logs) assert.equal(log.mock.callCount(), 0)
})

test('不正なJSON、トークン、権限、有効期限を拒否する', async () => {
  for (const body of [
    'private', '{}', '{"expires_in":100}', JSON.stringify({ ...success, access_token: ' ' }),
    JSON.stringify({ ...success, scope: 'extra' }),
    ...[undefined, null, '60', 0, -1, 1.2, Number.MAX_SAFE_INTEGER]
      .map(expires_in => JSON.stringify({ ...success, expires_in })),
  ]) {
    const auth = createGmailAuth(env, async () => new Response(body))
    await assert.rejects(auth.getAccessToken(), failure('invalid_response'))
  }
})

test('応答が停止した場合は中断し次回取得できる', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  let signal: AbortSignal | undefined
  const auth = createGmailAuth(env, async (_, init) => {
    signal = init?.signal ?? undefined
    if (++calls === 1) return new Promise<Response>(() => {})
    return Response.json(success)
  })
  const result = assert.rejects(auth.getAccessToken(), failure('timeout'))
  t.mock.timers.tick(10000)
  await result
  assert.ok(signal?.aborted)
  assert.equal(await auth.getAccessToken(), success.access_token)
})
