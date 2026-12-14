# D1 の追加スキーマ設計（#63）

## ローカル実装の範囲（PR #110 からの差分）

[0002_gmail_intake.sql](../workers/migrations/0002_gmail_intake.sql) で Gmail 用の intake_jobs と gmail_poll_state を追加した。**本番用スキーマの正式採用は未合意**。公開2表と 0001 は変更しない。[列・制約と検証手順](gmail-intake.md) を参照。

- #113 の Cursor はジョブとは別に受信箱単位で進むため、gmail_poll_state を追加した。ページ移動と受付確定を別々に再実行できる。占有と待機は Unix 秒で比較する。
- [0003 の店舗登録検証](gmail-intake.md) で held、succeeded、shop_id を追加。
- [0004](../workers/migrations/0004_product_registration.sql) は #63 と合わせた通常の割引 GET が参照する migration。discounts の regular_price、discount_price、stock は全て NULL（旧行）または全て非負の安全整数。割引価格は定価以下。商品 UUID は discounts.id、対象店舗は既存の discounts.shop_id を使う。[公開仕様](api-contract.md) に従い3項目を返す。
- intake_jobs の成功時だけ shop_id または discount_id の片方を必須にする。各列の UNIQUE と遅延外部キーで結果の共有と欠落を防ぐ。店舗作成結果の一意性は、同じ店舗への複数商品登録を妨げない。参照中の店舗・割引の物理削除には履歴の扱いを先に決める必要がある。product_only は旧商品保留を店舗作成に転用させないための印。以下は 0002 時点。
- intake_jobs は Gmail のキーを必須とし、状態は received、rejected と後続処理用の running、failed に限定する。CLI 拡張時は後続 migration で source と受信箱 FK の必須条件を入力元別に変更し、submission_id、input_hash、actor_id を追加する案。grant_id、候補件数、成功状態は権限・候補・監査の導入時に検討する。

## 以下は PR #110 時点の設計案と調査記録

2026年12月14日、main 3dfeec4（PR #109）時点の提案。**公開用の2表を維持し、非公開の4表と既存各表の版列を追加する案**を推奨する。新規 migration、認証、取り込み、公開方法は未確定。学科長・企業側への確認と別途の許可を得るまで本番反映しない。

## 現行スキーマと [Issue #63](https://github.com/H-ampk/butterchickenCalai/issues/63) の進捗

[0001_initial.sql](../workers/migrations/0001_initial.sql) が実装の基準。以下で ? は NULL 可、それ以外は NOT NULL。日時は UTC 秒精度の TEXT（YYYY-MM-DDTHH:mm:ssZ）。日時の書式は CHECK、実在日や業務上の意味は入力時にも検査する。

|実装済み|列と制約|
|---|---|
|shops|id TEXT PK（空白不可）、name・address TEXT（既定は空文字）、name_search・address_search TEXT、latitude・longitude REAL?（両方 NULL または緯度 ±90、経度 ±180 以内）、created_at・updated_at TEXT|
|discounts|id TEXT PK（空白不可）、shop_id TEXT FK → shops.id ON DELETE CASCADE、subject・content TEXT?、regular_price・discount_price・stock INTEGER?、starts_at・ends_at TEXT?（両方あれば開始 < 終了）、created_at・updated_at TEXT。idx_discounts_shop_id が親別検索を支える|

- **再現性を確認**。[ローカル手順](workers-local.md) と [Workers のスクリプト](../workers/package.json) は D1 バインディング DB を使う。空の一時ローカル D1 に migration と [開発 seed](../workers/seeds/development.sql) を適用し店舗4件・割引8件、foreign_key_check 違反なし。PostgreSQL 固有型や本番公開への依存はなく、記載された完了条件3点を既存部分で確認した。追加案の完成や Issue の終了を意味しない。
- **#42 との照合**。[読み取り SQL](../workers/src/readApi/d1Read.ts) は公開2表の列を明示する。[Shop](../frontend/src/types/shop.ts) は座標を number とし、座標欠落・範囲外の店舗を公開しない。[Discount](../frontend/src/types/discount.ts) は shopId が必須、件名・本文・期間は nullable、作成・更新日時は任意。DB に保存できても件名・本文がともに空なら表示対象外。販売前と終了済みは通常一覧から外し、終了済み詳細は他条件を満たせば取得可能。終了で行を削除しない。[API 契約](api-contract.md) の商品項目・書き込み6操作は未確定。
- **残る作業**。[権限案](authorization-design.md) の候補隔離、権限照合、再送、監査、版管理は未実装。[構成](architecture.md) に従い一般利用者テーブルは置かず、お気に入りは IndexedDB のみ。廃止済み6機能の表や未合意のハッシュタグ表も追加しない。

## MVP の範囲と ER 図

図の shops と discounts は既存、ほかは提案。図は主要キーのみ。FK は既存の参照先がある場合に限定し、未登録の予定 ID と監査用の過去 ID は論理参照にする。

```mermaid
erDiagram
    shops ||--o{ discounts : "既存 親店舗"
    shops |o--o{ sender_grants : "案 許可店舗"
    sender_grants |o--o{ intake_jobs : "案 適用した権限"
    intake_jobs ||--o{ candidates : "案 入力行"
    shops |o--o{ candidates : "案 更新先または親"
    discounts |o--o{ candidates : "案 更新先"
    intake_jobs |o--o{ audit_events : "案 処理履歴"
    shops {
        TEXT id PK
    }
    discounts {
        TEXT id PK
        TEXT shop_id FK
    }
    sender_grants {
        TEXT id PK
        TEXT shop_id FK
    }
    intake_jobs {
        TEXT id PK
        TEXT grant_id FK
    }
    candidates {
        TEXT id PK
        TEXT job_id FK
        TEXT shop_id FK
        TEXT discount_id FK
    }
    audit_events {
        TEXT id PK
        TEXT job_id FK
    }
```

|案|利点|代償・移行条件|
|---|---|---|
|MVP の4表|Gmail と CLI で再試行規則を共有。店舗と割引の確認待ちを一緒に検索できる|入力元・対象別の CHECK が増える。小さい投入単位に限る|
|拡張案|受信と投入、店舗と割引の候補詳細、送信者と付与履歴、試行履歴をそれぞれ分ける|結合と移行が増える。複数コマンド、段階承認、大量再処理、送信者ごとの多数の権限が必要になった時に検討|

## 追加列・制約の候補

表ごとに id TEXT PK を持ち、空白不可・再利用禁止とする。列名をまとめた行では型と ? が全列にかかる。日時は現行形式。列挙値は CHECK で限定し、整数は typeof と範囲を検査する。新規 FK の削除動作は RESTRICT を基本とし、公開行の削除で履歴を消さない。既存 CASCADE は変更しないが、追加 FK が物理削除を阻むため削除運用の合意まで実行しない。

### intake_jobs — 取得・投入と最終結果

|列|型|規則|
|---|---|---|
|source, actor_id|TEXT|gmail または cli、実行したシステムまたは管理者の内部 ID|
|mailbox_id, message_id|TEXT?|Gmail のみ両方必須。内部受信箱 ID と Gmail API のメッセージ ID。メールの Message-ID ヘッダーは使わない|
|submission_id|TEXT?|CLI のみ必須。再試行でも同じ投入 ID|
|grant_id|TEXT?|sender_grants.id への FK。受信直後や認可失敗時は空、Gmail 反映時は必須|
|input_hash|TEXT?|正規化規則の版を含む入力の SHA-256。CLI は受付時必須。Gmail は解析前のみ未設定可、確定後は不変|
|received_at|TEXT|取得または投入の日時|
|processed_at, lease_until, claim_token, error_code|TEXT?|直近試行の終了、占有期限、試行識別子、定義済み理由コード。実行中だけ期限と識別子を必須にする|
|state|TEXT|received, running, held, failed, rejected, succeeded|
|attempts, retryable, row_count|INTEGER|試行数と確定した候補件数は 0 以上、再試行可は 0/1。成功には件数 > 0、処理日時あり、再試行不可を要求|

UNIQUE(mailbox_id, message_id) と UNIQUE(submission_id)。CHECK で入力元ごとに他方のキーを NULL とし、必要なキーの NULL・空文字を拒否する。索引は (state, lease_until)、(grant_id)。成功結果は job_id で候補の反映 ID・版と結ぶ。未解析の受信記録だけでは成功にならない。

### candidates — 非公開の店舗・割引候補

|列|型|規則|
|---|---|---|
|job_id, kind, operation|TEXT|intake_jobs.id への FK、shop / discount、create / update|
|line_no, revision|INTEGER|1 以上。UNIQUE(job_id, line_no)。修正ごとに候補版を増やす|
|shop_id, discount_id|TEXT?|それぞれ shops.id、discounts.id への FK。下表の組み合わせを CHECK|
|base_version, parent_version|INTEGER?|更新対象と割引の親店舗の確認時の版。設定時は 1 以上|
|payload, content_hash|TEXT|許可項目だけの JSON と対象・版を含む内容ハッシュ。json_valid とサイズ上限を検討。公開行にする完全な値を検証する|
|latitude, longitude|REAL?|店舗のみ。現行と同じ対・範囲制約。座標は payload に重複保存しない|
|geo_state|TEXT|not_applicable（割引のみ）、pending, review, confirmed, failed。confirmed には座標対が必須|
|validation, decision|TEXT|unchecked / valid / invalid と held / ready / approved / rejected / applied を分離。ready は即公開が合意された場合だけ|
|reason_code, reviewer_id, reviewed_at|TEXT?|保留・却下・不正の理由、確認者内部 ID と日時。承認・却下時は確認者と日時必須|
|reviewed_revision, result_version|INTEGER?|承認時の候補版と反映後の対象版。承認時は revision と一致、反映版は正数|
|result_id|TEXT?|applied の時だけ result_version と対で必須。公開先 ID を保存|

|種類|shop_id|discount_id|base_version|parent_version|
|---|---|---|---|---|
|店舗新規|NULL|NULL|NULL|NULL|
|店舗更新|対象|NULL|必須|NULL|
|割引新規|親|NULL|NULL|必須|
|割引更新|親|対象|必須|必須|

割引更新時は既存の discounts.shop_id と指定親の一致を反映条件に含める。FK 2本だけでは保証できない。親未確定の割引はジョブを held に留め、店舗登録後に解決する。索引は (decision, kind)、(shop_id)、(discount_id)。公開前の値を検索用列や公開用キャッシュにも書かない。

店舗は name・address、割引は subject・content・starts_at・ends_at を基本とし、商品名は subject、定価・割引価格・在庫数は nullable な公開項目とする。検索用の正規化値は反映時に再生成する。[住所変換](geocoding-workers.md) の accepted_candidate でも review に留め、service_error なら failed。直接入力も確認し、住所・座標変更時は確認をやり直す。

### sender_grants — 送信者と操作範囲

|列|型|規則|
|---|---|---|
|sender_id, sender_key|TEXT|送信者内部 ID と照合用の鍵付きダイジェスト案。鍵は DB 外、正規化規則と鍵の版を管理する|
|operation|TEXT|shop_create, shop_update, discount_create のみ。削除・権限変更・未合意の割引更新を拒否|
|shop_id, request_id|TEXT?|既存店は shops.id への FK のみ、新規店舗は事前許可した申請 ID のみ。相互排他|
|active|INTEGER|0/1。取消済みは 0。再付与は新しい行|
|granted_at, expires_at|TEXT|付与 < 期限。処理時刻がこの半開区間内であること|
|revoked_at|TEXT?|取消時は必須、付与以後。未取消は NULL|

索引 (sender_key, operation, shop_id)、(shop_id)、UNIQUE(request_id)。新規店舗の許可は成功時に active を 0 にし、消費は取消と区別して revoked_at を空のまま監査に残す。申請 ID は確認済みの入力に結び付け、再利用を拒否する。重複する有効な付与は管理時に拒否し、照合が曖昧なら保留。送信者の真正性は別途確認する。ダイジェスト一致や From だけで認可しない。実アドレスや秘密をコミットしない。

### audit_events — 追記専用の操作履歴

|列|型|規則|
|---|---|---|
|actor_id, action, target_kind, target_id|TEXT|内部主体、受付・確認・修正・承認・却下・反映・再試行・付与・取消等の列挙、対象種別と内部 ID。対象未確定ならジョブ自体を指す|
|job_id|TEXT?|intake_jobs.id への FK。権限管理等は NULL 可|
|occurred_at, outcome|TEXT|処理時刻、success / denied / conflict / error|
|before_version, after_version|INTEGER?|対象の変更前後の正の版。新規は前なし、失敗は後なし。版のない対象は両方なし|
|reason_code|TEXT?|成功以外は必須。固定コードのみ|

索引 (target_kind, target_id, occurred_at)、(job_id, occurred_at)。対象 ID は削除後も残す。実行経路に履歴の編集・削除操作を用意しない。DB 管理者による改変まで防げる保証はない。メール全文、認証情報、自由記述の例外、個人連絡先を保存しない。

## 状態遷移と公開境界

1. **受付**。Gmail は取得時、CLI は試行表示用の投入時に received を一意に登録する。重複時は再認可して既存状態を返す。CLI の同一 ID でハッシュ・主体が異なる場合は拒否。別メール ID の商品再送をハッシュだけで更新扱いにしない。
2. **処理**。received または再試行可能な failed を条件付き UPDATE … RETURNING で running にする。取得できた1件だけが試行数を加算し、新しい claim_token と期限を持つ。期限切れの running は成功記録と試行上限を確認して再取得する。古い試行の完了通知は識別子不一致で拒否する。
3. **判断**。入力検証・本人確認・店舗権限・座標・公開方針のいずれかが未確定なら held。明確な不正・却下は rejected で終了。修正は候補版を進め、ハッシュを再計算し、承認情報を消して再検証する。承認制なら全件 approved、即公開なら全件 ready の場合のみ、権限を再確認して held から再び running に移す。未決定中はどちらにも進めない。
4. **確定**。公開行、候補の applied と結果、ジョブの succeeded、監査成功を同時に確定する。succeeded と rejected は終端。訂正は新規投入として関連を履歴に残す。一時障害なら failed、版競合なら held に戻して差分を再確認する。いずれも占有を解放する。

保留中は新規行を公開2表へ挿入せず、更新では旧公開版を残す。公開 GET 5本の SELECT・JOIN・レスポンス型は変更しない。候補や履歴を UNION、検索、詳細、エラー応答、静的ファイルに含めない。同じ DB なので表の分離だけではアクセス制御にならない。公開経路の固定 SQL・出力列を限定し、管理用処理は別途認可する。

## 競合・重複を防ぐ反映単位

- shops と discounts のそれぞれに version INTEGER NOT NULL DEFAULT 1 を追加する案。正の安全な整数に限定する。更新は ID と期待版が一致した場合だけ版を 1 増やす。割引の新規・更新でも親店舗の版を進める。秒精度の updated_at や HTTP の ETag、If-Match、Idempotency-Key は使わない。
- MVP では1ジョブを1候補に絞る。CLI は投入識別子と行番号から行単位の submission_id を作り、全体ハッシュを input_hash として別に比較する。受付時に全行を一括確保し、再投入時は先頭行のキーで元の全体ハッシュを照合し、全行のキー集合も突合する。空ファイル・上限超過は拒否する。ファイル全体の反映は非原子的で、成功行と保留行を明示する。複数命令メールは保留する。
- CLI と Gmail は同じ反映規則を使う。外部 API 呼び出しは事前に終え、同一 D1 の短い batch に固定 SQL とバインド値を渡す。下記は Workers バインディングを利用できる前提の設計。CLI から同等の原子性・権限分離を保証する経路は未検証で、個別のコマンド連続実行で代用しない。

### 反映 batch の順序案

1. 対象ジョブ・試行識別子・期限・候補件数・候補版・内容ハッシュ・公開条件・有効な付与・親子関係・期待版を同時に照合する。新規店舗なら申請 ID と使い切り条件も照合する。外部の管理者権限は直前にも再確認し、失効との時間差を許容できない場合は DB 内に権限版を持たせるまで反映しない。
2. 条件付き更新の **0件は SQL エラーにならない**。先頭で監査行の必須 target_id に「条件を満たす場合のみ ID を返すスカラー副問い合わせ」を渡し、該当なしなら NULL で NOT NULL 違反にする案。対象は一意キーで限定する。監査行も失敗時は取り消される。INSERT OR IGNORE や REPLACE で失敗を隠さない。
3. 新規は未使用 ID で INSERT、更新は対象版を条件に UPDATE。親版、必要なら許可の消費、候補の結果 ID・版を記録する。最後にジョブを成功へ更新する際、公開行・親版・候補・監査の期待する事後状態が揃わなければ必須 state を NULL にする。最後の UPDATE 自体は冒頭で存在を保証した不変のジョブ PK だけで指定する。batch の戻り値を見てからの取り消しには依存しない。
4. 失敗時は別の条件付き処理で自分の試行だけに失敗理由と監査を記録する。応答喪失なら先に一意キーで確定結果を再照会し、成功済みを失敗で上書きしない。再試行は上限・待機時間を設け、権限取消・期限切れ・競合を自動で通さない。クラッシュ時は期限付き占有から回復する。

## D1 の公式仕様と検証範囲

2026年12月14日に確認。以下の仕様と、上記のアプリ固有の設計案を区別する。

|根拠|確認した仕様と設計への影響|
|---|---|
|[型変換](https://developers.cloudflare.com/d1/worker-api/)・[SQL](https://developers.cloudflare.com/d1/sql-api/sql-statements/)・[SQLite の制約](https://www.sqlite.org/lang_createtable.html)|SQLite 系の TEXT、INTEGER、REAL、BLOB、NULL を扱う。真偽は 0/1。JS の安全整数範囲に制限する。CHECK は NULL で通り得て UNIQUE は NULL 同士を重複としないため、必須列・組み合わせを明示する|
|[外部キー](https://developers.cloudflare.com/d1/sql-api/foreign-keys/)・[索引](https://developers.cloudflare.com/d1/best-practices/use-indexes/)|FK は既定で有効。遅延検査は無効化ではなく CASCADE も止めない。索引は EXPLAIN QUERY PLAN と実測で選び、PK・UNIQUE の索引を重複作成しない|
|[batch](https://developers.cloudflare.com/d1/worker-api/d1-database/)・[制限と並行処理](https://developers.cloudflare.com/d1/platform/limits/)|同一 DB はクエリを順に処理するが、別々の読取と更新の間には他処理が入る。batch は順番に1トランザクションで実行され、文またはコミットの失敗で全体が取り消される。手動の BEGIN / COMMIT は使わない|
|[料金](https://developers.cloudflare.com/d1/platform/pricing/)・[上限](https://developers.cloudflare.com/d1/platform/limits/)|Free はアカウント当たり読取500万行/日、書込10万行/日、合計5 GB、最大10 DB、1 DB 500 MB。索引更新も書込を増やす。候補 JSON、監査、索引の増加と再試行を含め rows_read、rows_written、size_after を測る|

容量の概算は「1日当たりの投入数 × 保存日数 × 1件当たりの候補・ジョブ・監査・索引の平均合計バイト」。例えば1日100件、合計4 KiB/件なら30日で約11.7 MiB の増分。保存期間の決定値ではない。削除時に一意キーを先に失うと再取り込みが起きる。本文を保存せず、候補の消去と重複防止キーの保持を別に判断する。履歴の参照制約と匿名化の扱いも合意する。

## 移行・復旧計画

1. [migration 手順](https://developers.cloudflare.com/d1/reference/migrations/) に従い 0001 は固定する。合意後の後続ファイルで版列を既定値付きで追加し、付与 → ジョブ → 候補 → 監査の順に作成する。既存 ID・検索列・日時・親子関係は書き換えない。
2. workers で空と既存 seed 入りの別々の一時領域を用意し、wrangler d1 migrations list DB --local と apply DB --local にそれぞれ --persist-to で一時領域を指定する。未適用分、件数、版初期値、foreign_key_check、integrity_check、再適用時の差分なしを確認する。[リセット用 SQL](../workers/seeds/reset-development.sql) は公開行を消すため既存環境で実行しない。追加 FK 導入後のテストは使い捨て DB で行う。
3. 本番移行は別承認。事前に書き込みを停止し、復旧基準時刻・ブックマークと保護したエクスポートを確保する。[Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) の復元範囲は Free 7日、Paid 30日。復元は DB 全体に及び、基準時点以後の正当な変更や重複防止記録も戻る。障害時は Cron と CLI を止め、復旧点を確認し、復元後に公開件数・FK・監査と外部の受付記録を突合してから再開する。期間外に備え別環境への復元訓練とバックアップの保持・アクセス管理を決める。

## 関連 Issue と判断待ち

- #42・#49・#58・#62：商品名、定価、割引価格、在庫数の必須化、管理者認証、CLI 実行環境と DB 権限分離、ファイル形式・部分成功の許容を確認する。HTTP 書き込み API を前提にしない。
- #48・#82・#83・#85：入力検査、Gmail OAuth、送信者本人確認、操作許可、取得記録を分ける。本人確認方法は未決定。取得権限を登録権限に流用しない。
- #84・#86・#87・#88：Geolonia の本番採用、座標確定者、別 ID の商品再送を追加とするか更新とするか、更新の一致キーは未決定。同名だけでは上書きしない。
- #89：架空データで公開 GET 全5本と検索に候補固有の値が出ないこと、保留更新で旧版が残ること、二重取得・同時反映・権限取消・途中失敗・応答喪失・期限切れ試行を検証する。追加表の完全な DDL、実 D1 の競合・復元、反映 batch 全体は未検証。
- #90：即公開か承認制かは学科長・企業側へ確認する。承認必須なら P0 への変更を検討する。履歴ごとの保存期間、試行上限、店舗・割引の物理削除と復旧時の照合責任者は未決定。
