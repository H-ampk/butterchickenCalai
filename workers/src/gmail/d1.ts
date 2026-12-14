import { pollGmail, type Cursor, type Intake, type Key, type Options, type Rejection } from './poll.ts'

interface Snapshot {
  version: number
  pending: string
  next_page_token: string | null
  recent: string
}

// 外部通信をまたぐトランザクションは使わず、各書き込みで D1 の時刻を照合する。
const owner = 'mailbox_id = ? AND version = ? AND claim_token = ? AND lease_until > unixepoch()'

export async function claimMailbox(db: D1Database, mailboxId: string) {
  const token = crypto.randomUUID()
  const row = await db.prepare(`
    INSERT INTO gmail_poll_state (mailbox_id, claim_token, lease_until)
    VALUES (?, ?, unixepoch() + 60)
    ON CONFLICT(mailbox_id) DO UPDATE SET
      claim_token = excluded.claim_token, lease_until = excluded.lease_until,
      updated_at = unixepoch(), version = version + 1
    WHERE (lease_until IS NULL OR lease_until <= unixepoch())
      AND stopped = 0 AND failures < 5 AND next_run_at <= unixepoch()
    RETURNING version, pending, next_page_token, recent
  `).bind(mailboxId, token).first<Snapshot>()
  if (!row) return null
  const guard = [mailboxId, row.version, token]
  const cursor: Cursor = {
    mailboxId, pending: JSON.parse(row.pending), next: row.next_page_token ?? undefined,
    recent: JSON.parse(row.recent),
  }
  if (cursor.pending.some(id => typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) ||
      cursor.recent.some(t => typeof t !== 'string' || !/^[!-~]{1,2048}$/.test(t))) {
    throw new Error('invalid_cursor')
  }

  async function has(key: Key) {
    if (key.mailboxId !== mailboxId) throw new Error('mailbox_mismatch')
    return !!await db.prepare('SELECT 1 FROM intake_jobs WHERE mailbox_id = ? AND message_id = ?')
      .bind(mailboxId, key.messageId).first()
  }

  async function record(key: Key, code?: Rejection) {
    if (key.mailboxId !== mailboxId) throw new Error('mailbox_mismatch')
    const inserted = await db.prepare(`
      INSERT INTO intake_jobs (id, source, mailbox_id, message_id, state, processed_at, error_code)
      SELECT ?, 'gmail', mailbox_id, ?, ?, CASE WHEN ? IS NOT NULL THEN unixepoch() END, ?
      FROM gmail_poll_state WHERE ${owner}
      ON CONFLICT(mailbox_id, message_id) DO NOTHING RETURNING id
    `).bind(crypto.randomUUID(), key.messageId, code ? 'rejected' : 'received',
      code ?? null, code ?? null, ...guard).first()
    if (inserted) return 'received' as const
    // 0件は占有喪失の場合もある。一意キーの存在を確認してから重複を返す。
    if (await has(key)) return 'duplicate' as const
    throw new Error('lease_lost')
  }

  const intake: Intake = {
    has,
    enqueueOnce: mail => record(mail),
    async rejectOnce(key, code) { await record(key, code) },
  }

  async function finish({ resume, failure, retryAt }: Awaited<ReturnType<typeof pollGmail>>) {
    if (resume && resume.mailboxId !== mailboxId) throw new Error('mailbox_mismatch')
    const stop = failure && ['auth', 'unauthorized', 'forbidden', 'redirect'].includes(failure)
    const failed = failure && failure !== 'deadline' ? 1 : 0
    const saved = await db.prepare(`
      UPDATE gmail_poll_state SET pending = ?, next_page_token = ?, recent = ?,
        updated_at = unixepoch(), version = version + 1, claim_token = NULL, lease_until = NULL,
        failures = CASE WHEN ? THEN failures + 1 ELSE 0 END, stopped = ?,
        next_run_at = CASE WHEN ? THEN max(unixepoch() + (30 << failures), ?) ELSE 0 END
      WHERE ${owner} RETURNING version
    `).bind(JSON.stringify(resume?.pending ?? []), resume?.next ?? null, JSON.stringify(resume?.recent ?? []),
      failed, stop ? 1 : 0, failed, retryAt ?? 0, ...guard).first()
    if (!saved) throw new Error('lease_lost')
  }
  return { intake, cursor, finish }
}

// ローカル結合用。通信先の模擬実装を必須にし、公開 Worker には接続しない。
export async function pollLocal(db: D1Database, options: Pick<Options, 'env' | 'mailboxId'> & { request: typeof fetch }) {
  const lease = await claimMailbox(db, options.mailboxId)
  if (!lease) return null
  const result = await pollGmail({ ...options, cursor: lease.cursor, intake: lease.intake })
  await lease.finish(result)
  const { pages, examined, received, errors } = result
  return { pages, examined, received, errors }
}
