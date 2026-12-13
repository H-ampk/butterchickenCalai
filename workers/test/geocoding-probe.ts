import { config } from '@geolonia/normalize-japanese-addresses'
import { geocodeAddress } from '../src/geocoding/geocodeAddress.ts'
import { withAddressDeadline } from '../src/geocoding/addressDeadline.ts'
import { normalizeWithGeolonia } from '../src/geocoding/geoloniaAdapter.ts'
import { buildAddressReview } from '../src/geocoding/reviewData.ts'

const PUBLIC_DATA_URL = 'https://japanese-addresses-v2.geoloniamaps.com/api/ja'
// 公開住所を使った疎通確認。店舗やメールからの入力は受け付けない。
const PUBLIC_ADDRESS = '広島県広島市中区国泰寺町一丁目6-34'

// 検証専用。実店舗の住所や公開データには接続しない。
const addresses = new Map([
  ['/retry', '広島県広島市中区国泰寺町一丁目6-34'],
  ['/concurrent', '広島県広島市東区国泰寺町一丁目6-34'],
  ['/malformed', '広島県広島市南区国泰寺町一丁目6-34'],
  ['/timeout', '広島県広島市西区国泰寺町一丁目6-34'],
  ['/unavailable', '広島県広島市安佐北区国泰寺町一丁目6-34'],
  ['/limited', '広島県広島市佐伯区国泰寺町一丁目6-34'],
  ['/missing', '広島県広島市安芸区国泰寺町一丁目6-34'],
  ['/review', '広島県広島市中区国泰寺町一丁目'],
  ['/deadline-headers', '広島県広島市中区国泰寺町一丁目6-34'],
  ['/deadline-body', '広島県広島市東区国泰寺町一丁目6-34'],
  ['/deadline-backoff', '広島県広島市南区国泰寺町一丁目6-34'],
])

let active = 0

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname
    const address = env.ADDRESS_DATA_URL === PUBLIC_DATA_URL
      ? (path === '/public-data' ? PUBLIC_ADDRESS : undefined)
      : addresses.get(path)
    const allowed = env.ADDRESS_DATA_URL === PUBLIC_DATA_URL ||
      /^http:\/\/127\.0\.0\.1:\d+\/$/.test(env.ADDRESS_DATA_URL)
    if (request.method !== 'GET' || !address || !allowed) {
      return new Response(null, { status: 404 })
    }

    config.japaneseAddressesApi = env.ADDRESS_DATA_URL
    const overlapping = active > 0
    active += 1
    try {
      const assessment = await geocodeAddress(address, path.startsWith('/deadline-')
        ? (input) => withAddressDeadline(
          () => normalizeWithGeolonia(input),
          (cleanup) => ctx.waitUntil(cleanup),
          path === '/deadline-backoff' ? 80 : 250,
        )
        : undefined)
      return Response.json({
        assessment,
        overlapping,
        review: path === '/review' ? buildAddressReview({ inputAddress: address, assessment }) : null,
      })
    } finally {
      active -= 1
    }
  },
} satisfies ExportedHandler<{ ADDRESS_DATA_URL: string }>
