# Geolonia の Workers 検証と採用条件

[Issue #84](https://github.com/H-ampk/butterchickenCalai/issues/84) と [Issue #101](https://github.com/H-ampk/butterchickenCalai/issues/101) の検証記録。**Geolonia は候補として維持し、本番採用は保留する。** 緯度・経度の直接入力方式を維持する。住所から得た座標は候補とし、確定座標として自動公開しない。

## 既存実装と今回の検証

[PR #100](https://github.com/H-ampk/butterchickenCalai/pull/100) の正規化・座標判定・障害分類、[PR #102](https://github.com/H-ampk/butterchickenCalai/pull/102) の手動確認データ、[PR #103](https://github.com/H-ampk/butterchickenCalai/pull/103) の取得ガード、[PR #105](https://github.com/H-ampk/butterchickenCalai/pull/105) のローカル検証を引き継いだ。固定版を `@geolonia/normalize-japanese-addresses@3.2.0` に更新した。住所と座標の両方がレベル 8 で、住所の構成要素が整合し、未解決の文字列がなく、座標が有効範囲内であれば `accepted_candidate` になる。町字代表点や未解決部分が残る結果は確認に回す。通信・解析の例外は `service_error` とし、候補座標を返さない。

| 検証 | 結果 |
| --- | --- |
| ローカルの workerd と HTTP フィクスチャ | 503 を待つ間に同一 isolate で同じ住所と別の住所の変換が成功。503 が試行上限まで続いた変換は `service_error` になり、同じ住所を次回実行すると復旧。429 は同一呼び出しの再試行で復旧し、404 は 1 回で失敗 |
| 不正な本文とタイムアウト | 不正な JSON、`data` 欠落、ヘッダーが正しい短い CSV、同じ長さの不正な CSV ヘッダー、5 秒の取得タイムアウトから回復。町字代表点は `needs_review` になり、確認データに参考点を残した |
| ローカルの workerd と公開住所データ v2 | 3.2.0 で広島市役所の固定の公開住所を再検証。前回の 3.1.3 と同じレベル 8 の候補を取得。東京都庁の公開住所は前回の 3.1.3 でレベル 3 の `needs_review` を確認 |
| Wrangler 4.157.0 の dry-run | 通常バンドルは 28.50 KiB（gzip 6.91 KiB）。Geolonia と手動確認データを含む検証バンドルは 107.91 KiB（gzip 29.79 KiB）。前回の検証バンドルは 104.93 KiB |

## 3.2.0 の差分と取得ガード

- `normalize()`、`NormalizeResult`、`config.japaneseAddressesApi` と既定の住所データ v2 の URL は維持されている。3.2.0 は取得失敗を例外にし、同じ名称の丁目の照合も修正した。上流の最低 Node.js バージョンは 18 から 22 に上がった。検証は Node.js 24.12.0 と Wrangler 同梱の workerd で実施した。[3.2.0 リリースノート](https://github.com/geolonia/normalize-japanese-addresses/releases/tag/v3.2.0)
- ロックファイルの `japanese-numeral` は 1.1.0 から ReDoS 修正済みの 1.1.1 に更新。Geolonia 専用の `undici@6.29.1` は削除された。3.2.0 が範囲下限を引き上げた `lru-cache` と `papaparse` は、既にロックされていた 11.5.3 と 5.7.1 を維持する。`japanese-addresses-v2` の npm 依存は 0.0.5 のまま。
- HTTP ステータスと Range のバイト長チェックを上流に委ね、独自の HTTP 例外生成、Range ヘッダーの解析と長さ比較、Node 向けの `requestHandlers.http` 差し替えを削除した。障害分類は上流の `(HTTP 503)` などの形式と、タイムアウトを保持する `Error.cause` に対応した。
- Workers 用エントリーに公開の fetch 注入口がないため、`globalThis.fetch` の一時差し替えを維持した。上流の非公開 API や変換全体をタイマーと競合させる方法では、各通信の中断とキャッシュ前の形式検証を合わせて維持できない。ガードは設定したオリジンとパスに限定し、各取得を 5 秒で中断する。リダイレクトは追従せず、非 2xx の本文を破棄し、成功した本文の UTF-8、JSON の `data` 配列、CSV ヘッダーを検証する。JSON 配列や CSV 各行の内容検証は範囲外。
- 差し替えは最後の正規化呼び出しの終了時に復元する。検証は取得先を固定した同一 isolate が対象。実行中の取得先変更や同一配信先を使う他の機能との共存は未検証。キャッシュはリクエストをまたぎ、同時のコールドミスで取得を共有しない。重複通信、更新時のキャッシュ滞留、キャッシュによるメモリ増加は本番接続前に評価する。

## 再試行と待ち時間

3.1.3 と従来ガードでは、失敗したリソースを 1 回で打ち切り、次の変換呼び出しで再取得した。3.2.0 は一過性の障害に初回を含め最大 3 回試行する。以下の回数は変換全体ではなく、障害を発生させた 1 リソースへのサブリクエスト数。

| 条件 | 3.1.3 と従来ガード | 3.2.0 のローカル検証 |
| --- | --- | --- |
| 503 または 429 が継続 | 1 回、バックオフなし | 3 回。Node の 503 は約 115 / 209 ms、429 は約 103 / 210 ms の試行間隔 |
| 429 の次に正常応答 | 次回の呼び出しで再取得 | workerd で同じ呼び出し中に 2 回で復旧 |
| 404 | 1 回 | 1 回。次回の呼び出しで正常応答を再取得 |
| 不正 JSON、短い CSV | 1 回 | Node でそれぞれ 3 回。試行間隔は約 100 / 200 ms |
| 各試行がタイムアウト | 1 回、約 5 秒 | workerd で 3 回、変換全体の応答は約 15.4 秒。次回の呼び出しで復旧 |

概算では、1 リソースが 3 回タイムアウトすると 5 秒 × 3 回と 100 / 200 ms の待機がかかる。複数リソースを順に取得する変換全体の上限は別途必要。これらはローカルの観測値で、Cloudflare 上の CPU 時間や本番の待ち時間・費用の見積もりには使っていない。

## ライセンスと提供条件

- Issue #84 が挙げる [Community Geocoder](https://github.com/geolonia/community-geocoder#ライセンス利用規約) は別の API。提供元はソースを MIT とし、取得した座標の利用方法を制限していない。市区町村や都道府県までしか認識できないときも代表点を返す。この API は今回呼び出していない。
- 検証対象の [住所正規化ライブラリ](https://github.com/geolonia/normalize-japanese-addresses/blob/master/LICENSE.txt) と [住所データ v2 の生成スクリプト](https://github.com/geolonia/japanese-addresses-v2#ライセンス) は MIT。コードを再配布する場合は著作権表示と許諾文を同梱する。住所データ v2 自体は [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja)。データやその加工物を公開・再配布する場合は、Geolonia の出典、元データへのリンク、CC BY 4.0 へのリンク、加工の有無を表示する。出典の表記案は「デジタル庁『アドレス・ベース・レジストリ』をもとに株式会社 Geolonia が作成した『Geolonia 住所データ v2』（CC BY 4.0）」。自前配信時には使用するデータ版と元データの条件も確認する。[元データ一覧](https://github.com/geolonia/japanese-addresses-v2/blob/main/DATA.md)
- [住所データ v2 の公開 API](https://github.com/geolonia/japanese-addresses-v2#api) は、提供元の案内では無料・利用制限なしで公開されている。公開停止・変更の可能性が明記されており、商用稼働には自前ホスティングを推奨している。SLA、停止予告、継続的な大量処理の許容範囲、有償ホスティングの価格は確認できていない。ライブラリは都道府県・市区町村別のデータと必要に応じた Range 付きファイルを取得する。自前配信を選ぶ場合は、同じ版の JSON と CSV を一緒に切り替え、Range 応答と復旧手順を検証する。

## Workers の容量と運用コスト

| 項目 | Cloudflare の公開上限・料金 | 今回の確認範囲 |
| --- | --- | --- |
| CPU | Free は 10 ms/リクエスト。Paid の HTTP は既定 30 秒、構成で最大 5 分 | 未計測。ローカルの応答時間にはネットワーク待ちが入る |
| メモリ | 128 MB/isolate | 未計測。本文の一時バッファ、JSON の検証と再解析、ライブラリのキャッシュを含めて測る必要がある |
| subrequest | Free は 50/リクエスト、Paid は既定 10,000/リクエスト。同時外向き接続は 6/リクエスト | フィクスチャで JSON と Range 付き取得の経路を確認。実環境でのリクエスト数、キャッシュヒット率、継続負荷は未計測 |
| バンドルと起動 | 非圧縮 64 MiB、起動 1 秒 | バンドルサイズを実測。Cloudflare 上の起動時間は未計測 |
| 費用 | Free は 100,000 リクエスト/日。Paid は月額最低 5 米ドルで、リクエスト数と CPU 使用量が料金に影響 | 本番の呼び出し件数、Worker 使用量、独自配信時のストレージ・転送費、運用工数は未見積もり |

[Cloudflare Workers の上限](https://developers.cloudflare.com/workers/platform/limits/)・[料金](https://developers.cloudflare.com/workers/platform/pricing/)

## 再現方法

`frontend/dist` がない場合は、先に `frontend` で依存関係を入れ、`npm run build` を実行する。以下は `workers` から実行する。通常のテストの住所変換先はループバック上の HTTP フィクスチャで、Geolonia には通信しない。

```sh
npm ci
npm test
npm run check
npx wrangler deploy --dry-run
npx wrangler deploy --dry-run --config wrangler.geocoding-test.jsonc
```

実データの疎通を再確認する場合は、`npx wrangler dev --local --ip 127.0.0.1 --config wrangler.geocoding-test.jsonc --var ADDRESS_DATA_URL:https://japanese-addresses-v2.geoloniamaps.com/api/ja` を起動し、表示されたローカル URL の `/public-data` に 1 回 GET する。任意の住所を引数に取らない。検証構成は公開ルート、D1、Gmail やリモートバインディングを持たない。本番 Worker は検証入口を import しない。

## Issue #84 の判定

| 完了条件 | 状況 |
| --- | --- |
| ライセンス、精度、利用形態、Workers 互換性 | 一次資料とローカル検証結果を記録。精度の網羅評価と Cloudflare 上での稼働検証は未完了 |
| 採用時の日本住所からの座標変換 | フィクスチャと公開住所 1 件で番地レベルの候補を確認。正式採用と対象地域の精度基準は未決定 |
| 失敗を保留し、公開しない | 変換モジュールと確認用データで確認。店舗登録・公開フローとの結合は未実施 |
| 不正な座標を DB に登録しない | 既存の範囲チェックが不正座標を破棄することをテスト。D1 への保存経路と結合検証は未実装 |
| 緯度・経度の直接指定を維持 | 既存方式と公開条件への変更なし |
| API 利用制限と運用費 | 公開条件、プラットフォーム上限、費用要因を記録。提供元との条件確認と実運用の費用見積もりは未完了 |
| 採用可否と代替 | 本番採用を保留。代替の選定は未決定 |

本番採用の判断には、対象地域の住居表示・地番・曖昧な住所の精度確認、負荷と費用の計測、停止時の保留・手動入力への切替手順が必要。座標を誰が確認・修正するかは [#58](https://github.com/H-ampk/butterchickenCalai/issues/58)、書き込み API の契約は [#42](https://github.com/H-ampk/butterchickenCalai/issues/42)、住所原文や変換状態の保存方法は [#63](https://github.com/H-ampk/butterchickenCalai/issues/63) に残す。メールの住所形式と確認画面の要否も未決定。#84 は継続する。

## Issue #101 の判定

| 完了条件 | 検証結果 |
| --- | --- |
| 非 2xx を正常データとしてキャッシュしない | 503、429、404 の応答後も、同じ住所で正常データを取得できた |
| 503 復旧後に正常な住所変換が可能 | workerd で CSV の 503 が試行上限に達した後、次の変換の候補座標が期待値と一致した |
| 通信障害を座標精度不足と区別 | 障害とタイムアウトは `service_error`。町字代表点は `needs_review` で参考点のみ |
| テスト・型チェック | Workers の `npm test` と `npm run check` が成功 |
| 対応方式と運用リスク | 上流に委ねた処理、一時差し替えが残る理由、再試行の実測と未検証の項目を本書に記録 |

変更ブランチで完了条件を満たした。#101 は変更が `main` に反映された後にクローズ可能。#84 の本番採用判断は保留する。
