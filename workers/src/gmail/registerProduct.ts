import type { ProductCommand } from '../mailCommand/parseMailCommand.ts'
import type { Key } from './poll.ts'

type ProductCheck<T> = (key: Readonly<Key>, command: Readonly<ProductCommand>) => Promise<T>

// 許可された店舗は権限側から返す。店舗作成の allow は受け付けない。
export interface ProductPermission {
  authorize: ProductCheck<{ shopId: string } | 'deny' | 'unknown'>
  permitPublication?: ProductCheck<boolean>
}

interface Claim {
  owner: string
  release: string
  guard: string[]
  finish(state: 'failed' | 'held' | 'rejected', reason: string): Promise<string>
}

// 暦・時分秒の形式は再取得直後の parseMailCommand で検証済み。ローカルでは JST 固定。
function utc(date: string, time: string) {
  const instant = new Date(`${date}T${time}+09:00`)
  const year = instant.getUTCFullYear()
  if (!Number.isFinite(year) || year < 1 || year > 9999) return null
  return instant.toISOString().replace('.000Z', 'Z')
}

export async function registerProduct(
  db: D1Database, key: Readonly<Key>, command: Readonly<ProductCommand>,
  permission: ProductPermission, { owner, release, guard, finish }: Claim,
) {
  const { shopId, productName, regularPrice, discountPrice, stock, date, startTime, endTime } = command
  const start = utc(date, startTime)
  const end = utc(date, endTime)
  if (!start || !end || !productName.trim() || [...productName].length > 120 || start === end ||
      !Number.isSafeInteger(stock) || stock < 0) return finish('rejected', 'invalid')
  if (regularPrice.includes('.') || discountPrice.includes('.')) return finish('held', 'decimal')
  const regular = Number(regularPrice)
  const discount = Number(discountPrice)
  if (!Number.isSafeInteger(regular) || !Number.isSafeInteger(discount) ||
      discount < 0 || discount > regular) return finish('rejected', 'invalid')
  if (start > end) return finish('held', 'overnight')
  if (!await db.prepare('SELECT id FROM shops WHERE id=?').bind(shopId).first()) {
    return finish('rejected', 'invalid')
  }

  try {
    const grant = await permission.authorize(key, command)
    if (typeof grant !== 'object' || grant.shopId !== shopId) return finish('rejected', 'access')
    if (await permission.permitPublication?.(key, command) !== true) return finish('held', 'publication')
  } catch {
    return finish('failed', 'temporary')
  }

  // 同一店舗の同名候補判定も batch 内。遅延外部キーにより INSERT 欠落時は確定できない。
  const id = crypto.randomUUID()
  const [held, success, inserted] = await db.batch([
    db.prepare(`UPDATE intake_jobs SET state='held', error_code='duplicate', ${release}
      WHERE ${owner} AND EXISTS (SELECT 1 FROM discounts WHERE shop_id=? AND subject=?)
      RETURNING id`).bind(...guard, shopId, productName),
    db.prepare(`UPDATE intake_jobs SET state='succeeded', discount_id=?, ${release}
      WHERE ${owner} AND EXISTS (SELECT 1 FROM shops WHERE id=?) RETURNING id`)
      .bind(id, ...guard, shopId),
    db.prepare(`INSERT INTO discounts
      (id, shop_id, subject, regular_price, discount_price, stock, starts_at, ends_at, created_at, updated_at)
      SELECT discount_id, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now'),
        strftime('%Y-%m-%dT%H:%M:%SZ','now')
      FROM intake_jobs WHERE id=? AND state='succeeded' AND discount_id=? RETURNING id`)
      .bind(shopId, productName, regular, discount, stock, start, end, guard[0], id),
  ])
  if (held.results.length) return 'held'
  return success.results.length === 1 && inserted.results.length === 1 ? 'succeeded' : 'lost'
}
