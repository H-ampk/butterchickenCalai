import assert from 'node:assert/strict'
import test from 'node:test'
import { pollGmail } from '../src/gmail/poll.ts'
import { parseMailCommand } from '../src/mailCommand/parseMailCommand.ts'
import { fakeEnv, MemoryIntake, subject, token } from './gmail-probe.ts'

const shop = '表追加,店舗,架空店,35.25,-140'
const product = "表追加,商品,001,'架空パン',120.50,99.9,0,'2000-02-29','23:59:59','00:00:00'"
const plain = (body = shop) => ({
  mimeType: 'text/plain', body: { data: Buffer.from(body).toString('base64url') },
})
const html = { ...plain(), mimeType: 'text/html' }
const mixed = (...parts: unknown[]) => ({ mimeType: 'multipart/mixed', body: {}, parts })
const detail = (id: string, part: object = plain(), headers = [subject]) =>
  ({ id, payload: { ...part, headers } })
const page = (...ids: string[]) => ({ messages: ids.map(id => ({ id })) })

function fixture(...responses: unknown[]) {
  const calls: URL[] = []
  const request: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, 'manual')
    if (init.method === 'POST') {
      assert.equal(url, 'https://oauth2.googleapis.com/token')
      return Response.json(token)
    }
    assert.equal(init.method, 'GET')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fake-access')
    const target = new URL(String(url))
    assert.equal(target.origin, 'https://gmail.googleapis.com')
    calls.push(target)
    const item = responses.shift()
    if (item instanceof Error) throw item
    if (typeof item === 'function') return item(init.signal)
    return item instanceof Response ? item : Response.json(item)
  }
  return { request, calls, env: fakeEnv, mailboxId: 'box', intake: new MemoryIntake() }
}

test('空ページ、重複、件名完全一致、入れ子の日本語本文を #82 に渡す', async () => {
  const nextPageToken = 'a+/&q=other#'
  const f = fixture({ nextPageToken }, page('x','x','y','a','b','c'),
    detail('x'), detail('y', mixed({ ...mixed(html, plain(product)), mimeType: 'multipart/alternative' })),
    detail('a', plain(), []), detail('b', plain(), [subject, subject]),
    detail('c', plain(), [{ name: 'subject', value: 'SDGS ' }]))
  const result = await pollGmail(f)
  assert.deepEqual(result.errors, [])
  assert.equal(result.received, 2)
  assert.equal(f.calls[1].searchParams.get('pageToken'), nextPageToken)
  assert.match(f.calls[1].searchParams.get('q')!, /subject:SDGS/)
  assert.equal(f.calls[2].pathname, '/gmail/v1/users/me/messages/x')
  assert.equal(f.calls[2].searchParams.get('format'), 'full')
  assert.deepEqual([...f.intake.jobs.values()].map(m => parseMailCommand(m.subject, m.body).kind),
    ['shop', 'product'])
})

test('並行受付、後続失敗でも仕事を保持し、別受信箱は独立', async () => {
  const f = fixture(page('x'), detail('x'), page('x'), page('x'), detail('x'))
  const other = fixture(page('x'), detail('x'))
  const results = await Promise.all([pollGmail(f), pollGmail({ ...other, intake: f.intake })])
  assert.equal(results[0].received + results[1].received, 1)
  const consume = async () => {
    for (const [key, job] of f.intake.jobs) {
      await Promise.reject(new Error('downstream-' + job.messageId))
      f.intake.jobs.delete(key)
    }
  }
  await assert.rejects(consume(), /downstream-x/)
  assert.equal((await pollGmail(f)).received, 0)
  assert.equal(f.calls.length, 3)
  assert.equal((await pollGmail({ ...f, mailboxId: 'other' })).received, 1)
  assert.equal(f.intake.jobs.size, 2)
})

test('詳細取得の途中失敗は次回再開、受付失敗は次の走査で復旧', async () => {
  const f = fixture(page('a','b'), detail('a'), new Response(null, { status: 503 }),
    detail('b'), page('a','b'), detail('b'))
  const first = await pollGmail(f)
  assert.equal(first.received, 1)
  assert.deepEqual(first.errors, ['google_unavailable'])
  const enqueue = f.intake.enqueueOnce.bind(f.intake)
  f.intake.enqueueOnce = async () => { throw new Error('private') }
  assert.deepEqual((await pollGmail({ ...f, cursor: first.resume })).errors, ['intake'])
  f.intake.enqueueOnce = enqueue
  assert.equal((await pollGmail(f)).received, 1)
  assert.equal(f.intake.jobs.size, 2)
})

test('ページ途中と空ページの上限から再開', async () => {
  const f = fixture({ ...page(...Array(19).fill('a')), nextPageToken: 't' }, detail('a'),
    page('b','c'), detail('b'), detail('c'))
  const first = await pollGmail(f)
  assert.deepEqual(first.resume?.pending, ['c'])
  assert.equal((await pollGmail({ ...f, cursor: first.resume })).received, 1)
  const g = fixture(...Array.from('12345', nextPageToken => ({ nextPageToken })), page('x'), detail('x'))
  const limited = await pollGmail(g)
  assert.equal(limited.pages, 5)
  assert.equal((await pollGmail({ ...g, cursor: limited.resume })).received, 1)
  assert.equal(g.calls[5].searchParams.get('pageToken'), '5')
})

test('不正な応答、認証不足、循環、通信失敗を固定コードにする', async t => {
  const logs = (['log', 'warn', 'error', 'info', 'debug'] as const)
    .map(method => t.mock.method(console, method, () => {}))
  assert.deepEqual((await pollGmail({ ...fixture(), env: {} })).errors, ['auth'])
  const cases: [string, unknown[]][] = [
    ['structure', [page('../private')]], ['structure', [page('a'), detail('b')]],
    ['structure', [{}]], ['json', [new Response('private')]],
    ['response_size', [new Response('x'.repeat(262145))]],
    ['cycle', [{ nextPageToken: 'a' }, { nextPageToken: 'a' }]],
    ['network', [new Error('private')]],
    ['timeout', [() => new Promise(() => {})]],
  ]
  for (const [status, code] of Object.entries({
    302: 'redirect', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found',
    429: 'rate_limited', 500: 'google_unavailable', 503: 'google_unavailable',
  })) cases.push([code, [new Response('private', { status: Number(status) })]])
  for (const [code, inputs] of cases) {
    const f = fixture(...inputs)
    const result = await pollGmail({ ...f, timeoutMs: 20 })
    assert.deepEqual(result.errors, [code])
    assert.doesNotMatch(JSON.stringify(result), /private|fake/)
    assert.equal(f.calls.length, inputs.length)
  }
  for (const log of logs) assert.equal(log.mock.callCount(), 0)
})

test('MIMEの拒否条件と4096文字境界', async () => {
  let deep: object = plain()
  for (let i = 0; i < 6; i++) deep = mixed(deep)
  const cases: [string, object][] = [
    ['mime', html], ['mime', plain('')], ['mime', mixed(plain(), plain())],
    ['mime', mixed(plain(), { ...plain(), filename: 'file' })],
    ['mime', mixed({ ...plain(), headers: [{ name: 'Content-Disposition', value: 'attachment' }] })],
    ['mime', { ...plain(), body: { data: 'YQ', attachmentId: 'x' } }],
    ['mime', { ...mixed(plain()), mimeType: 'message/rfc822' }], ['mime', deep],
    ['body_size', plain('あ'.repeat(4097))],
  ]
  for (const data of ['%+', '_w', 'YQ=', 'YR']) cases.push(['decode', { ...plain(), body: { data } }])
  for (const [code, part] of cases) {
    const f = fixture(page('a'), detail('a', part))
    assert.deepEqual((await pollGmail(f)).errors, [code])
    assert.equal(f.intake.jobs.size, 0)
  }
  assert.equal((await pollGmail(fixture(page('x'), detail('x', plain('あ'.repeat(4096)))))).received, 1)
})
