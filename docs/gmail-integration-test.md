# #89 模擬 Gmail から店舗・商品表示までの結合確認

2026-12-14、Windows、Node 24.12.0。基点 origin/main 132d226（#111〜#118 取込済み）。
**店舗一覧は合格。商品は取得まで合格。商品表示と地図を含む全体結合は未完了。**

## 再現手順

両パッケージの lockfile に従って依存を用意し、リポジトリ直下から PowerShell で実行する。

```powershell
$env:WRANGLER_SEND_METRICS='false'
$env:CHROME_BIN='C:\Program Files\Google\Chrome\Application\chrome.exe'
Set-Location frontend
npm test
npx --no-install tsc --noEmit
npm run build
Set-Location ../workers
npm test
npm run check
node --test test/gmailDisplay.mjs
npx --no-install wrangler deploy --dry-run
git diff --check origin/main...HEAD
```

最後の Node テストを以下で「通し」と呼ぶ。通常の npm test とは別実行。CHROME_BIN 省略時はブラウザのみスキップ。
毎回空の一時ディレクトリに Wrangler --local で 0001〜0004 を順に適用し、同じ v3 を remoteBindings 無効のプロキシで開く。開発 DB、実 Gmail、リモート D1、Cron、デプロイは使わない。
テストが pollLocal と registerMail を順に呼び、後者の再取得にも同じ模擬メールを渡す。公開 GET はループバック HTTP から respondToReadApi に同じ DB と固定時刻を渡す。VITE_DATA_SOURCE=api、基底 URL はその HTTP サーバー。通常 Worker の自動起動・定期実行や外部通信の確認は含まない。

## 通し試験

|操作・関連 Issue|期待|実測・判定|
|---|---|---|
|模擬 OAuth → SDGS 店舗メール取得 → 受付 → 再取得と解析 → 模擬送信者認可・明示公開 #82 #83 #85 #86 #63|1件受付し店舗を保存|合格。受付ジョブの店舗 UUID を取得。通常 GET → getShops で同 ID、架空星雲店、住所空、緯度 35.25、経度 139.5|
|その UUID で商品メールを取得し対象店舗の許可と公開許可を渡す #87 #58 #42 #45|商品 ID と店舗 ID が一致し値を維持|合格。受付の割引 UUID が公開商品 ID。getDiscounts で同店舗、架空星パン、定価500、割引320、在庫2。開始 2026-12-30T23:30:00Z、終了 2026-12-31T01:00:00Z|
|12/31 JST 08:29:59、08:30、09:00、10:00、10:00:01 に通常一覧を再取得 #50|開始を含み終了を除外、行は維持|合格。2商品の件数は順に 0、2、2、0、0。終了後も全保存行一致|
|別のゼロ値メールと後から追加した旧形式行を比較 #42 #45|価格2項目と在庫で 0 を欠損扱いしない|合格。3項目ともメールは数値 0、旧行は null。旧行は D1 へ試験用に直接追加|
|Chrome で一時 Vite ビルドのホームから地図画面へ移動 #67 #68 #89|スマホ・PC 幅で API 店舗を表示|合格。実測 innerWidth 390 / 1280、GET /api/v1/shops、店舗2件、架空星雲店と座標を DOM で確認。実機や見た目の精査は未検証|
|同画面と両取得関数に HTTP 503 #45 #89|モックへ切り替えない|合格。800px で取得失敗表示、店舗行なし。両関数とも例外|
|商品一覧・店舗詳細・期間終了時の画面 #67 #70 #50|店舗に紐付いた商品と価格・在庫を表示し終了時に隠す|未実装。main の MapPage は getShops のみ。商品表示と終了時の画面変化は未検証|
|試験末尾に旧形式19件ずつ追加 #99|全21件取得|不合格。shops、discounts とも total 21 に対し取得20。次ページ取得は未実装。診断出力で観測し、制限を合格条件にはしていない|

## 異常系と公開境界

通し試験は正常登録後、各入力の処理直後に shops と discounts の全列・全行を直前の基準と比較。最後に同じ DB の通常一覧と店舗 DOM を検査する。商品 DOM は存在しない。下表の既存試験は別の一時 DB または単体試験であり、通し試験と区別する。

|手順・関連 Issue|期待|実測・判定|
|---|---|---|
|通しで対象外件名、不明命令、緯度91、住所のみ #82 #84 #85|登録しない|合格。件名違いは受付数0、他は拒否。住所構文・変換は仕様決定待ち|
|通しで存在しない UUID、送信者拒否、実在する別の架空店舗への登録、公開不許可 #58 #86 #87 #90|無許可の公開を防ぐ|合格。前3例は拒否、公開不許可は保留|
|通しで定価超過、負在庫、2月30日 #82 #87|拒否|合格。全行不変|
|通しで同一 ID 再取得、別 ID 同名商品の価格変更 #88|再登録・上書きを防ぐ|合格。再受付0、別メール保留|
|通しで通信例外、401、403 #83 #85|新規受付なし、失敗を検出|合格。各0件、エラーあり。既存 gmailAuth / gmailD1 でも認証失敗・停止を確認|
|既存 shopRegistration / productRegistration で INSERT 中断、成功後に応答を破棄し再試行 #63 #88|失敗時は部分保存なし、成功分は1回|合格。失敗時は登録 ID 未確定、応答喪失後は成功状態を保持し再登録不可。この障害直後の DOM は未検証|
|既存 mailCommand で「直接」「再作成」「全自動」、通しで SQL 文字列 #48 #82|命令として拒否|合格。メールの SQL は実行しない|
|通しの console 5種、公開 JSON、Chrome DOM、既存 gmailD1 と変更差分を確認 #48 #58|秘密・内部情報を公開しない|合格（観測範囲）。模擬 OAuth 値、本文、メッセージ識別子、受付・占有・ページ情報、認可情報の漏出を検出せず。公開項目は既存 publicJson と照合。実秘密は使用せず。全履歴・外部ログ・本番認可は未検証|

## 他担当成果物と #54 への引き継ぎ

作業開始時のリモート heads と Open PR（0件）を読み取り確認。下記は関連ブランチの先端。未提出は確認した GitHub 上の範囲に限り、手元の作業状況は未確認。

|ブランチ・先端|確認範囲|
|---|---|
|main 132d226、feat/react-frontend d518089|#80 の React ホーム、開発用店舗一覧、地図枠、style.css。店舗詳細と商品一覧は main にない|
|feature/hinalab-page 05a9727|HTML.home の HINALAB.html、hinalab.css、画像、静的商品リンク。リンク先 shop-detail.html と map.html は同枝で未提出。React へ未統合|
|feat/ts03-api-source-switch 83e9d38、feature/shop-search 501c497、feature/issue-45-read-api-d1 81cef9b|API 切替、検索補助、D1 参照。詳細 UI とは別|
|feature/issue-84-geocoding-core 1f41e1f、feature/issue-84-review-data 7dc3d95、fix/issue-101-geolonia-cache 33619cc|住所変換、確認用データ、キャッシュ処理。#61 の提供地図とは別|
|sql/create_tables 04a8326、feat/issue-63-d1-intake 2284096|SQL 資料と受付永続化。試験は main の migrations のみ|
|feat/issue-82-mail-command e92b982、feat/issue-83-gmail-auth 31117fe、feat/issue-85-gmail-fetch 545794f|解析、認証、取得|
|feat/issue-86-shop-registration 6cdffe5、feat/issue-87-product-registration e3b3934、fix/issue-88-registration-integrity 90d12ff、feat/issue-42-45-public-product-fields 17e20c2|店舗・商品登録、重複対策、公開項目|

1. #61 の提供ソースと受領報告はリポジトリ上で未提出、外部受領は未確認。#47・#61 のコメントと #80 の画面を確認。#47 #68 の実地図は未実装。受領・利用条件確認後に位置、詳細導線、不正座標のピン抑止を検証する。
2. 年末提出前に #67 #70 の画面統合とデータ接続の担当を確認し、#50 の境界時刻と #99 の21件以上を実画面で再試験する。レイアウト Issue だけで接続担当が確定したとは扱わない。
3. #58 #90 の本番認可・公開承認、#84 の住所、#88 の別メール更新規則は仕様決定待ち。#59 の許可済み環境での確認は未検証。#54 では採用範囲と未解決項目を分けて判定する。
