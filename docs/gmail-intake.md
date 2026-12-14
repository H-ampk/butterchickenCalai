# Gmail のローカル D1 受付（Refs #63、Refs #85、Refs #88）

## 実装した範囲

[0002](../workers/migrations/0002_gmail_intake.sql) はローカル検証用。本番用スキーマの正式採用は未合意。
[取得処理](gmail-fetch.md) の pollGmail を [pollLocal](../workers/src/gmail/d1.ts) から模擬通信で呼ぶ。通常 Worker、公開 GET、Cron への接続はない。

|保存先|制約と用途|
|---|---|
|gmail_poll_state|内部 mailbox_id が主キー。Cursor の pending、recent を順序付き JSON 配列（最大20件、32件）、next を NULL 可の next_page_token として保存。配列要素は復元時にも検査する。version、updated_at、claim_token、lease_until、failures、next_run_at、stopped を持つ。|
|intake_jobs|UUID の id を主キーとし source は gmail のみ。mailbox_id は上表への削除制限付き FK。message_id と mailbox_id は必須で組が一意。received_at、state、processed_at、attempts、retryable、claim_token、lease_until、error_code を持つ。状態と期限に複合索引。|

両表とも STRICT。占有識別子と期限は対で設定する。内部 ID は実アドレスを避け、英数字とハイフン、アンダースコアの1〜128文字。受信箱の割り当てを変更・再利用しない。日時は期限の比較と加算を D1 の時計で行うため、この2表では UTC の Unix 秒を使用。公開表の TEXT 日時は変更しない。

## 受付の確定と再取得

1. 一覧取得だけでは未受付。has は確定済みの拒否も含めて照合する。詳細取得、件名・MIME 検査後に enqueueOnce が再取得用のキーを持つ received 行を作る。この行自体が後続処理への仕事であり、別キューとの二重書き込みはない。取得、受付、#82 の解析、#86・#87 の登録成功を区別し、今回の処理は受付で終わる。
2. 件名対象外、MIME・復号・サイズ違反、詳細404は rejectOnce で rejected と固定理由、処理日時を確定する。自動再取得しない。誤判定時の再評価手順は #90。構造不明・JSON 異常等は位置を保持し、上限で停止する。
3. 両経路とも占有条件付き INSERT ... SELECT と複合 UNIQUE、対象を限定した ON CONFLICT で競合を処理する。挿入なしで既存行もなければ失敗。応答喪失時も同じキーで照合できる。件名・本文・認証情報はバインドしない。

**後続案**。received を占有して running にし、attempts を増やす。対応する同じ受信箱の権限で gmailClient.detail(message_id) を再実行し、対象判定と #58 の真正性・操作権限を再確認する。削除済みなら failed / not_found で自動再試行不可、権限喪失なら access で停止し管理者確認、一時障害は temporary で回数制限付き再試行とする案。本文復元は Gmail の保持とアクセスに依存し、削除後の復元は保証できない。ジョブ実行者、解析結果、候補、権限、監査、公開処理は未実装。#88 で最終反映との原子性、#89 で表示までの結合を検証する。

## 走査の再開と停止

- 初回 INSERT または条件付き UPSERT で受信箱を60秒占有。並行実行、待機中、停止中は null。通信中にトランザクションを保持しない。受付と最終 UPDATE は受信箱、版、ランダムな識別子、未失効の全条件を要求する。
- 受付または拒否が確定してから pending を進める。件数・時間上限や通信中断では残りを保存し、完走、一覧の http_error や循環時は位置を空にして次回先頭から走査する。位置保存と占有解除は同じ UPDATE。未確定で停止した場合、期限後に前回位置から再走査する。保存の応答だけを失った場合は D1 に残った版から再開する。
- 時間上限は通常の区切り。障害時は30、60、120、240秒と待機し、Retry-After の秒数または標準 HTTP 日付（IMF-fixdate）が遅ければそちらを優先する。連続5回で停止。認証エラー、401、403、転送は即停止。自動解除はない。原因を確認後に停止・失敗数・待機を解除する管理手順と監視は未実装。
- ID・ページトークンは非公開。位置や例外原文をログに出さない。トークンの長周期循環、受信箱変動による取りこぼし、D1 障害が続く場合の停止監視、保持期限、実環境の処理量は未検証。

## 検証手順

2026年12月14日のローカル検証では Workers 全136件が成功。空 DB への適用と再適用、seed 入り DB の店舗4件・割引8件の全列保持、外部キー違反0件を確認した。D1 を開き直して未処理 ID とページ位置を復元し、受付済み ID の再走査で追加0件を確認した。応答喪失、保存前の占有失効、時間上限は模擬した。PRAGMA integrity_check は D1 が SQLITE_AUTH で拒否したため未確認。

workers で npm test を実行する。d1Schema.test.ts は空の一時 D1 への migration と再適用、gmailD1.test.ts は別の一時 D1 に 0001 → 開発 seed → 0002 の順で SQL を適用する。Wrangler のローカル永続領域を再度開き、受付と位置、制約、公開データの全行、模擬通信での再開と競合を検査する。実 Gmail、リモート D1、本番 Cron は対象外。
