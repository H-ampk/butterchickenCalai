# Geolonia の Workers 検証と採用条件

[Issue #84](https://github.com/H-ampk/butterchickenCalai/issues/84) と [Issue #101](https://github.com/H-ampk/butterchickenCalai/issues/101) の検証記録。**Geolonia は候補として維持し、本番採用は保留する。** 緯度・経度の直接入力方式を維持する。住所から得た座標は候補とし、確定座標として自動公開しない。

## 既存実装と今回の検証

[PR #100](https://github.com/H-ampk/butterchickenCalai/pull/100) の正規化・座標判定・障害分類、[PR #102](https://github.com/H-ampk/butterchickenCalai/pull/102) の手動確認データ、[PR #103](https://github.com/H-ampk/butterchickenCalai/pull/103) の取得ガードを使用した。現行の固定版は `@geolonia/normalize-japanese-addresses@3.1.3`。住所と座標の両方がレベル 8 で、住所の構成要素が整合し、未解決の文字列がなく、座標が有効範囲内であれば `accepted_candidate` になる。町字代表点や未解決部分が残る結果は確認に回す。通信・解析の例外は `service_error` とし、候補座標を返さない。

| 検証 | 結果 |
| --- | --- |
| ローカルの workerd と HTTP フィクスチャ | 同じ住所と別の住所の変換を、先行する 503 応答の待機中に実行。先行リクエストは `service_error`、並行実行と復旧後は候補座標を返した |
| 不正な本文とタイムアウト | JSON の `data` 欠落、CSV のバイト数不一致、同じ長さの不正な CSV ヘッダー、5 秒の取得タイムアウトを検出。次の呼び出しで正常データを再取得した。正常な町字代表点は `needs_review` となり、手動確認データに参考点を残した |
| ローカルの workerd と公開住所データ v2 | 2026-12-14 JST、固定の公開住所で各 1 回実行。広島市役所の住所はレベル 8 の `accepted_candidate`、東京都庁の住所はレベル 3 の `needs_review` で確定用の候補座標は空だった。実ネットワークの疎通と 2 件の挙動を確認した |
| Wrangler 4.157.0 の dry-run | 現行入口は 28.50 KiB（gzip 6.91 KiB）。住所変換と手動確認データを含む検証専用入口は 104.93 KiB（gzip 29.01 KiB） |

取得ガードは設定先のオリジンとパスを照合し、Workers の fetch ではリダイレクトを追従せず非 2xx として扱う。5 秒は Workers の **各取得** に適用する検証上の値。変換全体の上限や本番の運用値は未決定。JSON の配列の中身や、正しいヘッダー・長さを持つ CSV の各行までは検証していない。座標の範囲と認識レベルの確認は、既存の座標判定が担当する。

3.1.3 の Workers 用エントリーは取得関数の注入を公開していない。正規化中は isolate 内の `globalThis.fetch` を共有のラッパーで包み、最後の呼び出しが終了した時点で復元する。検証は取得先を固定した同一 isolate 内での重なりを対象とした。実行中に設定先を変更する用途や、同じ取得先を使う他の機能との共存は未検証。ライブラリのキャッシュはリクエストをまたぎ、コールドミスで進行中の取得を共有しない。並行したコールドミス時の重複通信、データ更新時のキャッシュ滞留、多数の市区町村を処理した際のメモリ増加を本番接続前に評価する。

## ライセンスと提供条件

- Issue #84 が挙げる [Community Geocoder](https://github.com/geolonia/community-geocoder#ライセンス利用規約) は別の API。提供元はソースを MIT とし、取得した座標の利用方法を制限していない。市区町村や都道府県までしか認識できないときも代表点を返す。この API は今回呼び出していない。
- 検証対象の [住所正規化ライブラリ](https://github.com/geolonia/normalize-japanese-addresses/blob/master/LICENSE.txt) と [住所データ v2 の生成スクリプト](https://github.com/geolonia/japanese-addresses-v2#ライセンス) は MIT。コードを再配布する場合は著作権表示と許諾文を同梱する。住所データ v2 自体は [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja)。データやその加工物を公開・再配布する場合は、Geolonia の出典、元データへのリンク、CC BY 4.0 へのリンク、加工の有無を表示する。出典の表記案は「デジタル庁『アドレス・ベース・レジストリ』をもとに株式会社 Geolonia が作成した『Geolonia 住所データ v2』（CC BY 4.0）」。自前配信時には使用するデータ版と元データの条件も確認する。[元データ一覧](https://github.com/geolonia/japanese-addresses-v2/blob/main/DATA.md)
- [住所データ v2 の公開 API](https://github.com/geolonia/japanese-addresses-v2#api) は、提供元の案内では無料・利用制限なしで公開されている。公開停止・変更の可能性が明記されており、商用稼働には自前ホスティングを推奨している。SLA、停止予告、継続的な大量処理の許容範囲、有償ホスティングの価格は確認できていない。ライブラリは都道府県・市区町村別のデータと必要に応じた Range 付きファイルを取得する。自前配信を選ぶ場合は、同じ版の JSON と CSV を一緒に切り替え、Range 応答と復旧手順を検証する。
- [上流 v3.2.0](https://github.com/geolonia/normalize-japanese-addresses/releases/tag/v3.2.0) は公開済み。取得失敗の例外化、一過性障害の最大 3 回の試行、Range エラーの改善、住所照合の修正を含む。固定版のロックファイルには上流が修正対象とした `japanese-numeral@1.1.0` が残り、Workers 用配布物にも数値変換がバンドルされている。**任意入力につなぐ前に修正版への更新と再検証が必要。** v3.2.0 で今回のガードをどこまで減らせるか、再試行回数と待ち時間が許容範囲かは未検証。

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

本番採用の判断には、修正版での再検証、対象地域の住居表示・地番・曖昧な住所の精度確認、負荷と費用の計測、停止時の保留・手動入力への切替手順が必要。座標を誰が確認・修正するかは [#58](https://github.com/H-ampk/butterchickenCalai/issues/58)、書き込み API の契約は [#42](https://github.com/H-ampk/butterchickenCalai/issues/42)、住所原文や変換状態の保存方法は [#63](https://github.com/H-ampk/butterchickenCalai/issues/63) に残す。メールの住所形式と確認画面の要否も未決定。#84 と #101 は継続する。
