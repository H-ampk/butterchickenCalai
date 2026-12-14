import { parseMailCommand, type ShopCommand } from '../mailCommand/parseMailCommand.ts'
import { hasValidShopCoordinates } from '../readApi/shopVisibility.ts'
import { normalizeSearchText } from '../searchText.ts'
import type { GmailSecrets } from './auth.ts'
import { gmailClient } from './client.ts'
import type { Key } from './poll.ts'
import { FetchFailure } from './response.ts'
import { registerProduct, type ProductPermission } from './registerProduct.ts'

// OAuth は受信箱へのアクセス専用。送信者の確認はメッセージ単位で別途行う。
export interface SenderAuthorization {
  authorize(key: Readonly<Key>, command: Readonly<ShopCommand>): Promise<'allow' | 'deny' | 'unknown'>
}

interface Options extends Key {
  env: GmailSecrets
  request: typeof fetch
  sender: SenderAuthorization
  permitPublication?: (key: Readonly<Key>, command: Readonly<ShopCommand>) => Promise<boolean>
}

export function shopData(command: ShopCommand) {
  const { name, latitude, longitude } = command
  if (typeof name !== 'string' || [...name.trim()].length > 100 ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp},，"']/u.test(name) ||
      !hasValidShopCoordinates(latitude, longitude)) return null
  const search = normalizeSearchText(name)
  if (!search) return null
  return { id: crypto.randomUUID(), name: name.trim(), search, latitude, longitude }
}

const owner = "id = ? AND state = 'running' AND claim_token = ? AND lease_until > unixepoch()"
const release = 'processed_at = unixepoch(), claim_token = NULL, lease_until = NULL'

// ローカル検証用。HTTP / scheduled から呼び出さない。
export async function registerShop(db: D1Database, options: Options) {
  return registerMail(db, { ...options, product: undefined })
}

export async function registerMail(db: D1Database, options: Options & { product?: ProductPermission }) {
  const { mailboxId, messageId, env, request, sender, permitPublication } = options
  const key = Object.freeze({ mailboxId, messageId })
  const token = crypto.randomUUID()
  // 例外や応答喪失で running が残った場合も、期限切れのたびに無制限に再取得しない。
  await db.prepare(`UPDATE intake_jobs SET state='failed', error_code='attempt_limit',
    retryable=0, ${release} WHERE mailbox_id=? AND message_id=? AND attempts >= 5
    AND ((state='running' AND lease_until <= unixepoch()) OR (state='failed' AND retryable=1))`)
    .bind(mailboxId, messageId).run()
  const job = await db.prepare(`
    UPDATE intake_jobs SET state = 'running', claim_token = ?, lease_until = unixepoch() + 60,
      attempts = attempts + 1, processed_at = NULL, error_code = NULL, retryable = 0,
      product_only = CASE WHEN error_code='product' THEN 1 ELSE product_only END
    WHERE mailbox_id = ? AND message_id = ? AND attempts < 5 AND (
      (state = 'held' AND error_code = 'product' AND ? = 1) OR
      state = 'received' OR (state = 'failed' AND retryable = 1)
      OR (state = 'running' AND lease_until <= unixepoch()))
    RETURNING id, attempts, product_only
  `).bind(token, mailboxId, messageId, Number(!!options.product))
    .first<{ id: string, attempts: number, product_only: number }>()
  if (!job) return 'unavailable'

  const guard = [job.id, token]
  async function finish(state: 'failed' | 'held' | 'rejected', reason: string) {
    const retry = state === 'failed' && reason === 'temporary' && job!.attempts < 5
    const row = await db.prepare(`UPDATE intake_jobs SET state = ?, error_code = ?, retryable = ?,
      ${release} WHERE ${owner} RETURNING id`).bind(state, reason, Number(retry), ...guard).first()
    return row ? state : 'lost'
  }

  let mail
  try {
    mail = await gmailClient(env, request, Date.now() + 15000).detail(messageId)
  } catch (error) {
    if (error instanceof FetchFailure) {
      switch (error.code) {
        case 'auth': case 'unauthorized': case 'forbidden': case 'redirect':
          return finish('failed', 'access')
        case 'mime': case 'decode': case 'body_size': case 'response_size': case 'not_found':
          return finish('rejected', error.code)
      }
    }
    return finish('failed', 'temporary')
  }
  if (!mail) return finish('rejected', 'subject')
  const command = Object.freeze(parseMailCommand(mail.subject, mail.body))
  if (command.kind === 'product') {
    if (!options.product) return finish('held', 'product')
    return registerProduct(db, key, command, options.product, { owner, release, guard, finish })
  }
  if (command.kind !== 'shop' || job.product_only) return finish('rejected', 'invalid')
  const shop = shopData(command)
  if (!shop) return finish('rejected', 'invalid')
  try {
    if (await sender.authorize(key, command) !== 'allow') return finish('rejected', 'access')
    if (await permitPublication?.(key, command) !== true) return finish('held', 'publication')
  } catch {
    return finish('failed', 'temporary')
  }

  // 重複判定と確定を同一 batch 内で直列化。新しい UUID と結び付いた行だけを挿入する。
  const [held, success] = await db.batch([
    db.prepare(`UPDATE intake_jobs SET state = 'held', error_code = 'duplicate', ${release}
      WHERE ${owner} AND EXISTS (
        SELECT 1 FROM shops WHERE name_search = ? OR (latitude = ? AND longitude = ?)
      ) RETURNING id`).bind(...guard, shop.search, shop.latitude, shop.longitude),
    db.prepare(`UPDATE intake_jobs SET state = 'succeeded', shop_id = ?, ${release}
      WHERE ${owner} RETURNING id`).bind(shop.id, ...guard),
    db.prepare(`INSERT INTO shops
        (id, name, name_search, address_search, latitude, longitude, created_at, updated_at)
      SELECT shop_id, ?, ?, '', ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now')
      FROM intake_jobs WHERE id = ? AND state = 'succeeded' AND shop_id = ?`)
      .bind(shop.name, shop.search, shop.latitude, shop.longitude, job.id, shop.id),
  ])
  if (held.results.length) return 'held'
  return success.results.length ? 'succeeded' : 'lost'
}
