import assert from 'node:assert/strict'
import { claimMailbox } from '../src/gmail/d1.ts'
import { registerShop, shopData, type SenderAuthorization } from '../src/gmail/registerShop.ts'
import { handleRequest } from '../src/index.ts'
import { fakeEnv, subject, token } from './gmail-probe.ts'

export async function checkRegistration(db: D1Database) {
  const command = { kind: 'shop', name: '架空Ａ', latitude: -90, longitude: 180 } as const
  assert.equal(shopData(command)?.search, '架空a')
  assert.ok(shopData({ ...command, name: '🍞'.repeat(100) }))
  assert.equal(shopData({ ...command, name: '🍞'.repeat(101) }), null)
  for (const patch of [{ name: '　' }, { latitude: NaN }, { latitude: -91 },
    { longitude: Infinity }, { longitude: -181 }]) {
    assert.equal(shopData({ ...command, ...patch }), null)
  }

  const mailboxId = 'shops'
  const box = await claimMailbox(db, mailboxId)
  assert.ok(box)
  const valid = '表追加,店舗,架空Ａ,35,139'
  const sender: SenderAuthorization = { authorize: async () => 'allow' }
  async function setup(messageId: string, body = valid) {
    const key = { mailboxId, messageId }
    assert.equal(await box!.intake.enqueueOnce({ ...key, subject: 'SDGS', body }), 'received')
    const request: typeof fetch = async (url, init) => {
      if (init?.method === 'POST') return Response.json(token)
      assert.ok(String(url).includes('/messages/' + messageId + '?'))
      return Response.json({ id: messageId, payload: {
        headers: [subject, { name: 'From', value: 'shop@example.invalid' }],
        mimeType: 'text/plain', body: { data: Buffer.from(body).toString('base64url') },
      } })
    }
    return { ...key, env: fakeEnv, request, sender, permitPublication: async () => true }
  }
  const job = (id: string) => db.prepare(
    'SELECT * FROM intake_jobs WHERE mailbox_id=? AND message_id=?').bind(mailboxId, id).first()
  const expire = (id: string) => db.prepare(
    'UPDATE intake_jobs SET lease_until=0 WHERE mailbox_id=? AND message_id=?').bind(mailboxId, id).run()
  const count = () => db.prepare('SELECT count(*) AS n FROM shops').first('n')

  for (const decision of ['deny', 'unknown'] as const) {
    assert.equal(await registerShop(db, { ...await setup(decision),
      sender: { authorize: async () => decision } }), 'rejected')
    assert.equal((await job(decision))?.error_code, 'access')
  }
  assert.equal(await registerShop(db, { ...await setup('private'), permitPublication: undefined }), 'held')
  assert.equal((await job('private'))?.error_code, 'publication')
  assert.equal(await registerShop(db, await setup('bad', '表追加,店舗,架空Ａ,91,0')), 'rejected')
  assert.equal(await count(), 4)

  const first = await setup('first')
  assert.deepEqual((await Promise.all([registerShop(db, first), registerShop(db, first)])).sort(),
    ['succeeded', 'unavailable'])
  const id = String((await job('first'))?.shop_id)
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  const response = await handleRequest(new Request('http://localhost/api/v1/shops/' + id), { DB: db })
  assert.equal(response.status, 200)
  assert.equal((await response.json<{ name: string }>()).name, '架空Ａ')
  for (const [key, body] of [['same', '表追加,店舗,架空a,1,2'], ['coords', '表追加,店舗,別店,35,139']]) {
    assert.equal(await registerShop(db, await setup(key, body)), 'held')
    assert.equal((await job(key))?.error_code, 'duplicate')
  }
  assert.equal(await count(), 5)

  const stale = await setup('stale', '表追加,店舗,旧試行,10,11')
  assert.equal(await registerShop(db, { ...stale, permitPublication: async () => {
    await expire('stale')
    await db.prepare("UPDATE intake_jobs SET claim_token='new', lease_until=unixepoch()+60 WHERE mailbox_id='shops' AND message_id='stale'").run()
    return true
  } }), 'lost')
  assert.equal((await job('stale'))?.claim_token, 'new')
  assert.equal(await count(), 5)

  const retry = await setup('retry', '表追加,店舗,再試行,20,21')
  await db.prepare("CREATE TRIGGER stop_insert BEFORE INSERT ON shops BEGIN SELECT RAISE(ABORT, 'stop_insert'); END").run()
  await assert.rejects(registerShop(db, retry), /stop_insert/)
  await db.prepare('DROP TRIGGER stop_insert').run()
  const rolledBack = await job('retry')
  assert.equal(rolledBack?.state, 'running')
  assert.equal(rolledBack?.shop_id, null)
  assert.equal(rolledBack?.processed_at, null)
  assert.equal(await count(), 5)
  await expire('retry')
  // D1 が確定した後に呼び出し元へ応答が届かなかった場合。
  const lostResponse = new Proxy(db, {
    get(target, key) {
      if (key === 'batch') return async (statements: D1PreparedStatement[]) => {
        await target.batch(statements)
        throw new Error('response_lost')
      }
      return target.prepare.bind(target)
    },
  })
  await assert.rejects(registerShop(lostResponse, retry), /response_lost/)
  assert.equal((await job('retry'))?.state, 'succeeded')
  assert.equal(await registerShop(db, retry), 'unavailable')
  assert.equal(await count(), 6)
}
