// workers から node --test test/gmailDisplay.mjs。CHROME_BIN 指定時だけ実画面も検証。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { getPlatformProxy } from 'wrangler'
import { getShops, getShopListOrigin } from '../../frontend/src/api/shops.ts'
import { getDiscounts, getDiscountListOrigin } from '../../frontend/src/api/discounts.ts'
import { pollLocal } from '../src/gmail/d1.ts'
import { registerMail } from '../src/gmail/registerShop.ts'
import { respondToReadApi } from '../src/readApi/handleReadApi.ts'
import { fakeEnv, subject, token } from './gmail-probe.ts'

const run = promisify(execFile)
const privateData = /fake-(access|secret|client|refresh)|表追加|private89|claim_token|intake_jobs|message_id|page_token|permitPublication/i

test('架空メールから同じ一時 D1 の通常一覧へ', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'display-'))
  let proxy
  t.after(async () => {
    await proxy?.dispose()
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  for (const file of ['0001_initial', '0002_gmail_intake', '0003_shop_registration', '0004_product_registration']) {
    await run(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'DB',
      '--local', '--persist-to', dir, '--file', 'migrations/' + file + '.sql'],
    { env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
  }
  proxy = await getPlatformProxy({ remoteBindings: false, persist: { path: path.join(dir, 'v3') } })
  const db = proxy.env.DB
  const mailboxId = 'private89box'
  let now = new Date('2026-12-31T00:00:00Z')
  let offline = false
  const calls = []
  const server = createServer(async (req, res) => {
    try {
      if (req.url.startsWith('/api/')) {
        calls.push(req.url)
        if (offline) return res.writeHead(503).end()
        const response = await respondToReadApi(new Request(base + req.url), { database: db, now })
        const json = await response.text()
        assert.doesNotMatch(json, privateData)
        return res.writeHead(response.status, { 'Content-Type': 'application/json' }).end(json)
      }
      // Chrome の最小ウィンドウ幅に左右されないよう同一オリジンの枠で測る。
      if (/^\/(390|800|1280)$/.test(req.url)) {
        return res.setHeader('Content-Type', 'text/html; charset=utf-8').end(
          `<iframe src="/" width="${req.url.slice(1)}" height="844"></iframe>
           <script>
             const frame = document.querySelector('iframe')
             const timer = setInterval(() => {
               const page = frame.contentDocument
               if (page.querySelector('.shop-name') || page.body?.innerText.includes('取得に失敗')) {
                 clearInterval(timer)
                 document.body.replaceChildren(page.querySelector('main').cloneNode(true))
                 document.body.dataset.width = page.body.dataset.width
               }
             }, 50)
           </script>`)
      }
      if (req.url === '/') {
        const html = await readFile(path.join(dir, 'site/index.html'), 'utf8')
        return res.setHeader('Content-Type', 'text/html; charset=utf-8').end(html +
          `<script>
            onload = () => {
              document.body.dataset.width = innerWidth
              const timer = setInterval(() => {
                const button = document.querySelector('button')
                if (button) {
                  clearInterval(timer)
                  button.click()
                }
              }, 50)
            }
          </script>`)
      }
      if (!/^\/assets\/[\w-]+\.(css|js)$/.test(req.url)) return res.writeHead(404).end()
      res.setHeader('Content-Type', req.url.endsWith('.js') ? 'text/javascript' : 'text/css')
      res.end(await readFile(path.join(dir, 'site', req.url)))
    } catch {
      res.writeHead(500).end()
    }
  })
  t.after(() => server.close())
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  process.env.VITE_DATA_SOURCE = 'api'
  process.env.VITE_API_BASE_URL = base
  const logs = ['log', 'warn', 'error', 'info', 'debug'].map(k => t.mock.method(console, k, () => {}))
  let shopId
  async function mail(id, body, expected, mode = '') {
    const messageId = 'private89' + id
    let authenticated = false
    const request = async (url, init) => {
      if (init?.method === 'POST') {
        authenticated = true
        return Response.json(token)
      }
      assert.ok(authenticated)
      if (!String(url).includes('/messages/')) return Response.json({ messages: [{ id: messageId }] })
      assert.ok(String(url).includes('/messages/' + messageId + '?'))
      return Response.json({ id: messageId, payload: { mimeType: 'text/plain',
        headers: [mode === 'subject' ? { ...subject, value: 'other' } : subject],
        body: { data: Buffer.from(body).toString('base64url') } } })
    }
    const options = { mailboxId, messageId, request, env: fakeEnv }
    await db.prepare('UPDATE gmail_poll_state SET next_run_at=0').run()
    const poll = await pollLocal(db, options)
    assert.deepEqual(poll.errors, [])
    assert.equal(poll.received, ['subject', 'repeat'].includes(mode) ? 0 : 1)
    const job = () => db.prepare('SELECT * FROM intake_jobs WHERE message_id=?').bind(messageId).first()
    assert.ok(await job())
    const permitPublication = async () => mode !== 'hold'
    const result = await registerMail(db, { ...options, permitPublication,
      sender: { authorize: async () => mode === 'deny' ? 'deny' : 'allow' },
      product: { authorize: async () => ({ shopId }), permitPublication } })
    assert.equal(result, expected, id)
    return job()
  }
  const shop = '表追加,店舗,架空星雲店,35.25,139.5'
  shopId = (await mail('shop', shop, 'succeeded')).shop_id
  assert.match(shopId, /^[a-f0-9-]{36}$/)
  const product = `表追加,商品,${shopId},架空星パン,500,320,2,2026-12-31,08:30,10:00`
  const id = (await mail('bread', product, 'succeeded')).discount_id
  assert.match(id, /^[a-f0-9-]{36}$/)
  const other = (await mail('other', '表追加,店舗,架空月店,36,140', 'succeeded')).shop_id
  await mail('zero', product.replace('架空星パン,500,320,2', '架空月パン,0,0,0'), 'succeeded')
  const snapshot = async () => Promise.all(['shops', 'discounts'].map(async table =>
    (await db.prepare('SELECT * FROM ' + table + ' ORDER BY id').all()).results))
  const before = await snapshot()
  for (const status of [0, 401, 403]) {
    const result = await pollLocal(db, {
      mailboxId: 'private89failure' + status, env: fakeEnv,
      request: async (_, init) => {
        if (init?.method === 'POST') return Response.json(token)
        if (!status) throw new Error('network')
        return new Response(null, { status })
      },
    })
    assert.equal(result.received, 0)
    assert.ok(result.errors.length)
    assert.deepEqual(await snapshot(), before)
  }
  for (const [key, body, state = 'rejected', mode] of [
    ['subject', shop, 'unavailable', 'subject'], ['invalid', '不明'], ['sql', 'SELECT 1'],
    ['coords', '表追加,店舗,架空外,91,0'], ['address', '表追加,店舗,架空外,架空町'],
    ['deny', '表追加,店舗,架空外,30,130', 'rejected', 'deny'],
    ['hold', '表追加,店舗,架空外,30,130', 'held', 'hold'],
    ['missing', product.replace(shopId, crypto.randomUUID())], ['cross', product.replace(shopId, other)],
    ['price', product.replace('320', '501')], ['stock', product.replace(',2,', ',-1,')],
    ['date', product.replace('12-31', '02-30')], ['bread', product, 'unavailable', 'repeat'],
    ['copy', product.replace('320', '300'), 'held'],
  ]) {
    await mail(key, body, state, mode)
    assert.deepEqual(await snapshot(), before, key)
  }
  const shops = await getShops()
  assert.equal(getShopListOrigin(shops), 'api')
  assert.equal(shops.length, 2)
  assert.deepEqual(shops.find(s => s.id === shopId),
    { id: shopId, name: '架空星雲店', address: '', latitude: 35.25, longitude: 139.5 })
  for (const [time, count] of [['30T23:29:59', 0], ['30T23:30:00', 2], ['31T00:00:00', 2],
    ['31T01:00:00', 0], ['31T01:00:01', 0]]) {
    now = new Date('2026-12-' + time + 'Z')
    const items = await getDiscounts()
    assert.equal(getDiscountListOrigin(items), 'api')
    assert.equal(items.length, count)
    if (count) {
      assert.deepEqual(items.find(d => d.id === id), { id, shopId, subject: '架空星パン', content: null,
        regularPrice: 500, discountPrice: 320, stock: 2,
        startsAt: '2026-12-30T23:30:00Z', endsAt: '2026-12-31T01:00:00Z' })
      const zero = items.find(d => d.subject === '架空月パン')
      assert.deepEqual([zero.regularPrice, zero.discountPrice, zero.stock], [0, 0, 0])
    }
  }
  assert.deepEqual(await snapshot(), before)
  now = new Date('2026-12-31T00:00:00Z')
  await t.test('Chrome で店舗一覧と取得失敗を確認', { skip: !process.env.CHROME_BIN }, async () => {
    await run(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', path.join(dir, 'site')],
      { cwd: path.resolve('../frontend') })
    for (const width of [390, 1280, 800]) {
      offline = width === 800
      calls.length = 0
      const { stdout } = await run(process.env.CHROME_BIN, ['--headless', '--disable-background-networking',
        '--no-first-run', '--user-data-dir=' + path.join(dir, 'chrome' + width), '--window-size=' + width + ',844',
        '--virtual-time-budget=7000', '--dump-dom', base + '/' + width], { timeout: 45000, encoding: 'utf8' })
      assert.ok(calls.includes('/api/v1/shops'))
      assert.equal(Number(stdout.match(/data-width="(\d+)"/)?.[1]), width)
      assert.doesNotMatch(stdout, privateData)
      assert.match(stdout, /map-placeholder/)
      if (offline) {
        assert.match(stdout, /店舗データの取得に失敗/)
        assert.doesNotMatch(stdout, /class="shop-name"/)
      } else {
        assert.match(stdout, /架空星雲店/)
        assert.match(stdout, /緯度 35.25 \/ 経度 139.5/)
        assert.equal(stdout.match(/class="shop-name"/g)?.length, 2)
        assert.doesNotMatch(stdout, /架空外|架空星パン/)
      }
    }
  })
  offline = true
  await assert.rejects(getShops())
  await assert.rejects(getDiscounts())
  offline = false
  // メール試験後に旧形式の行を追加し、欠損と 0、#99 の取得件数を観測する。
  for (let i = 1; i <= 19; i++) {
    const key = crypto.randomUUID()
    await db.batch([
      db.prepare(`INSERT INTO shops(id,name,name_search,address_search,latitude,longitude,created_at,updated_at)
        SELECT ?,?,?,address_search,latitude,longitude,created_at,updated_at FROM shops WHERE id=?`)
        .bind(key, '架空店' + i, '架空店' + i, shopId),
      db.prepare(`INSERT INTO discounts(id,shop_id,subject,starts_at,ends_at,created_at,updated_at)
        SELECT ?,?,?,starts_at,ends_at,created_at,updated_at FROM discounts WHERE id=?`)
        .bind(crypto.randomUUID(), key, '架空旧品' + i, id),
    ])
    if (i === 1) {
      const legacy = (await getDiscounts()).find(d => d.shopId === key)
      assert.deepEqual([legacy.regularPrice, legacy.discountPrice, legacy.stock], [null, null, null])
    }
  }
  for (const [resource, read] of [['shops', getShops], ['discounts', getDiscounts]]) {
    const page = await (await fetch(base + '/api/v1/' + resource)).json()
    assert.equal(page.total, 21)
    t.diagnostic(resource + ' frontend=' + (await read()).length + '/' + page.total)
  }
  assert.doesNotMatch(JSON.stringify(logs.map(l => l.mock.calls.map(c => c.arguments))), privateData)
})
