# Gmail 受信基盤（Refs #85）

専用受信箱を想定した模擬検証まで。通常の Worker、公開 GET、D1、本番 Cron からは呼ばない。[認証手順](gmail-auth.md)の実アカウント接続も未実施。

## 取得と判定

workers/src/gmail/poll.ts の pollGmail に内部 mailboxId、env、受付先 intake、前回の resume を cursor として渡す。イベントごとに client.ts が #83 の createGmailAuth で gmail.readonly のトークンを取得する。request は検証用に差し替えられる。

1. [messages.list](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list) に maxResults=20 と [検索式](https://developers.google.com/workspace/gmail/api/guides/filtering) `in:inbox subject:SDGS -in:drafts` を指定。既読も対象。アーカイブ、下書き、迷惑メール、ゴミ箱は対象外を想定。専用受信箱のフィルタや検索の反映遅延は実機確認が必要。
2. 未受付 ID だけ [messages.get](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get) の format=full で取得。https://gmail.googleapis.com/gmail/v1/users/me/messages に固定し GET のみ。ID は英数字・ハイフン・アンダースコアの1〜128文字をパス用にエンコード。トークンは印字可能な空白以外の ASCII 1〜2048文字を URLSearchParams に渡す。転送禁止。応答 ID も照合。既読化、削除、ラベル変更なし。
3. message.ts が [Message.payload](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages) 最上位の Subject を大小区別なしで数え、1個だけの場合に値をそのまま #82 の isMailSubject に渡す。SDGS 完全一致以外は渡さない。
4. text/plain と multipart/alternative、multipart/mixed の入れ子を許す。ルートから6段、計32パートまで。HTML は無視し本文候補は1個限定。添付の印、外部 attachmentId、転送 message/rfc822、未知形式があれば全体を拒否。添付取得や HTML 変換はしない。プレーンテキスト内の引用・転送元を識別する機能はない。
5. [body.data](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages.attachments) は Base64URL（正規のパディングあり・なし）を再エンコード照合し UTF-8 を厳密に復号。空白のみ不可。符号化後16384文字以内、復号後は [#82](mail-command-format.md) 同様、末尾改行込み UTF-16 4096単位以内。明示する plain のパラメータは charset=UTF-8 だけに限定。実メールのヘッダー表現、文字コード、添付判別、サイズ分布は未検証。

## 再開と受付

1回の暫定上限は5ページ、重複・既受付を含む20件、経過30秒。response.ts で Content-Length とストリーム実測を確認（Gmail 256 KiB、OAuth 16 KiB）。通信は Gmail 5秒、OAuth 10秒、残り時間が短ければ短縮。受付先の待機も残り時間以内。実行中のストレージ処理は遅れて確定し得る。

- 空ページでも nextPageToken をたどる。上限時は残り ID を pending に保持し、次回は同じ箱の pending、next の順に続ける。完走時は resume なし。次は先頭から再走査し、検索中の到着や順序変動を補う。日時の境界や既読状態には依存しない。
- 直近32トークンの循環、一覧の http_error で位置を破棄。受信箱ごとの占有、版照合、再開、停止条件は [ローカル D1 受付](gmail-intake.md) を参照。位置には ID とトークンを含むためログ出力禁止。
- Intake.has で確定済みキーを照合し、enqueueOnce が再取得用の仕事を一意に確定する。ReceivedMail の件名と本文はメモリ内のみ。D1 では rejectOnce が対象外・不正メールの拒否も記録する。
- #82 の parseMailCommand との接続はテストのみ。[#58 の真正性と操作権限](authorization-design.md)には別途信頼できる証拠が必要。受付・構文成功で #86 店舗、#87 商品の登録や公開を許さない。#89 で表示までの結合、#90 で履歴・保留・再処理を検討。対象外の履歴、即公開・承認制は未決定。

## 障害

返却する errors は固定コードのみ。本文、エラー応答、アドレス、秘密、例外の原文は記録しない。既受付分は維持する。

- ローカル D1 では認証失効・401・403・転送で停止。429、5xx、通信失敗等で中断し、再開位置を保持する。
- 受付失敗は未確定 ID から再開。詳細404、MIME・復号・サイズ違反は D1 で拒否確定後に次へ進む。rejectOnce のないメモリ検証では個別の不正メールを次の走査で再評価する。
- 同一実行中の再試行は0回。D1 で Retry-After（秒数と HTTP 日付）、連続失敗数、次回可能時刻を管理する。

## 実行間隔の提案

[Google の割当](https://developers.google.com/workspace/gmail/api/guides/quota)で list は5、get(full) は60単位、利用者・プロジェクトごと毎分6000単位の枠を参考にした。実際の適用枠は要確認。1箱、毎回一覧1ページ、到着が一様で滞留なしと仮定。詳細取得は別途1件60単位。対象外や保留の再取得も消費する。

|間隔|実行・一覧回数/日|一覧単位/日|平均待ち|
|---|---:|---:|---:|
|1分|1440|7200|30秒|
|5分|288|1440|2.5分|
|15分|96|480|7.5分|

暫定推奨は5分。1分の5分の1の実行回数で15分より反映待ちを短くできる。正式決定は到着量と必要な鮮度の確認後。全走査に複数回かかればさらに遅れる。

[Workers 制限](https://developers.cloudflare.com/workers/platform/limits/)の Cron 経過15分、外部サブリクエスト Free 50 / Paid 10000 を参照。最大25 GET と通常1回の OAuth。短命トークンの毎回更新では最大50通信で余裕がなく、D1 呼び出しを含む総量は本番化前に再計算する。1時間未満の Cron CPU は Free 10ms、Paid 既定30秒。Free での CPU 適合は未確認。

## ローカル確認

workers で npm test と npm run check を実行。[Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) のローカル検証は次のコマンドで起動し、別端末から開発サーバーのイベントを発火する。

```powershell
npx.cmd wrangler dev --local --ip 127.0.0.1 --port 8796 -c wrangler.gmail-test.jsonc --test-scheduled
Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8796/__scheduled?cron=*/5+*+*+*+*'
```

test/gmail-probe.ts は架空の認証、一覧、詳細だけで同一イベント内に2回走査し受付1件を検査する。公開用 fetch ハンドラーなし。自動発火、実 Gmail、イベントをまたぐ重複防止は未検証。
