import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { getPlatformProxy } from 'wrangler'
import { claimMailbox, pollLocal } from '../src/gmail/d1.ts'
import { pollGmail } from '../src/gmail/poll.ts'
import { handleRequest } from '../src/index.ts'
import { fakeEnv, subject, token } from './gmail-probe.ts'
import { checkRegistration } from './shopRegistration.ts'
import { checkProducts } from './productRegistration.ts'

const page = (...ids: string[]) => ({ messages: ids.map(id => ({ id })) })
const detail = (id: string) => ({
  id, payload: { headers: [subject], mimeType: 'text/plain',
    body: { data: Buffer.from('PRIVATE_BODY').toString('base64url') } },
})
function mock(mailboxId: string, ...queue: unknown[]) {
  const request: typeof fetch = async (_, init) => {
    if (init?.method === 'POST') return Response.json(token)
    const item = queue.shift()
    if (!item) throw new Error('network')
    return item instanceof Response ? item : Response.json(item)
  }
  return { mailboxId, request, env: fakeEnv }
}

test('開発 seed 入りローカル D1 で受付、再起動、占有と公開範囲を確認', { timeout: 180000 }, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gmail-d1-'))
  const cwd = path.resolve(import.meta.dirname, '..')
  function apply(file: string) {
    execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js',
      'd1', 'execute', 'DB', '--local', '--persist-to', dir, '--file', file],
    { cwd, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
  }
  const open = () => getPlatformProxy<{ DB: D1Database }>({
    configPath: path.join(cwd, 'wrangler.jsonc'), remoteBindings: false, persist: { path: path.join(dir, 'v3') },
  })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  apply('migrations/0001_initial.sql')
  apply('seeds/development.sql')
  let proxy = await open()
  let db = proxy.env.DB
  const rows = async (table: string) => (await db.prepare('SELECT * FROM ' + table + ' ORDER BY 1').all()).results
  const state = (id: string) => db.prepare('SELECT * FROM gmail_poll_state WHERE mailbox_id=?').bind(id).first()
  const run = (sql: string) => db.prepare(sql).run()
  const ready = () => run('UPDATE gmail_poll_state SET next_run_at=0')
  try {
    const shops = await rows('shops')
    const discounts = await rows('discounts')
    assert.deepEqual([shops.length, discounts.length], [4, 8])
    await proxy.dispose()
    apply('migrations/0002_gmail_intake.sql')
    proxy = await open()
    db = proxy.env.DB
    const logs = (['log', 'warn', 'error', 'info', 'debug'] as const).map(k =>
      t.mock.method(console, k, () => {}))
    const box = 'PRIVATE_BOX'
    const first = await pollLocal(db, mock(box, { ...page('a', 'b'), nextPageToken: 'next' }, detail('a')))
    assert.equal(first?.received, 1)
    assert.deepEqual(first?.errors, ['network'])
    assert.equal(await pollLocal(db, mock(box)), null)
    await proxy.dispose()
    proxy = await open()
    db = proxy.env.DB
    assert.equal((await state(box))?.pending, '["b"]')
    assert.equal((await state(box))?.recent, '["next"]')
    assert.equal((await state(box))?.next_page_token, 'next')
    await ready()
    assert.equal((await pollLocal(db, mock(box, detail('b'), new Response(null, { status: 400 }))))?.received, 1)
    assert.equal((await state(box))?.next_page_token, null)
    await ready()
    assert.deepEqual((await pollLocal(db, mock(box, page('a', 'b'))))?.errors, [])
    assert.equal((await pollLocal(db, mock('other', page('a'), detail('a'))))?.received, 1)
    assert.equal((await rows('intake_jobs')).length, 3)

    const claims = await Promise.all([claimMailbox(db, 'race'), claimMailbox(db, 'race')])
    assert.equal(claims.filter(Boolean).length, 1)
    const old = claims.find(Boolean)!
    const mail = { mailboxId: 'race', messageId: 'x', body: 'PRIVATE_BODY', subject: 'SDGS' }
    const enqueue = () => old.intake.enqueueOnce(mail)
    assert.deepEqual((await Promise.all([enqueue(), enqueue()])).sort(), ['duplicate', 'received'])
    assert.equal(await enqueue(), 'duplicate')
    await run("UPDATE gmail_poll_state SET lease_until=0 WHERE mailbox_id='race'")
    await assert.rejects(old.intake.enqueueOnce({ ...mail, messageId: 'late' }), /lease_lost/)
    const current = await claimMailbox(db, 'race')
    assert.ok(current)
    const scanned = await pollGmail({ ...mock('race', page('x')), ...current })
    await assert.rejects(old.finish(scanned), /lease_lost/)
    await current.finish(scanned)
    await assert.rejects(current.finish(scanned), /lease_lost/)

    await assert.rejects(run("DELETE FROM gmail_poll_state WHERE mailbox_id='race'"), /FOREIGN KEY/)
    await assert.rejects(run("UPDATE intake_jobs SET message_id=NULL"), /NOT NULL/)
    await assert.rejects(run("UPDATE intake_jobs SET state='succeeded'"), /CHECK/)
    await assert.rejects(run("UPDATE intake_jobs SET message_id='same'"), /UNIQUE/)
    await assert.rejects(run("UPDATE gmail_poll_state SET pending='{}'"), /CHECK/)
    assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, [])
    const lost = await claimMailbox(db, 'lost')
    assert.ok(lost)
    const interrupted = await pollGmail({
      ...mock('lost', page('z'), detail('z')), cursor: lost.cursor,
      intake: {
        ...lost.intake,
        async enqueueOnce(value) {
          await lost.intake.enqueueOnce(value)
          throw new Error('response_lost')
        },
      },
    })
    assert.deepEqual(interrupted.resume?.pending, ['z'])
    await lost.finish(interrupted)
    await ready()
    const replay = await pollLocal(db, mock('lost'))
    assert.deepEqual(replay?.errors, [])
    assert.equal(replay?.received, 0)
    assert.equal((await rows('intake_jobs')).filter(r => r.mailbox_id === 'lost').length, 1)

    // 受付後、位置保存の前に占有が失効。次の実行は旧位置から重複を照合する。
    const expired = await claimMailbox(db, 'expired')
    assert.ok(expired)
    const completed = await pollGmail({ ...mock('expired', page('y'), detail('y')), ...expired })
    assert.equal(completed.received, 1)
    await run("UPDATE gmail_poll_state SET lease_until=0 WHERE mailbox_id='expired'")
    await assert.rejects(expired.finish(completed), /lease_lost/)
    const again = await pollLocal(db, mock('expired', page('y')))
    assert.deepEqual(again, { pages: 1, examined: 1, received: 0, errors: [] })

    const limit = Array.from({ length: 20 }, (_, i) => 'id' + i)
    await pollLocal(db, mock('limit', { ...page(...limit), nextPageToken: 'more' }, ...limit.map(detail)))
    assert.equal((await state('limit'))?.next_page_token, 'more')
    assert.equal((await pollLocal(db, mock('limit', page('end'), detail('end'))))?.received, 1)
    const clock = Date.now()
    const now = t.mock.method(Date, 'now')
    const timed = mock('time', page('one', 'two'), detail('one'))
    const lease = await claimMailbox(db, 'time')
    assert.ok(lease)
    const timeout = await pollGmail({
      ...timed, cursor: lease.cursor,
      intake: {
        ...lease.intake,
        async enqueueOnce(value) {
          const result = await lease.intake.enqueueOnce(value)
          now.mock.mockImplementation(() => clock + 31000)
          return result
        },
      },
    })
    now.mock.restore()
    await lease.finish(timeout)
    assert.deepEqual(timeout?.errors, ['deadline'])
    assert.equal((await state('time'))?.pending, '["two"]')
    assert.equal((await pollLocal(db, mock('time', detail('two'))))?.received, 1)

    for (const header of ['600', new Date(Date.now() + 600000).toUTCString()]) {
      await pollLocal(db, mock('rate', new Response(null, { status: 429, headers: { 'Retry-After': header } })))
      assert.ok(Number((await state('rate'))?.next_run_at) >= Date.now() / 1000 + 590)
      await ready()
    }
    for (let i = 0; i < 3; i++) {
      await pollLocal(db, mock('rate', new Response(null, { status: 503 })))
      await ready()
    }
    assert.equal(await claimMailbox(db, 'rate'), null)
    await pollLocal(db, mock('auth', new Response(null, { status: 401 })))
    await ready()
    assert.equal(await claimMailbox(db, 'auth'), null)
    await pollLocal(db, mock('bad', page('bad'), {
      id: 'bad', payload: { headers: [subject], mimeType: 'text/plain', body: {} },
    }))
    assert.deepEqual((await pollLocal(db, mock('bad', page('bad'))))?.errors, [])
    assert.equal((await rows('intake_jobs')).find(r => r.mailbox_id === 'bad')?.state, 'rejected')

    assert.deepEqual(await rows('shops'), shops)
    assert.deepEqual(await rows('discounts'), discounts)
    const stored = [await rows('intake_jobs'), await rows('gmail_poll_state'),
      logs.map(l => l.mock.calls.map(c => c.arguments))]
    assert.doesNotMatch(JSON.stringify(stored), /PRIVATE_BODY|fake-access|fake-client|fake-secret|fake-refresh/)
    const jobs = await rows('intake_jobs')
    await proxy.dispose()
    apply('migrations/0003_shop_registration.sql')
    proxy = await open()
    db = proxy.env.DB
    assert.deepEqual(await rows('intake_jobs'), jobs.map(row => ({ ...row, shop_id: null })))
    await db.prepare(`INSERT INTO intake_jobs
      (id,source,mailbox_id,message_id,state,processed_at,attempts,shop_id,error_code) VALUES
      ('saved','gmail',?,'saved','succeeded',unixepoch(),1,?,NULL),
      ('legacy','gmail',?,'legacy','held',unixepoch(),1,NULL,'product')`)
      .bind(box, shops[0].id, box).run()
    const before = await rows('intake_jobs')
    await proxy.dispose()
    apply('migrations/0004_product_registration.sql')
    proxy = await open()
    db = proxy.env.DB
    assert.deepEqual(await rows('intake_jobs'), before.map(row => ({
      ...row, discount_id: null, product_only: Number(row.id === 'legacy'),
    })))
    for (const endpoint of ['shops', 'discounts', 'intake_jobs', 'gmail_poll_state']) {
      const response = await handleRequest(new Request('http://localhost/api/v1/' + endpoint), { DB: db })
      assert.equal(response.status, endpoint.includes('_') ? 404 : 200)
      assert.doesNotMatch(await response.text(), /PRIVATE_BOX|message_id|claim_token/)
    }
    await t.test('店舗登録、公開制御、競合と原子的な確定', () => checkRegistration(db))
    assert.deepEqual((await rows('shops')).filter(row => shops.some(old => old.id === row.id)), shops)
    assert.deepEqual(await rows('discounts'), discounts.map(row => ({
      ...row, regular_price: null, discount_price: null, stock: null,
    })))
    await t.test('商品登録、旧保留の再処理、公開期間と障害復旧', () => checkProducts(db, box))
    assert.doesNotMatch(JSON.stringify([await rows('intake_jobs'), await rows('discounts'),
      logs.map(l => l.mock.calls.map(c => c.arguments))]), /PRIVATE_BODY|fake-access|fake-client|fake-secret|fake-refresh/)
  } finally {
    await proxy.dispose()
  }
})
