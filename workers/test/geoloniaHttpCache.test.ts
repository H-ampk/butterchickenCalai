import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { config } from '@geolonia/normalize-japanese-addresses'
import { unstable_dev } from 'wrangler'
import { withGuardedAddressFetch } from '../src/geocoding/addressFetchGuard.ts'
import { geocodeAddress } from '../src/geocoding/geocodeAddress.ts'
import { normalizeWithGeolonia } from '../src/geocoding/geoloniaAdapter.ts'
import type { ReviewCoordinateRecord } from '../src/geocoding/reviewData.ts'
import type { GeocodeAssessment } from '../src/geocoding/types.ts'

/**
 * 非2xxや壊れた本文をキャッシュせず、試行上限に達したあとも復旧できることを確認する。
 * 公開APIには接続せず、このプロセス内のHTTP応答だけで確認する。
 * ライブラリのキャッシュはプロセス内で残るため、市区町村ごとに一度だけ使う。
 */

const LAT = 34.38552071
const LNG = 132.454471652

const RESIDENTIAL_CSV = [
  'address-data',
  'blk_num,rsdt_num,rsdt_num2,lng,lat',
  `6,34,,${LNG},${LAT}`,
  '',
].join('\n')

type Scripted = {
  status: number
  body: string
  beforeSend?: () => Promise<void>
  beforeEnd?: () => Promise<void>
  onClose?: () => void
}

const queues = new Map<string, Scripted[]>()
const requestTimes = new Map<string, number[]>()

function city(name: string, code: number) {
  return {
    code,
    city: '広島市',
    ward: name,
    city_k: 'ヒロシマシ',
    city_r: 'Hiroshima',
    ward_k: 'テスト',
    ward_r: 'Test',
    point: [LNG, LAT],
  }
}

const cities = [
  city('中区', 34101),
  city('東区', 34102),
  city('南区', 34103),
  city('西区', 34104),
  city('佐伯区', 34105),
  city('安佐北区', 34106),
  city('安芸区', 34107),
]

const JA = JSON.stringify({
  meta: { updated: 1 },
  data: [{
    code: 34,
    pref: '広島県',
    pref_k: 'ヒロシマケン',
    pref_r: 'Hiroshima',
    point: [LNG, LAT],
    cities,
  }],
})

function townBody(): string {
  return JSON.stringify({
    meta: { updated: 1 },
    data: [{
      machiaza_id: '0001',
      oaza_cho: '国泰寺町',
      chome: '一丁目',
      point: [LNG, LAT],
      rsdt: true,
      csv_ranges: {
        住居表示: { start: 0, length: Buffer.byteLength(RESIDENTIAL_CSV) },
      },
    }],
  })
}

const TOWN = townBody()
const EMPTY_API = JSON.stringify({ meta: { updated: 1 }, data: [] })

function enqueue(path: string, responses: Scripted[]) {
  queues.set(path, responses)
}

function take(path: string): Scripted {
  const queue = queues.get(path)
  if (!queue || queue.length === 0) {
    throw new Error(`応答が未定義です: ${path}`)
  }
  return queue.length === 1 ? queue[0] : queue.shift()!
}

async function listen(): Promise<Server> {
  const server = createServer(async (request, response) => {
    const path = decodeURIComponent((request.url ?? '/').split('?')[0]).replace(/^\/+/, '/')
    const times = requestTimes.get(path) ?? []
    times.push(performance.now())
    requestTimes.set(path, times)
    let scripted: Scripted
    try {
      scripted = take(path)
    } catch (error) {
      response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      response.end(error instanceof Error ? error.message : 'missing')
      return
    }
    if (scripted.onClose) response.on('close', scripted.onClose)
    await scripted.beforeSend?.()
    if (response.destroyed) return
    response.writeHead(scripted.status, { 'content-type': 'application/json; charset=utf-8' })
    if (scripted.beforeEnd) {
      response.write(scripted.body)
      await scripted.beforeEnd()
      if (!response.destroyed) response.end()
    } else {
      response.end(scripted.body)
    }
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('テストサーバーの待受に失敗しました')
  }
  config.japaneseAddressesApi = `http://127.0.0.1:${address.port}/`
  return server
}

function address(ward: string): string {
  return `広島県広島市${ward}国泰寺町一丁目6-34`
}

function failedAttempts(status: number, body: string): Scripted[] {
  return Array.from({ length: 3 }, () => ({ status, body }))
}

function assertAttempts(t: TestContext, path: string, count: number) {
  const times = requestTimes.get(path) ?? []
  assert.equal(times.length, count)
  const gaps = times.slice(1).map((time, index) => Math.round(time - times[index]))
  t.diagnostic(`${path}: ${count} 回、試行間隔 ${gaps.join(' / ') || 'なし'} ms`)
  return gaps
}

test('非2xxと不正な本文を住所データとしてキャッシュしない', async (t) => {
  enqueue('/.json', [{ status: 200, body: JA }])
  enqueue('/広島県/広島市中区.json', [
    ...failedAttempts(503, EMPTY_API),
    { status: 200, body: TOWN },
  ])
  enqueue('/広島県/広島市中区-住居表示.txt', [
    { status: 200, body: RESIDENTIAL_CSV },
  ])
  enqueue('/広島県/広島市東区.json', [
    ...failedAttempts(429, EMPTY_API),
    { status: 200, body: TOWN },
  ])
  enqueue('/広島県/広島市東区-住居表示.txt', [
    { status: 200, body: RESIDENTIAL_CSV },
  ])
  enqueue('/広島県/広島市南区.json', [
    { status: 404, body: EMPTY_API },
    { status: 200, body: TOWN },
  ])
  enqueue('/広島県/広島市南区-住居表示.txt', [
    { status: 200, body: RESIDENTIAL_CSV },
  ])
  enqueue('/広島県/広島市西区.json', [
    { status: 200, body: TOWN },
  ])
  enqueue('/広島県/広島市西区-住居表示.txt', [
    { status: 200, body: RESIDENTIAL_CSV },
  ])
  enqueue('/広島県/広島市佐伯区.json', [
    { status: 200, body: TOWN },
  ])
  enqueue('/広島県/広島市佐伯区-住居表示.txt', [
    ...failedAttempts(200, RESIDENTIAL_CSV.slice(0, -5)),
    { status: 200, body: RESIDENTIAL_CSV },
  ])
  enqueue('/広島県/広島市安佐北区.json', [
    ...failedAttempts(503, ''),
    { status: 200, body: TOWN },
  ])
  enqueue('/広島県/広島市安佐北区-住居表示.txt', [
    { status: 200, body: RESIDENTIAL_CSV },
  ])
  enqueue('/広島県/広島市安芸区.json', [
    ...failedAttempts(200, '{'),
    { status: 200, body: TOWN },
  ])
  enqueue('/広島県/広島市安芸区-住居表示.txt', [
    { status: 200, body: RESIDENTIAL_CSV },
  ])

  const server = await listen()
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  }))

  const recovered = await geocodeAddress(address('中区'), normalizeWithGeolonia)
  const backoff = assertAttempts(t, '/広島県/広島市中区.json', 3)
  assert.ok(backoff[0] >= 90 && backoff[1] >= 180)
  const after503 = await geocodeAddress(address('中区'), normalizeWithGeolonia)
  assert.equal(recovered.status, 'service_error', '503の空JSONは住所として確定しない')
  assert.equal(recovered.failure?.kind, 'upstream')
  assert.equal(recovered.failure?.retryable, true)
  assert.equal(recovered.acceptedPoint, null)
  assert.equal(after503.status, 'accepted_candidate', '503のあと同じ住所を正常な200で解決できる')
  assert.equal(after503.referencePoint, null)
  assert.deepEqual(after503.acceptedPoint, { latitude: LAT, longitude: LNG })

  const limited = await geocodeAddress(address('東区'), normalizeWithGeolonia)
  assertAttempts(t, '/広島県/広島市東区.json', 3)
  const after429 = await geocodeAddress(address('東区'), normalizeWithGeolonia)
  assert.equal(limited.status, 'service_error')
  assert.equal(limited.failure?.retryable, true)
  assert.equal(after429.status, 'accepted_candidate')

  const missing = await geocodeAddress(address('南区'), normalizeWithGeolonia)
  assertAttempts(t, '/広島県/広島市南区.json', 1)
  const after404 = await geocodeAddress(address('南区'), normalizeWithGeolonia)
  assert.equal(missing.status, 'service_error')
  assert.equal(missing.failure?.retryable, false)
  assert.equal(after404.status, 'accepted_candidate')

  const endpoint = config.japaneseAddressesApi
  config.japaneseAddressesApi = 'http://127.0.0.1:1/'
  const offline = await geocodeAddress(address('西区'), normalizeWithGeolonia)
  config.japaneseAddressesApi = endpoint
  const afterOffline = await geocodeAddress(address('西区'), normalizeWithGeolonia)
  assert.equal(offline.status, 'service_error')
  assert.equal(offline.acceptedPoint, null)
  assert.equal(offline.normalized, null)
  assert.equal(afterOffline.status, 'accepted_candidate')

  const broken = await geocodeAddress(address('佐伯区'), normalizeWithGeolonia)
  assertAttempts(t, '/広島県/広島市佐伯区-住居表示.txt', 3)
  const afterBroken = await geocodeAddress(address('佐伯区'), normalizeWithGeolonia)
  assert.equal(broken.status, 'service_error', '200でもCSV本文が不正なら住所データにしない')
  assert.equal(broken.acceptedPoint, null)
  assert.equal(afterBroken.status, 'accepted_candidate')

  const empty503 = await geocodeAddress(address('安佐北区'), normalizeWithGeolonia)
  const afterEmpty = await geocodeAddress(address('安佐北区'), normalizeWithGeolonia)
  assert.equal(empty503.status, 'service_error')
  assert.equal(afterEmpty.status, 'accepted_candidate')

  const brokenJson = await geocodeAddress(address('安芸区'), normalizeWithGeolonia)
  assertAttempts(t, '/広島県/広島市安芸区.json', 3)
  const afterBrokenJson = await geocodeAddress(address('安芸区'), normalizeWithGeolonia)
  assert.equal(brokenJson.status, 'service_error')
  assert.equal(brokenJson.acceptedPoint, null)
  assert.equal(afterBrokenJson.status, 'accepted_candidate')

  const side = createServer((request, response) => {
    const addressData = (request.url ?? '').startsWith('/api/ja')
    response.writeHead(addressData ? 503 : 200)
    response.end(addressData ? '' : 'ok')
  })
  await new Promise<void>((resolve) => {
    side.listen(0, '127.0.0.1', () => resolve())
  })
  t.after(() => new Promise<void>((resolve, reject) => {
    side.close((error) => error ? reject(error) : resolve())
  }))
  const sideAddress = side.address()
  if (!sideAddress || typeof sideAddress === 'string') {
    throw new Error('テストサーバーの待受に失敗しました')
  }
  config.japaneseAddressesApi = `http://127.0.0.1:${sideAddress.port}/api/ja`
  const originalFetch = globalThis.fetch
  await withGuardedAddressFetch(async () => {
    const upstream = await fetch(`http://127.0.0.1:${sideAddress.port}/api/ja/.json`)
    assert.equal(upstream.status, 503)
    const other = await fetch(`http://127.0.0.1:${sideAddress.port}/health`)
    assert.equal(other.status, 200)
    assert.equal(await other.text(), 'ok')
    const similarPath = await fetch(`http://127.0.0.1:${sideAddress.port}/api/japan`)
    assert.equal(similarPath.status, 503)
  })
  assert.equal(globalThis.fetch, originalFetch)
})

function gate() {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

async function startGeocodingWorker(t: TestContext) {
  const originalEndpoint = config.japaneseAddressesApi
  const server = await listen()
  const fixtureUrl = config.japaneseAddressesApi
  config.japaneseAddressesApi = originalEndpoint
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const worker = await unstable_dev(fileURLToPath(new URL('./geocoding-probe.ts', import.meta.url)), {
    config: fileURLToPath(new URL('../wrangler.geocoding-test.jsonc', import.meta.url)),
    ip: '127.0.0.1',
    port: 0,
    local: true,
    vars: { ADDRESS_DATA_URL: fixtureUrl },
    experimental: { disableDevRegistry: true, disableExperimentalWarning: true },
  })
  t.after(() => worker.stop())

  async function probe(path: string) {
    const response = await worker.fetch(path)
    assert.equal(response.status, 200, await response.clone().text())
    return await response.json() as {
      assessment: GeocodeAssessment
      overlapping: boolean
      review: ReviewCoordinateRecord | null
    }
  }

  return { worker, probe, assess: async (path: string) => (await probe(path)).assessment }
}

test('workerd で同時リクエストと住所データの障害復旧を確認する', { timeout: 90_000 }, async (t) => {
  queues.clear()
  requestTimes.clear()
  const waiting = gate()
  const release = gate()
  t.after(release.open)
  enqueue('/.json', [{ status: 200, body: JA }])
  for (const ward of ['中区', '東区', '西区', '安佐北区', '佐伯区', '安芸区']) {
    enqueue(`/広島県/広島市${ward}.json`, [{ status: 200, body: TOWN }])
  }
  enqueue('/広島県/広島市南区.json', [
    { status: 200, body: '{}' },
    { status: 200, body: TOWN },
  ])
  const csv = { status: 206, body: RESIDENTIAL_CSV }
  enqueue('/広島県/広島市中区-住居表示.txt', [{
    status: 503,
    body: '',
    async beforeSend() {
      waiting.open()
      await release.promise
    },
  }, csv, { status: 503, body: '' }])
  enqueue('/広島県/広島市安佐北区-住居表示.txt', [...failedAttempts(503, ''), csv])
  enqueue('/広島県/広島市佐伯区-住居表示.txt', [{ status: 429, body: '' }, csv])
  enqueue('/広島県/広島市安芸区-住居表示.txt', [{ status: 404, body: '' }, csv])
  enqueue('/広島県/広島市東区-住居表示.txt', [csv])
  enqueue('/広島県/広島市南区-住居表示.txt', [
    { status: 206, body: RESIDENTIAL_CSV.slice(0, -5) },
    ...failedAttempts(206, 'x'.repeat(Buffer.byteLength(RESIDENTIAL_CSV))),
    csv,
  ])
  const timedOut = gate()
  t.after(timedOut.open)
  const stalledResponse = {
    ...csv,
    beforeSend: () => timedOut.promise,
  }
  enqueue('/広島県/広島市西区-住居表示.txt', [
    stalledResponse, stalledResponse, stalledResponse, csv,
  ])

  const { worker, probe, assess } = await startGeocodingWorker(t)

  assert.equal((await worker.fetch('/health')).status, 404)
  const first = assess('/retry')
  try {
    await Promise.race([waiting.promise, first.then(() => assert.fail('503 の待機前に変換が終了しました'))])
    const concurrent = await probe('/concurrent')
    assert.equal(concurrent.overlapping, true)
    assert.deepEqual(concurrent.assessment.acceptedPoint, { latitude: LAT, longitude: LNG })
    assert.deepEqual((await assess('/retry')).acceptedPoint, { latitude: LAT, longitude: LNG })
    assert.equal((await assess('/malformed')).status, 'service_error')
    assert.equal((await assess('/malformed')).status, 'accepted_candidate')
  } finally {
    release.open()
  }
  const failed = await first
  assert.equal(failed.status, 'service_error')
  assert.equal(failed.acceptedPoint, null)
  assert.deepEqual(failed.failure, { kind: 'upstream', retryable: true })
  assertAttempts(t, '/広島県/広島市中区-住居表示.txt', 4)
  assert.deepEqual((await assess('/retry')).acceptedPoint, { latitude: LAT, longitude: LNG })

  const unavailable = await assess('/unavailable')
  assert.equal(unavailable.status, 'service_error')
  assert.equal(unavailable.acceptedPoint, null)
  assertAttempts(t, '/広島県/広島市安佐北区-住居表示.txt', 3)
  assert.deepEqual((await assess('/unavailable')).acceptedPoint, { latitude: LAT, longitude: LNG })

  assert.deepEqual((await assess('/limited')).acceptedPoint, { latitude: LAT, longitude: LNG })
  assertAttempts(t, '/広島県/広島市佐伯区-住居表示.txt', 2)
  const missing = await assess('/missing')
  assert.equal(missing.status, 'service_error')
  assert.deepEqual(missing.failure, { kind: 'upstream', retryable: false })
  assertAttempts(t, '/広島県/広島市安芸区-住居表示.txt', 1)
  assert.deepEqual((await assess('/missing')).acceptedPoint, { latitude: LAT, longitude: LNG })

  const timeout = await assess('/timeout')
  assertAttempts(t, '/広島県/広島市西区-住居表示.txt', 3)
  timedOut.open()
  assert.equal(timeout.status, 'service_error')
  assert.equal(timeout.acceptedPoint, null)
  assert.deepEqual(timeout.failure, { kind: 'timeout', retryable: true })
  assert.equal((await assess('/timeout')).status, 'accepted_candidate')
  const review = await probe('/review')
  assert.equal(review.assessment.status, 'needs_review')
  assert.equal(review.assessment.acceptedPoint, null)
  assert.equal(review.review?.acceptedCandidate, null)
  assert.ok(review.review?.referencePoint)
})

test('workerd で全体期限後の通信とキャッシュを確認する', { timeout: 30_000 }, async (t) => {
  queues.clear()
  requestTimes.clear()
  enqueue('/.json', [{ status: 200, body: JA }])
  for (const ward of ['中区', '東区', '南区', '西区', '佐伯区', '安芸区']) {
    enqueue(`/広島県/広島市${ward}.json`, [{ status: 200, body: TOWN }])
  }
  const csv = { status: 206, body: RESIDENTIAL_CSV }
  enqueue('/広島県/広島市西区-住居表示.txt', [csv])
  const { probe, assess } = await startGeocodingWorker(t)
  assert.equal((await assess('/timeout')).status, 'accepted_candidate')

  for (const [scenario, ward, retryPath, concurrentPath, concurrentWard] of [
    ['headers', '中区', '/retry', '/limited', '佐伯区'],
    ['body', '東区', '/concurrent', '/missing', '安芸区'],
    ['backoff', '南区', '/malformed', null, null],
  ] as const) {
    const arrived = gate()
    const closed = gate()
    const release = gate()
    const concurrentArrived = gate()
    const concurrentRelease = gate()
    t.after(release.open)
    const path = `/広島県/広島市${ward}-住居表示.txt`
    const waitForAbort = () => {
      arrived.open()
      return release.promise
    }
    const failure: Scripted = scenario === 'headers'
      ? { ...csv, beforeSend: waitForAbort, onClose: closed.open }
      : scenario === 'body'
        ? { ...csv, body: csv.body.slice(0, 5), beforeEnd: waitForAbort, onClose: closed.open }
        : { status: 503, body: '', beforeSend: async () => arrived.open() }
    enqueue(path, [failure, csv])
    if (concurrentWard) {
      enqueue(`/広島県/広島市${concurrentWard}-住居表示.txt`, [{
        ...csv,
        beforeSend: async () => {
          concurrentArrived.open()
          await concurrentRelease.promise
        },
      }])
    }

    try {
      const pending = assess(`/deadline-${scenario}`)
      await Promise.race([arrived.promise, pending.then(() => assert.fail('期限前にフィクスチャへ到達しませんでした'))])
      const inParallel = concurrentPath ? probe(concurrentPath) : null
      if (inParallel) {
        await Promise.race([concurrentArrived.promise, inParallel.then(() => assert.fail('並行取得が開始されませんでした'))])
      }
      const result = await pending
      assert.equal(result.status, 'service_error')
      assert.equal(result.acceptedPoint, null)
      assert.deepEqual(result.failure, { kind: 'timeout', retryable: true })
      if (inParallel) {
        concurrentRelease.open()
        const concurrent = await inParallel
        assert.equal(concurrent.overlapping, true)
        assert.deepEqual(concurrent.assessment.acceptedPoint, { latitude: LAT, longitude: LNG })
      }
      if (scenario !== 'backoff') await closed.promise
      // 上流の 100 / 200 ms のバックオフが過ぎても、期限切れの取得は増えない。
      await new Promise<void>((resolve) => setTimeout(resolve, 350))
      assertAttempts(t, path, 1)
      assert.deepEqual((await assess(retryPath)).acceptedPoint, { latitude: LAT, longitude: LNG })
      assertAttempts(t, path, 2)
    } finally {
      release.open()
      concurrentRelease.open()
    }
  }
})
