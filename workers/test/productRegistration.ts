import assert from 'node:assert/strict'
import { claimMailbox } from '../src/gmail/d1.ts'
import { registerMail, registerShop } from '../src/gmail/registerShop.ts'
import type { ProductPermission } from '../src/gmail/registerProduct.ts'
import { respondToReadApi } from '../src/readApi/handleReadApi.ts'
import { fakeEnv, subject, token } from './gmail-probe.ts'

export async function checkProducts(db: D1Database, legacyBox: string) {
  const shopId = await db.prepare(
    "SELECT shop_id FROM intake_jobs WHERE mailbox_id='shops' AND message_id='first'").first<string>('shop_id')
  assert.ok(shopId)
  const box = await claimMailbox(db, 'products')
  assert.ok(box)
  const product: ProductPermission = {
    authorize: async () => ({ shopId }),
    permitPublication: async () => true,
  }
  const valid = `表追加,商品,${shopId},架空パン,500,320,2,2026-12-31,08:30,10:00:05`
  async function setup(messageId: string, body = valid) {
    const mailboxId = messageId === 'legacy' ? legacyBox : 'products'
    if (messageId !== 'legacy') {
      await box!.intake.enqueueOnce({ mailboxId, messageId, subject: 'SDGS', body })
    }
    const request: typeof fetch = async (_, init) => init?.method === 'POST' ? Response.json(token)
      : Response.json({ id: messageId, payload: { headers: [subject], mimeType: 'text/plain',
        body: { data: Buffer.from(body).toString('base64url') } } })
    return { mailboxId, messageId, env: fakeEnv, request, product,
      sender: { authorize: async () => 'allow' as const }, permitPublication: async () => true }
  }
  const job = (id: string) => db.prepare(
    "SELECT * FROM intake_jobs WHERE mailbox_id='products' AND message_id=?").bind(id).first()
  const count = () => db.prepare('SELECT count(*) AS n FROM discounts WHERE shop_id=?').bind(shopId).first('n')
  const expire = (id: string) => db.prepare(
    "UPDATE intake_jobs SET lease_until=0 WHERE mailbox_id='products' AND message_id=?").bind(id).run()

  const legacy = await setup('legacy')
  assert.equal(await registerShop(db, legacy), 'unavailable')
  assert.equal(await registerMail(db, legacy), 'succeeded')
  assert.equal(await registerMail(db, legacy), 'unavailable')
  const row = await db.prepare("SELECT * FROM intake_jobs WHERE id='legacy'").first()
  assert.equal(row?.shop_id, null)
  assert.match(String(row?.discount_id), /^[a-f0-9-]{36}$/)
  const saved = await db.prepare(`SELECT shop_id,subject,regular_price,discount_price,stock,starts_at,ends_at
    FROM discounts WHERE id=?`).bind(row?.discount_id).first()
  assert.deepEqual(saved, { shop_id: shopId, subject: '架空パン', regular_price: 500,
    discount_price: 320, stock: 2, starts_at: '2026-12-30T23:30:00Z', ends_at: '2026-12-31T01:00:05Z' })
  for (const [regular, discount, stock] of [
    [null, 0, 1], [10, 11, 0], [10, 1.5, 1], [10, 1, -1], [10, 1, 9007199254740992],
  ]) {
    await assert.rejects(db.prepare(`UPDATE discounts SET regular_price=?, discount_price=?, stock=?
      WHERE id=?`).bind(regular, discount, stock, row?.discount_id).run(), /CHECK constraint/)
  }
  await assert.rejects(db.prepare("UPDATE intake_jobs SET shop_id=? WHERE id='legacy'")
    .bind(shopId).run(), /constraint/i)
  await assert.rejects(db.prepare("UPDATE intake_jobs SET discount_id=NULL WHERE id='legacy'")
    .run(), /CHECK constraint/)
  for (const [time, visible] of [['30T23:29:59', false], ['30T23:30:00', true],
    ['31T01:00:04', true], ['31T01:00:05', false], ['31T01:00:06', false]] as const) {
    const res = await respondToReadApi(new Request('http://localhost/api/v1/discounts'),
      { database: db, now: new Date('2026-12-' + time + 'Z') })
    assert.equal(res?.status, 200)
    const json = await res!.text()
    assert.equal(json.includes(String(row?.discount_id)), visible)
    assert.doesNotMatch(json, /regular_?price|discount_?price|stock|message_id|claim_token/i)
  }
  assert.equal(await count(), 1)
  for (const [id, from, to] of [
    ['missing', shopId, 'absent'], ['blank', '架空パン', ' '], ['long', '架空パン', 'あ'.repeat(121)],
    ['negative', '500', '-1'], ['over', '320', '501'], ['stock', ',2,', ',1.5,'],
    ['overflow', ',2,', ',9007199254740992,'], ['date', '12-31', '02-30'],
    ['time', '08:30', '24:00'], ['equal', '10:00:05', '08:30:00'],
  ]) {
    assert.equal(await registerMail(db, await setup(id, valid.replace(from, to))), 'rejected', id)
  }
  for (const [id, body] of [['decimal', valid.replace('320', '320.0')],
    ['overnight', valid.replace('08:30', '23:00')], ['duplicate', valid.replace('320', '300')]]) {
    const options = await setup(id, body)
    assert.equal(await registerMail(db, options), 'held')
    assert.equal((await job(id))?.error_code, id)
    assert.equal(await registerMail(db, options), 'unavailable')
  }
  const other = await db.prepare("SELECT shop_id FROM intake_jobs WHERE id='saved'").first<string>('shop_id')
  assert.ok(other)
  assert.equal(await registerMail(db, await setup('cross', valid.replace(shopId, other))), 'rejected')
  assert.equal((await job('cross'))?.error_code, 'access')
  const denied = await setup('denied')
  const changed = await setup('changed')
  assert.equal(await registerShop(db, changed), 'held')
  const shopMail = await setup('changed', '表追加,店舗,変更後,31,131')
  assert.equal(await registerMail(db, shopMail), 'rejected')
  assert.equal((await job('changed'))?.error_code, 'invalid')
  assert.equal(await registerShop(db, denied), 'held')
  assert.equal(await registerMail(db, { ...denied, product: { ...product, authorize: async () => 'unknown' } }), 'rejected')
  const hidden = await setup('hidden', valid.replace('架空パン', 'PRIVATE_BODY'))
  assert.equal(await registerShop(db, hidden), 'held')
  assert.equal(await registerMail(db, { ...hidden, product: { authorize: product.authorize } }), 'held')
  assert.equal((await job('hidden'))?.error_code, 'publication')
  assert.equal(await registerMail(db, hidden), 'unavailable')
  assert.equal(await count(), 1)

  const race = await setup('race', valid.replace('架空パン', '架空Ｂ'))
  const rival = await setup('rival', valid.replace('架空パン', '架空Ｂ'))
  assert.deepEqual((await Promise.all([race, race, rival].map(o => registerMail(db, o)))).sort(),
    ['held', 'succeeded', 'unavailable'])
  const stale = await setup('expired', valid.replace('架空パン', '架空Ｃ'))
  for (let i = 0; i < 5; i++) {
    assert.equal(await registerMail(db, { ...stale, product: { ...product, permitPublication: async () => {
      await expire('expired')
      return true
    } } }), 'lost')
  }
  assert.equal(await registerMail(db, stale), 'unavailable')
  assert.equal((await job('expired'))?.error_code, 'attempt_limit')
  assert.equal(await count(), 2)

  const retry = await setup('retry', valid.replace('架空パン', '架空Ｄ'))
  await db.prepare("CREATE TRIGGER stop_product BEFORE INSERT ON discounts BEGIN SELECT RAISE(ABORT,'stop_product'); END").run()
  await assert.rejects(registerMail(db, retry), /stop_product/)
  await db.prepare('DROP TRIGGER stop_product').run()
  assert.equal((await job('retry'))?.state, 'running')
  assert.equal((await job('retry'))?.discount_id, null)
  assert.equal(await count(), 2)
  await expire('retry')
  const lost = new Proxy(db, {
    get(target, key) {
      if (key === 'batch') return async (statements: D1PreparedStatement[]) => {
        await target.batch(statements)
        throw new Error('response_lost')
      }
      return target.prepare.bind(target)
    },
  })
  await assert.rejects(registerMail(lost, retry), /response_lost/)
  assert.equal((await job('retry'))?.state, 'succeeded')
  assert.equal(await registerMail(db, retry), 'unavailable')
  assert.equal(await count(), 3)
  // 遅延外部キー違反はローカル D1 で internal error になる場合がある。確定後の値を検査する。
  await assert.rejects(db.prepare("UPDATE intake_jobs SET discount_id='missing' WHERE id='legacy'").run())
  assert.equal(await db.prepare("SELECT discount_id FROM intake_jobs WHERE id='legacy'").first('discount_id'),
    row?.discount_id)
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, [])
}
