# API連携方針

[Issue #42](https://github.com/H-ampk/butterchickenCalai/issues/42) の読み取り方針と判断履歴を維持し、現行実装と書き込み案を区別します。読み取りは開発責任者との設計検討で採用した方針です。書き込みは未決定で、チーム全体の正式レビューや学科長・企業側の承認を示すものではありません。

[Issue #4](https://github.com/H-ampk/butterchickenCalai/issues/4) は、この仕様作業の再編成前の Issue です。仕様の合意が終わったという意味では扱いません。読み取りの実装は [Issue #45](https://github.com/H-ampk/butterchickenCalai/issues/45) の範囲です。#45 は、下の「開発責任者との設計検討で採用した方針」を読み取りの前提にします。学科長・企業側の未決定事項を、#45 の実装の中で埋めません。

## 文書の区分

| 区分 | 意味 | この文書での置き場所 |
| --- | --- | --- |
| 現行の実装 | `main` にあるもの | 「現行の実装」 |
| 既に合意された方針 | この設計検討より前に、文書へ採用しているもの。環境も実装も未了のものを含む | 「既に合意された方針」 |
| 開発責任者との設計検討で採用した方針 | 開発責任者との設計検討で採用した読み取り、検索、公開、保存の方針。学科長・企業側の承認や、チーム全体の正式レビューの完了ではない | 「開発責任者との設計検討で採用した方針」 |
| 決定に含めなかった候補 | 以前の採用候補のうち、今回の決定へ上げなかったもの | 「決定に含めなかった候補」 |
| 学科長・企業側への確認事項 | 商品の中身や公開の業務判断。この改訂では確定しない | 「学科長・企業側への確認事項」 |
| 開発チーム内での未決定事項 | 上の決定のあとにも残る実装上の項目 | 「開発チーム内での未決定事項」 |
| 将来の拡張機能 | 今回の店舗・割引の必須項目にしないもの | 「将来の拡張機能」 |
| 今回の技術案 | 実装・採用前の契約と例 | 「書き込みAPIの技術的な採用候補（#42）」 |

## 現行の実装

調査基準は `origin/main` の `d667c18`。旧稿の「Workers と D1 は未実装」は読み取り実装前の記録です。関連 Issue の完了状態とは分けて扱います。

| 範囲 | main で確認した差分 |
| --- | --- |
| #45・#50 | [Workers](../workers/src/readApi/handleReadApi.ts) は下記の公開 GET 5 本をローカル D1 で処理。店舗検索、公開条件、期間判定、ページングを実装済み。該当パスの書き込みは現在 405、`Allow: GET` |
| #63 | [初期 migration](../workers/migrations/0001_initial.sql) に 2 表、検索列、期間順序、外部キーと CASCADE、`idx_discounts_shop_id` がある。外部キーは D1 標準の検証を使用。座標は両方 NULL 可、片方 NULL 不可。実在日の検証は Workers が補う |
| 開発用データ | [ローカル seed](../workers/seeds/development.sql) は店舗 4 件、割引 8 件。空住所、座標未確定、期間外、件名・本文とも NULL の非公開例も含む。migration と分離 |
| #49・#58・Gmail | Workers の書き込み、認証・認可、本番取り込みは未実装。リモート D1 と本番デプロイも未了。[ローカル手順](workers-local.md) の `GET /__health` は店舗・割引 API の外 |

### 店舗の型

現行の店舗型は [frontend/src/types/shop.ts](../frontend/src/types/shop.ts) です。次の 5 項目はすべて必須です。

```typescript
export interface Shop {
  id: string
  name: string
  address: string
  latitude: number
  longitude: number
}
```

| 項目 | 現行の型 | 用途 |
| --- | --- | --- |
| `id` | `string` | 店舗の識別子。モックでは `dev-shop-01` のような文字列 |
| `name` | `string` | 店舗名。検索の対象 |
| `address` | `string` | 住所。検索の対象 |
| `latitude` | `number` | 緯度。地図と座標の有効判定 |
| `longitude` | `number` | 経度。地図と座標の有効判定 |

### 割引の型

[Discount](../frontend/src/types/discount.ts) は `id`・`shopId` が string、`subject`・`content`・`startsAt`・`endsAt` が string または null の必須キーです。以下の商品情報3キーも必須です。`createdAt`・`updatedAt` は任意の string で、[現行の公開 JSON](../workers/src/readApi/publicJson.ts) は店舗・割引とも両項目を返しません。書き込み入力は公開型と別に定義する案です。

### Discount の商品情報（#42・#45・#87）

開発責任者から必要な確認を取得済みとの報告を受け、次の3項目を正式な公開仕様として採用しました。確認者・確認日時の詳細は未提供です。#42 全体の合意を意味しません。

認証不要の GET `/api/v1/discounts` と `/api/v1/shops/{shopId}/discounts` の各 items 要素、GET `/api/v1/discounts/{discountId}` の応答に共通です。商品名は既存の `subject`、販売期間は従来の `startsAt`・`endsAt` を使います。

| 公開キー | D1 discounts | 型 |
| --- | --- | --- |
| regularPrice | regular_price | number または null |
| discountPrice | discount_price | number または null |
| stock | stock | number または null |

通常の Worker は migration 0004 適用済みの D1 を前提とします。既存行で値がなければ3項目とも `null`（不明）です。値がある場合はすべて 0〜9007199254740991 の整数で、割引価格は定価以下です。0 は価格または在庫がゼロという値です。割引率の列は設けません。定価が 0 または不明なら割引率を計算しません。

詳細応答例（架空データ）

```json
{
  "id": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "shopId": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  "subject": "架空パン",
  "regularPrice": 500,
  "discountPrice": 320,
  "stock": 0,
  "content": null,
  "startsAt": "2026-12-30T23:30:00Z",
  "endsAt": "2026-12-31T01:00:05Z"
}
```

フロントは旧 API で省略された新規キーだけを個別に null で補い、数値文字列などの不正値は拒否します。価格単位、小数価格、日またぎ、在庫 0 の表示方針は未決定です。


### モックと取得

[frontend/src/api/mockShops.ts](../frontend/src/api/mockShops.ts) は、広島市内に散らした架空の店舗を 5 件持っています。店名、住所、位置は実在の割引情報ではありません。各要素は上の 5 項目だけです。

[frontend/src/api/mockDiscounts.ts](../frontend/src/api/mockDiscounts.ts) は、架空の割引を持っています。販売終了後の行も残しています。

[frontend/src/api/shops.ts](../frontend/src/api/shops.ts) の `getShops()` の戻り値の型は `Promise<Shop[]>` です。画面は `getShops()` だけを使い、モック配列を直接参照しません。既定はモックで、API へ通信しません。`VITE_DATA_SOURCE=api` のときだけ、Workers の一覧パスへ通信します。通信に失敗してもモックへは戻しません。

前回のこの節は、`getShops()` が API へ通信しないと書いていました。[#81](https://github.com/H-ampk/butterchickenCalai/pull/81) のあと、既定のモックに加えて API モードがあります。この改訂でその記述を、実装に合わせています。

地図画面 [frontend/src/pages/MapPage.tsx](../frontend/src/pages/MapPage.tsx) は、`name`、`address`、`latitude`、`longitude` を表示します。

### 一覧取得

[#81](https://github.com/H-ampk/butterchickenCalai/pull/81) 後の仮パス `/shops` と `/discounts` は置換済みです。[workersApi.ts](../frontend/src/api/workersApi.ts) の `SHOP_LIST_PATH` は `/api/v1/shops`、`DISCOUNT_LIST_PATH` は `/api/v1/discounts` です。一覧はオブジェクトの `items` 配列を読み、配列だけの応答は拒否します。`limit` と `offset` はサーバー既定に任せ、`total` は読みません。

店舗の要素は、`id`、`name`、`address` が文字列であり、`latitude` と `longitude` が有限な数であることを要求します。`createdAt` と `updatedAt` は要求しません。旧 API の商品情報3キーを除き、割引の要素は、`Discount` の必須キーを要求します。`startsAt` と `endsAt` の項目が無い応答を `null` には置き換えません。省略と明示的な `null` を同じに扱うかは、書き込み入力の未決定のままです。

### 検索が参照する項目

[frontend/src/utils/shopSearch.ts](../frontend/src/utils/shopSearch.ts) の参照範囲は次のとおりです。

- `searchShops` は `name` と `address` だけを見ます。比較の前に NFKC 正規化、前後の空白除去、`toLowerCase` を行います。空になった検索語は、検索条件なしとして全件を返します。店舗名または住所のどちらかに部分一致すれば該当です。
- `filterShops` は、検索に加えて `hasCoordinates` を選べます。有効な座標は、有限数であり、緯度が -90 以上 90 以下、経度が -180 以上 180 以下です。境界値は有効です。`NaN` と `Infinity` は無効です。
- 割引の項目は見ていません。

画面の検索はクライアント側です。Workers も店舗一覧の `q` を実装済みです。

### 販売期間の既存判定

[frontend/src/api/discountPeriod.ts](../frontend/src/api/discountPeriod.ts) の `classifyDiscountForNormalList` は、通常一覧へ含めるかを判定します。画面からは呼ばれていません。決定済みとして扱っているのは、開始より前の除外、終了日時を過ぎたあとの除外、開始時刻ちょうどは開始前ではない、という範囲です。次は未決定として、含めも除外もしていません。

- `endsAt` と現在時刻が同時
- `startsAt` が `null`
- タイムゾーンの無い日時、実在しない暦日、解釈できない現在時刻

`endsAt` が `null` で `startsAt` に時刻がある場合は、終了による除外をしません。`startsAt` が `null` の場合は、終了による除外に該当しなければ `undecided` を返します。この関数は、この改訂では変更していません。設計検討との差は「既存の期間判定との差」に書きます。

### 割引の試作

[frontend/src/api/main.py](../frontend/src/api/main.py) は、FastAPI の試作です。割引の配列をプロセスのメモリに持っています。D1 にも PostgreSQL にも接続せず、認証もありません。フロントエンドの `main.tsx` からは呼ばれていません。採用予定の Workers API ではありません。

試作が持つ項目は、数値の `id`、`shop_name`、`content`、`tags`、`latitude`、`longitude` です。`GET /discounts` と `POST /discounts` があります。このパスと項目は、設計検討で採用した読み取りではありません。

### 店舗型を変えるときの影響

この改訂では TypeScript を変えません。実装時に必須項目を増やす、名前を変える、型を変える場合は、少なくとも次を見直します。

- `frontend/src/types/shop.ts`
- `frontend/src/types/discount.ts`
- `frontend/src/api/mockShops.ts`
- `frontend/src/api/mockDiscounts.ts`
- `frontend/src/api/shops.ts`
- `frontend/src/api/discounts.ts`
- `frontend/src/api/workersApi.ts`
- `frontend/src/api/discountPeriod.ts`
- `frontend/src/utils/shopSearch.ts`
- `frontend/src/pages/MapPage.tsx`
- `frontend/scripts/check-shops.ts`
- `frontend/scripts/check-shop-search.ts`
- `frontend/scripts/check-api-source.ts`

レスポンスへ項目を足すだけなら、現行の画面は知っている 5 項目だけを読めます。`getShops()` の戻り値を配列以外にする場合は、この関数の利用者を合わせます。一覧クライアントは、通信の応答では `items` を読み、関数の戻り値では配列に戻しています。

## 既に合意された方針

次は、この設計検討より前に方針として採用しているものです。設計検討の節と、決定に含めなかった候補は、ここに含めません。

- データ交換形式は JSON。通信の方式としては HTTP を使う。公開時の通信は HTTPS。詳細は [architecture.md](architecture.md)
- API 設計には OpenAPI を使う。OpenAPI の定義ファイルは、この改訂ではリポジトリに追加しない。追加する時期は未決定
- 採用した仕様で、TypeScript の型、Cloudflare Workers の API、Cloudflare D1 の列を揃える。FastAPI の試作はその仕様ではない
- 共有する店舗と割引は、Workers の API を経由して D1 に保存する。ブラウザから D1 を直接更新しない。ローカルの Wrangler と `GET /__health` は [workers-local.md](workers-local.md) にある。これは店舗・割引 API ではなく、この文書の決定でもない。ローカルの参照 API は実装済み。リモート D1 と本番デプロイは未了。構成の詳細は [architecture.md](architecture.md)
- D1 は SQLite 系である。PostgreSQL の専用の型や関数は使わない
- 登録、更新、削除の認証と認可は [Issue #58](https://github.com/H-ampk/butterchickenCalai/issues/58) に残す。公開 GET の認証要否は、下の設計検討で採用した
- インデックス、残っているチェック制約、migration ファイルの作成は [Issue #63](https://github.com/H-ampk/butterchickenCalai/issues/63) が行う。[database/README.md](../database/README.md) はこの改訂では変えていない
- `endsAt` が `null` の割引は期限なしとする。販売終了後の割引は通常の一覧から外し、D1 の行は削除しない。比較の実装は [Issue #50](https://github.com/H-ampk/butterchickenCalai/issues/50)
- 店舗を物理削除する場合に限り、その店舗を参照する割引も外部キーの `ON DELETE CASCADE` で削除する。外部キーの検証は #63 の初期 migration の方針に従う。店舗を削除できる人は #58
- 読み取り API の実装 Issue #45 では、登録、更新、削除を作らない
- API を変更するときは、フロントエンド、バックエンド、データベース、全体管理の関係担当者に共有する

文字コードは UTF-8 を、前回草案から引き続き候補に残します。この節には上げていません。

### この文書が定義しないリソース

入出力を書くのは、Shops と Discounts だけです。

| リソース | 扱い |
| --- | --- |
| Shops | 設計検討で読み取りを採用する。現行の `Shop` を公開応答の基本項目にする |
| Discounts | 設計検討で読み取りを採用する。当時の暫定型そのものは合意対象外 |
| Users | 一般利用者のアカウントは定義しない。開発対象外。店舗・割引の登録と更新の主体は #58 |
| Posts | 定義しない。割引と投稿を同じリソースにするかは未決定 |
| Hashtags | 定義しない。12月末の必須にするかは未決定。#63 の表は TS-01 のあと |
| Favorites | サーバー API は定義しない。お気に入り店舗はブラウザ内の IndexedDB に保存する方針 |

お気に入りの保存方針は、ブラウザ内の IndexedDB に店舗 ID などの最小情報を置く、という [architecture.md](architecture.md) の記載です。処理は未実装です。[Issue #19](https://github.com/H-ampk/butterchickenCalai/issues/19) のサーバー側の投稿お気に入りとは未調整です。店舗レビュー、取り置き、予約、お気に入り店舗の新着通知、アプリ内通知の API は、開発対象外であり、将来のリソースとして残しません。

## 開発責任者との設計検討で採用した方針

この節は、開発責任者との設計検討で採用した方針です。学科長・企業側の承認や、チーム全体の正式レビューが完了したという意味ではありません。実装コード、migration、Wrangler の設定は、この改訂では変えていません。

販売終了後も行を残し、通常一覧から外すこと、`endsAt` の `null` を期限なしとすること、店舗の物理削除時の `ON DELETE CASCADE` は、前節の合意済み方針です。この節は、その境界と読み取り時のステータスを採用します。

### 以前の採用候補から変えた点

前回草案は [#77](https://github.com/H-ampk/butterchickenCalai/pull/77) です。直前の採用候補は、読み取り設計時の改訂前の節です。

| 項目 | 直前の採用候補 | この節での扱い |
| --- | --- | --- |
| 読み取りパス | `/api/v1` の 5 本が候補 | 採用する。当時の仮パスは後続実装で置換済み |
| サーバー検索 `q` | 初期実装では持たない | 店舗一覧の初期検索に含める |
| 全ページ取得かサーバー検索か | 未選択 | 店舗名と住所はサーバー側の `q` で絞る |
| `includeEnded` | 初期実装では持たない | 変えない。初期のクエリには含めない |
| ページ | 既定 20、上限 100、`offset` 0、`created_at DESC, id ASC` が候補 | 採用する。ページをまたぐ追加と削除による重複と取りこぼしは、初期実装の保証対象外 |
| `total` | フィルタ後、ページ分割前 | 公開条件と検索条件のあと、ページ分割の前。採用する |
| 読み取りの認証 | 未決定 | 店舗・割引の公開 GET は認証不要 |
| 開始前の詳細 | 200 にするか未決定 | 404 |
| 不正な保存データ | ステータス未決定 | 404。行は削除しない |
| 小数秒 | 成功応答は秒まで。それ以外の桁は未決定 | 保存と成功応答は秒までの `Z`。小数秒付き入力は拒否する |
| `startsAt: null` | 開始制限なし、が候補 | 採用する |
| `endsAt` ちょうど | 販売終了、が候補 | 採用する。一覧から外す。他の公開条件を満たせば詳細は 200 |
| 終了後の詳細 | 公開できるデータなら 200、が候補 | 採用する |
| 公開条件 | 有効な座標の店舗だけ公開。割引本文は必須にしない | 下記の公開条件を採用する。`subject` と `content` は、少なくとも一方が trim 後に空でないことを公開に必要とする |
| 検索列 | 無し | `name_search` と `address_search` を採用する |
| D1 の失敗 | 一時的な到達不能を 503、想定外を 500 | 接続できない一時障害を 503。バインディング不足、SQL の不具合、予期しない例外を 500 |
| migration | ディレクトリが候補。この改訂では作らない | Wrangler migrations を使う。ローカル専用 seed は migration と分ける。ファイルは今回作らない |
| 商品名、価格、在庫、承認列 | 必須列にしない | 商品名は subject。価格・在庫は nullable な公開キー。承認列は追加しない |

### 読み取り API

店舗と割引の公開読み取りは、次の 5 本です。`/api/v1` は版を分ける接頭辞です。`GET /__health` はこの 5 本に含まれません。

| メソッド | パス | 用途 |
| --- | --- | --- |
| GET | `/api/v1/shops` | 店舗一覧。`q` を受け付ける |
| GET | `/api/v1/shops/{shopId}` | 店舗詳細 |
| GET | `/api/v1/discounts` | 割引一覧 |
| GET | `/api/v1/discounts/{discountId}` | 割引詳細 |
| GET | `/api/v1/shops/{shopId}/discounts` | 店舗別割引一覧 |

試作の `GET /discounts` と `POST /discounts` は、この 5 本に含めません。読み取りの設計時には書き込みのパス・成功ステータスを決めず、認証・認可は #58 に残しました。

JSON の項目名は camelCase です。D1 の列名は snake_case です。Workers が公開 JSON と列名を変換します。

一覧の成功応答は次の形です。詳細の成功応答は、リソースそのものです。`shop` や `discount` では包みません。

```json
{
  "items": [],
  "total": 0,
  "limit": 20,
  "offset": 0
}
```

| 規則 | 採用した内容 |
| --- | --- |
| ページング | offset 方式 |
| `limit` の既定値 | 20 |
| `limit` の上限 | 100 |
| `offset` の既定値 | 0 |
| 一覧が 0 件 | HTTP 200。空の `items`。404 にはしない |
| `offset` が該当件数以上 | HTTP 200。空の `items` |
| 詳細の行が無い、または公開対象外 | HTTP 404 `not_found` |
| 並び順 | `created_at DESC, id ASC` |
| `total` | 公開条件と検索条件を適用したあと、ページ分割の前の件数 |
| 応答の `limit` と `offset` | 適用した値を返す |
| 公開 GET の認証 | 不要。対象は上の 5 本 |

並び順が保証するのは、同一のデータ集合を同じ条件で読んだときの順序です。`id ASC` は、`created_at` が同じ行の相対順を決めます。`offset` は、リクエストのたびにその時点の集合を先頭から数えます。次のページまでに行が増えると、既に返した行が再び出ることがあります。行が減ると、まだ返していない行を飛ばすことがあります。この重複と取りこぼしは、初期実装では保証対象外です。カーソル方式とスナップショット方式は使いません。

`limit` が 1 以上 100 以下の整数でない、または `offset` が 0 以上の整数でない場合は、HTTP 400 `invalid_request` です。

`limit` または `offset` が複数ある場合も、HTTP 400 `invalid_request` です。値が同じでも拒否します。最初の値も最後の値も採用しません。重複した値のどちらを採るかが曖昧になるためです。同じ値だけを例外にすると、実装ごとの解釈が分かれます。店舗一覧の `q` の重複指定も HTTP 400 `invalid_request` であり、一覧の `limit` と `offset` も同じ扱いにします。この規則は、今回の開発上の設計検討で採用した方針です。学科長・企業側の承認や、チーム全体の正式レビューの完了ではありません。

エラー応答は次の形に統一します。`message` は利用者が読める文です。内部例外、SQL、接続情報、秘密情報は返しません。

```json
{
  "error": {
    "code": "not_found",
    "message": "対象のリソースが見つかりません。"
  }
}
```

| HTTP | code | 内容 |
| --- | --- | --- |
| 400 | `invalid_request` | 不正なリクエスト |
| 404 | `not_found` | 行が無い、または公開対象外。クライアントは、存在と非公開を応答だけでは区別できない |
| 405 | `method_not_allowed` | 許可されていない HTTP メソッド |
| 500 | `internal_error` | バインディング不足、SQL の不具合、予期しない例外 |
| 503 | `service_unavailable` | DB に接続できない一時障害 |

401 と 403 は、この 5 本の公開 GET では使いません。書き込みで使う条件は #58 です。項目ごとの `details`、`validation_error`、409、422 は、この読み取りには含めません。

店舗一覧の形の例です。`createdAt` と `updatedAt` を公開 JSON に含めるかは、この節では決めていません。例にも入れていません。

`GET /api/v1/shops?q=紙屋町&limit=20&offset=0`

```json
{
  "items": [
    {
      "id": "shop_example_01",
      "name": "架空商店 紙屋町",
      "address": "広島県広島市中区紙屋町1丁目（架空）",
      "latitude": 34.3955,
      "longitude": 132.4553
    }
  ],
  "total": 1,
  "limit": 20,
  "offset": 0
}
```

単体取得の例です。

`GET /api/v1/shops/shop_example_01`

```json
{
  "id": "shop_example_01",
  "name": "架空商店 紙屋町",
  "address": "広島県広島市中区紙屋町1丁目（架空）",
  "latitude": 34.3955,
  "longitude": 132.4553
}
```

### 公開条件

公開対象の絞り込みは、ページングより前に行います。`total` はその件数です。公開対象から外した行は削除しません。

店舗を公開するには、有効な緯度と経度の両方が必要です。有効な座標は、現行の `filterShops` と同じです。有限数であり、緯度が -90 以上 90 以下、経度が -180 以上 180 以下です。境界値は有効です。座標が欠けている、片方だけがある、範囲外、または数として不正な店舗は、一覧にも詳細にも出しません。詳細は HTTP 404 です。

割引を公開するには、次をすべて満たします。

- `subject` と `content` の少なくとも一方が、trim 後に空でない
- 保存されている日時が正当である。正当な形式は「日時」の節の `YYYY-MM-DDTHH:mm:ssZ` であり、暦として存在する
- `startsAt` と `endsAt` の両方が存在するとき、開始が終了より前である
- 紐づく店舗が、上の条件で公開可能である

`subject` と `content` は、この公開条件で使う項目名です。別名にはしません。両方に値があってもよいです。片方だけが空でも、もう一方が trim 後に空でなければ公開条件のこの項は満たします。両方とも空、または空白だけの行は公開しません。これは商品名を必須列にする決定ではありません。

通常の割引一覧と店舗別割引一覧には、上の公開条件を満たし、かつ販売期間中の割引だけを含めます。販売期間は「日時」の節です。

割引詳細は次のとおりです。

| 状態 | 詳細 |
| --- | --- |
| 開始前 | 404 |
| 販売中 | 200 |
| 終了済みで、他の公開条件を満たす | 200 |
| 不正な保存データ | 404 |
| 非公開の店舗に属する | 404 |
| 行が無い | 404 |

開始前は販売期間中ではないため、一覧にも含めません。終了済みも一覧には含めません。終了済みであることを理由に行は消しません。`status` 列は追加しません。

公開できない店舗に対する `GET /api/v1/shops/{shopId}/discounts` は、空の一覧にはしません。店舗詳細と同じく HTTP 404 です。公開できる店舗に販売期間中の割引が無いときは、HTTP 200 と空の `items` です。

承認の要否は、学科長・企業側の確認事項のままです。管理者承認用の列は、今回のスキーマには追加しません。座標と上の割引条件以外の業務上の公開ゲートは、その確認が終わるまで追加しません。

### 検索

初期の店舗検索では、`GET /api/v1/shops` に `q` を含めます。対象は店舗名と住所です。割引一覧の検索クエリにはしません。割引の各 GET に `q` が付いている場合は、未知のクエリパラメータとして HTTP 400 です。

- 比較の前に、NFKC 正規化、trim、小文字化を行う。現行の `normalizeSearchText` と同じ変換です
- 正規化後の店舗名、または正規化後の住所に、正規化後の `q` が部分一致すれば該当とする
- D1 には `name_search` と `address_search` を保存する。公開 JSON には出さない
- 登録と更新では、元の `name`、`address` と、二つの検索列を、同じ DB 操作で保存する
- 正規化関数を変えたときは、検索列をその関数で再構築する
- 絞り込みはページングより前に行う。`total` は、公開条件と `q` を適用したあと、ページ分割の前の件数である

SQLite の `LIKE` では、利用者の `q` に含まれる `%`、`_`、およびエスケープ文字自体をエスケープします。部分一致のための `%` は、エスケープしたあとで前後に付けます。`ESCAPE` 句を付けます。SQL の値はパラメータバインディングで渡し、利用者入力を SQL 文へ連結しません。

`q` の上限は、正規化後 200 文字です。超えた場合は HTTP 400 `invalid_request` です。正規化後に空になる、空白だけの `q` は、検索条件なしとして扱います。`q` の重複、未知のクエリパラメータ、不正な URL エンコードは HTTP 400 `invalid_request` です。一覧の `limit` と `offset` の重複指定も、値が同一でも同じ `invalid_request` です。パーセントエンコードの形式が正しくても、UTF-8 として復号できないクエリは不正な URL エンコードとして同じ `invalid_request` です。

`includeEnded` は初期のクエリに含めません。終了済みを一覧へ戻す指定は、将来の拡張です。割引一覧の `shopId` クエリも使わず、店舗の指定は `GET /api/v1/shops/{shopId}/discounts` で行います。

### 日時

D1 の日時は、UTC の ISO 8601 を `TEXT` で保存します。形式は `YYYY-MM-DDTHH:mm:ssZ` です。成功応答の日時もこの形式です。Unix 秒の `INTEGER` は使いません。小数秒付きの入力は拒否し、HTTP 400 `invalid_request` にします。

年は 4 桁の ASCII 数字です。`0000` から `0099` も、プロレプティック・グレゴリオ暦として存在するなら正当であり、1900 年代へは読み替えません。符号付きの年は正当ではありません。ここでの年は計算上の値であり、歴史上の紀元の解釈は行いません。

保存値がこの形式でない、または暦として存在しない場合は、不正な保存データです。公開対象から外し、詳細は HTTP 404 です。行は削除しません。

| 条件 | 意味 |
| --- | --- |
| `startsAt` と同時刻 | 販売開始。終了より前なら通常一覧に含める |
| `endsAt` と同時刻 | 販売終了。通常一覧から外す。他の公開条件を満たせば詳細は 200 |
| `startsAt: null` | 開始制限なし |
| `endsAt: null` | 終了制限なし。これは既に合意された方針 |
| 両方 `null` | 期間制限なし。他の公開条件を満たせば販売期間中 |
| 両方に値があり、開始が終了以降 | 不正な保存データ。公開しない。詳細は 404。行は削除しない |

比較は UTC で行います。販売期間中とは、適用される境界について `startsAt <= now < endsAt` であることです。`null` の境界は適用しません。

日本標準時は UTC+9 で、夏時間はありません。保存形式にはしません。表示に使うかは、この節では決めていません。

SQLite の `datetime('now')` は `YYYY-MM-DD HH:MM:SS` であり、`T` と `Z` がありません。この形式と、保存している ISO 8601 を混ぜて大小比較しません。

書き込み入力で、オフセット付きの日時を受理して UTC へ正規化するかは未決定です。オフセットの無い日時と、日付だけを書き込みで受けるかも未決定です。保存と成功応答の形式は、上の `Z` で秒までです。

### 既存の期間判定との差

`classifyDiscountForNormalList` は、この改訂では変更していません。設計検討との差は次のとおりです。

| 入力 | 現行の関数 | 設計検討で採用した扱い |
| --- | --- | --- |
| `startsAt` ちょうどで、終了より前 | `include` | 販売開始。一覧に含める。詳細は 200。一致 |
| `startsAt` より前 | `exclude` / `not-started` | 一覧から外す。詳細は 404。一覧の除外は一致し、詳細の 404 は現行関数の範囲外 |
| `endsAt` より後 | `exclude` / `ended` | 一覧から外す。他の公開条件を満たせば詳細は 200。一覧の除外は一致 |
| `endsAt` ちょうど | `undecided` / `ends-at-boundary` | 販売終了。一覧から外す。他の公開条件を満たせば詳細は 200。不一致 |
| `startsAt` が `null` で、終了条件には掛かっていない | `undecided` / `starts-at-null` | 開始制限なし。終了条件だけを見る。両方 `null` なら期間制限なし。不一致 |
| `endsAt` が `null` で、`startsAt` は時刻があり開始済み | 終了では除外しない | 終了制限なし。一致 |
| 形式が不正、または暦として無い日時 | `undecided` / `invalid-datetime` | 公開しない。詳細は 404。行は削除しない |

この関数の `undecided` を、コード上で除外や採用へ置き換える作業は、この文書の改訂には含めません。通常一覧から外す実装の主体は #50 です。#45 は、この節の規則で一覧と詳細を読みます。

### D1 とエラー

テーブルは `shops` と `discounts` の 2 つです。主キーは `TEXT` です。API の `id` と同じ文字列を使います。API に SQLite の `rowid` は出しません。

割引の `shop_id` は `shops.id` を参照する外部キーです。店舗を物理削除するときは `ON DELETE CASCADE` を使います。この連鎖削除は、既に合意された方針です。外部キーの検証は #63 の初期 migration の方針に従います。

日時列は、上の形式の `TEXT` です。終了フラグ列や管理者承認列は追加しません。価格・在庫には 0004 の既存列を使います。

検索列は `shops.name_search` と `shops.address_search` です。

索引の具体化は #63 の担当です。前回草案にあった `discounts(shop_id)`、`discounts(ends_at)`、`discounts(shop_id, ends_at)` は、作成まで決めたものではありません。

migration は Wrangler migrations を使います。ローカル専用の seed は、migration と分けます。この改訂では migration ファイルも seed も作りません。現行の [workers/wrangler.jsonc](../workers/wrangler.jsonc) は変えません。ローカルのバインディング名は `DB` です。これは [workers-local.md](workers-local.md) のローカル設定であり、本番の `database_id` はありません。本番公開はしません。

識別子の生成方法は未決定です。空でない `TEXT` であることは、この節で採用しています。UUID にするかは決めていません。PostgreSQL の UUID 型は使いません。

DB に接続できない一時障害は HTTP 503 `service_unavailable` です。バインディング不足、SQL の不具合、予期しない例外は HTTP 500 `internal_error` です。どちらの本文にも、内部エラーと SQL の詳細は入れません。

### フロントエンドの実装方針

次はフロントエンド側の実装方針です。API の応答契約ではありません。この改訂ではフロントエンドのコードを変えていません。現行の取得口は、上の「現行の実装」のままです。

- API の呼び出しは、同一オリジンの相対パスを使う
- 「もっと見る」で 20 件ずつ追加取得する
- ID で重複を除く
- 通信に失敗したときは、取得済みデータを保持する
- 失敗したページは再試行できる
- 通信失敗時にモックへ自動で戻さない。現行の `getShops()` も、API モードの失敗をモックへ戻していない
- offset 方式による取りこぼしと重複は、初期実装では保証対象外とする

### 責務

Issue 本文は、この改訂では書き換えていません。

| Issue | 範囲 |
| --- | --- |
| #42 | この節の方針を文書に残す。学科長・企業側の未決定事項は確定しない |
| #50 | 終了済みと、この節の期間外を、一覧、検索、地図の通常結果から外す。行は削除しない |
| #45 | この節のパスで一覧と詳細を読む。公開条件と検索はページングより前に適用する。0 件と取得失敗を区別する。登録、更新、削除は作らない |
| #63 | `shops` と `discounts`、TEXT 主キー、外部キー、日時 TEXT、検索列を migration にする。Wrangler migrations を使い、ローカル seed とは分ける。インデックスを具体化する。終了フラグと、お気に入り、レビュー、取り置き、通知のテーブルは追加しない。商品情報の在庫数に取り置きによる増減は含めない。管理者承認の列は、承認方式が未決定のあいだ追加しない |

## 書き込みAPIの技術的な採用候補（#42）

実装範囲は [登録権限と認証方式の比較（#58）](authorization-design.md) で検討中です。管理用 HTTP API を設けない案も含みます。

**未実装・チーム確認前。** 公開 GET は引き続き認証不要。以下は [#58](https://github.com/H-ampk/butterchickenCalai/issues/58) が API を必要と判断した場合の案。ファイル投入のみなら [#49](https://github.com/H-ampk/butterchickenCalai/issues/49) は公開書き込み API を作らない。削除は別途合意した操作だけを有効にする。無認証の仮実装も置かない。

### 操作と権限

各行に共通の入力規則・エラー表と、後述のリソース別規則を適用する。Workers が認証後、操作ごとに権限と対象範囲を確認する。本文の ID だけで所有権を判断しない。

| 操作 | 必要な権限 | 成功時の本文 |
| --- | --- | --- |
| `POST /api/v1/shops` | 店舗新規登録 | 201 店舗 |
| `PATCH /api/v1/shops/{shopId}` | 対象店舗の編集 | 200 店舗 |
| `DELETE /api/v1/shops/{shopId}` | 対象店舗と配下の全割引の削除 | 204 なし |
| `POST /api/v1/discounts` | 指定店舗への割引登録 | 201 割引 |
| `PATCH /api/v1/discounts/{discountId}` | 保存済みの所属店舗での対象割引の編集 | 200 割引 |
| `DELETE /api/v1/discounts/{discountId}` | 同店舗での対象割引の削除 | 204 なし |

#58 が管理者・店舗側の認証方式、操作別の付与先、店舗との紐付け、座標確定者、メール送信者の検証を決める。権限を確認できなければ書かない。一般利用者のログインは設けない。

### 入出力と保存

- クエリなし。POST と PATCH は UTF-8 の `application/json` オブジェクト。許可するキーは下表のみ。重複キー、未知の項目、`id`、`createdAt`、`updatedAt`、検索列などの指定を拒否する。暗黙の型変換はしない。
- PATCH は部分更新。最低 1 項目を指定し、省略値は保持する。既存行に適用した結果全体を検証し、一部だけ保存しない。DELETE は本文なし（`{}` や `null` も不可）。成功時も JSON を返さない。物理削除案では店舗削除は既存の CASCADE、割引削除は対象 1 行のみ。販売終了では削除しない。履歴保持が必要なら #63 で論理削除と GET の除外条件を別途設計する。
- 新規 ID は Workers が UUID v4 を生成。既存 ID と参照用の `shopId` は空白だけでない文字列を完全一致で扱い、UUID に限定しない。パスでは 1 セグメントとしてエンコードする。作成時に `created_at` と `updated_at` を同じ UTC 秒で設定し、更新時は後者だけを現在時刻にする。
- 201 は `Location` に対応する詳細の相対パスを返す。201・200 は保存後の単体オブジェクトを UTF-8 JSON で返す。下の例のキーをすべて含める。公開 GET と同じ項目構成でも、開始前などは公開 GET が 404 になり得る。書き込み応答は `Cache-Control: no-store`。

| 項目 → D1 | POST | PATCH・検証 |
| --- | --- | --- |
| 店舗 `name` → `name` | 必須 | 非 null 文字列、trim 後 1〜100 文字 |
| `address` → `address` | 任意、省略は空文字 | 非 null 文字列、0〜300 文字。空文字で消去 |
| `latitude`、`longitude` → 同名列 | 両方必須 | 変更時は両方指定。有限の数値で緯度 −90〜90、経度 −180〜180、両端含む。片方のみ・null は不可 |
| 割引 `shopId` → `shop_id` | 必須、非 null、店舗の存在を確認 | 指定不可。店舗間の移動を防ぐ |
| `subject`、`content` → 同名列 | 各省略は null、少なくとも一方に本文が必要 | 各 null で消去可。文字列は順に最大 120、2000 文字。結果の一方以上が trim 後に非空 |
| `startsAt`、`endsAt` → `starts_at`、`ends_at` | 各任意、省略は null | 各 null で制限解除。両方あれば UTC で開始 < 終了 |

表示文字列は trim 後の Unicode コードポイント数で測り、trim した値を保存する。上限は画面での可読性と長文入力を考慮した仮値。店舗名・住所と同時に `normalizeSearchText` で `name_search`・`address_search` を再生成する。店舗名の重複は許す。

日時は実在する `YYYY-MM-DDTHH:mm:ssZ` または末尾の Z を `±HH:mm`（最大 ±14:00、分 00〜59）に置き換えた文字列。変換前に暦と時分秒を検証し、変換後も前述の「日時」の UTC 秒形式に収まることを確認する。日付だけ、タイムゾーンなし、小数秒は拒否する。表示は日本標準時（UTC+9）案。入力の補完には使わない。

### 座標と公開の境界

直接入力した確定座標を使う。住所だけの変更で座標を自動変換しない。[#84 の検証](geocoding-workers.md) では Geolonia の本番採用を保留している。候補値を公開用の列に書くと現行 GET に出るため、自動反映しない。未確定ならこの API への登録を保留する。別経路で下書きを保存する案では既存の両方 NULL を使えるが、公開型 Shop には変換できない。住所原文・候補・状態の保存先は #63、変換と確認手順は #84・#58 で決める。

現行 GET に承認判定はない。即公開の可否が決まるまで本番の公開対象に投入しない。承認制なら #90・#63 で承認前データを分離するなど、公開を防ぐ仕組みが先に必要になる。

### 競合と再送

- PATCH・DELETE に強い ETag による `If-Match` を必須とする案。秒単位の更新日時だけでは同秒の更新を見逃す。#63 で版番号を追加し、版一致を条件に更新と版加算、または削除を原子的に行う。店舗の連鎖削除を保護するため配下の変更でも店舗版を進める。201・200 と認可済みの編集用取得でタグを返す。現行の公開 GET では取得できず、初回取得と競合後の再取得経路も別途必要。
- POST にクライアント生成の `Idempotency-Key`（UUID v4）を必須とする案。主体・パス・キーに一意制約を置き、検証・正規化後の入力と成功結果を登録と一体で記録する。再認可後、同一入力なら元の 201 とヘッダー・本文を再送し、異なる入力なら 409。処理中は 409 で再試行を促す。別キーの同一商品判定はしない。記録先・保持期限は #63 と要調整。現行の 2 表では保証できない。

### エラー

[現行形式](../workers/src/readApi/errors.ts) を維持し、本文は `error.code` と固定の `error.message` のみ。内部例外・SQL・認証情報を含めない。失敗時は変更を部分適用しない。

| HTTP | code | 適用条件 |
| --- | --- | --- |
| 400 | `invalid_request` | JSON・キー・型・範囲・期間・クエリ違反、DELETE の本文、POST のキー不足、条件ヘッダーの形式不正 |
| 401 | `unauthorized` | 全操作で認証なし・無効・期限切れ。#58 の方式に対応する WWW-Authenticate を返す |
| 403 | `forbidden` | 認証済みだが操作・対象の権限不足 |
| 404 | `not_found` | 対象または割引登録先が存在しない。削除済みへの再削除も含む |
| 405 | `method_not_allowed` | 未対応メソッド。Allow は有効な操作のみ |
| 409 | `conflict` | POST のキー再利用衝突・処理中 |
| 412 | `precondition_failed` | PATCH・DELETE の版不一致 |
| 415 | `unsupported_media_type` | POST・PATCH の媒体型が非対応 |
| 428 | `precondition_required` | PATCH・DELETE の If-Match なし |
| 500 / 503 | `internal_error` / `service_unavailable` | 全操作で予期しない障害 / 一時的な D1 接続不能 |

### 操作別の例

各例は独立。正常例では認証・認可済みで、POST は新しいキー、PATCH・DELETE は最新のタグを送る。異常例は記載の条件だけを変更する。

#### `POST /api/v1/shops`

リクエスト

```json
{"name":"架空食堂","latitude":35,"longitude":135}
```

201、`Location: /api/v1/shops/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee`

```json
{"id":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","name":"架空食堂","latitude":35,"longitude":135,"address":""}
```

400 になる入力と応答

```json
{"name":"架空食堂","latitude":91,"longitude":135}
```


```json
{"error":{"code":"invalid_request","message":"リクエストの内容が不正です。"}}
```

#### `PATCH /api/v1/shops/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee`

リクエスト

```json
{"address":"架空市北町"}
```

200

```json
{"id":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","name":"架空食堂","latitude":35,"longitude":135,"address":"架空市北町"}
```

400 になる入力と応答

```json
{"longitude":136}
```


```json
{"error":{"code":"invalid_request","message":"リクエストの内容が不正です。"}}
```

#### `DELETE /api/v1/shops/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee`

リクエスト本文なし。成功は 204、本文なし。

連鎖削除権限がない場合は 403。


```json
{"error":{"code":"forbidden","message":"この操作を行う権限がありません。"}}
```

#### `POST /api/v1/discounts`

リクエスト

```json
{"shopId":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","subject":"夕方割引","startsAt":"2026-12-15T17:00:00+09:00"}
```

201、`Location: /api/v1/discounts/dddddddd-dddd-4ddd-8ddd-dddddddddddd`

```json
{"id":"dddddddd-dddd-4ddd-8ddd-dddddddddddd","shopId":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","subject":"夕方割引","startsAt":"2026-12-15T08:00:00Z","content":null,"endsAt":null}
```

400 になる入力と応答

```json
{"shopId":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","subject":"夕方割引","startsAt":"2026-12-15T17:00:00"}
```


```json
{"error":{"code":"invalid_request","message":"リクエストの内容が不正です。"}}
```

#### `PATCH /api/v1/discounts/dddddddd-dddd-4ddd-8ddd-dddddddddddd`

リクエスト

```json
{"startsAt":null}
```

200

```json
{"id":"dddddddd-dddd-4ddd-8ddd-dddddddddddd","shopId":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","subject":"夕方割引","startsAt":null,"content":null,"endsAt":null}
```

400 になる入力と応答

```json
{"subject":null,"content":null}
```


```json
{"error":{"code":"invalid_request","message":"リクエストの内容が不正です。"}}
```

#### `DELETE /api/v1/discounts/dddddddd-dddd-4ddd-8ddd-dddddddddddd`

リクエスト本文なし。成功は 204、本文なし。

古いタグの場合は 412。


```json
{"error":{"code":"precondition_failed","message":"対象の版が一致しません。"}}
```

### Gmail との対応案

件名 `SDGS` の既存構文は「学科長・企業側への確認事項」を参照。#85 が取得、#82 が許可した構文だけを解析する。HTTP とメールはそれぞれ認証・入力変換・再送判定を行い、#49 と #86・#87 から共通の権限判定、項目検証、検索列生成、パラメータをバインドした D1 保存処理を呼ぶ案。メール本文から任意 SQL は実行しない。

| コマンド | 変換先と保留条件 |
| --- | --- |
| 店舗 | 店舗名 → `name`、緯度・経度 → 数値の `latitude`・`longitude`。住所は新規時に空文字、更新時は保持。店舗 ID がないため同名だけで上書きしない |
| 商品 | 店舗ID → `shopId`。商品名 → `subject`。定価・割引価格・在庫数は上記の公開仕様に従う。年月日と開始・終了時間 → `startsAt`・`endsAt`。[ローカル検証](gmail-intake.md) の JST は暫定。本番入力規則は未決定 |

#88 は Gmail メッセージ ID による重複排除と保存結果を一体で管理する。取得済みと登録成功を区別する。別メールの再送は一致キーと更新規則が決まるまで自動更新しない。#90 は保留・承認・却下・再処理の履歴、#89 は架空データで重複・不正公開・既存行の破壊がないことを確認する。

## 決定に含めなかった候補

以下は読み取り設計時の判断履歴です。後続の migration で具体化した事項と今回の書き込み候補は上記を参照してください。

- 書き込みのパス。`PATCH` と `PUT` の選択。割引登録の URL に店舗を含めるか。201、204、`Location`
- 未知の JSON 項目を拒むか、無視するか
- 書き込みで、日時の省略と明示的な `null` を同一視するか。オフセット付き入力を UTC へ正規化するか
- 公開 JSON に `createdAt` と `updatedAt` を含めるか。並びのため、D1 の `created_at` は使う
- 座標の両方 `NULL` を許すこと、片方だけの `NULL` をチェック制約で禁じること。公開時に有効な緯度と経度が必要なことは、上の節で採用済み
- 座標未確定を表す追加列、住所原文、変換状態の列
- 識別子を UUID にするか
- 文字列の最大長。店舗名の一意制約
- migration ディレクトリを `database/migrations/` に固定すること。方式が Wrangler migrations であることは採用済み
- カーソル方式とスナップショット方式
- 終了済みを一覧へ戻す `includeEnded`
- 表示用タイムゾーンを日本標準時に固定すること。保存が UTC であることは採用済み
- 一般利用者のユーザーテーブルと、一般利用者への外部キー。これらは作らない。運営管理者・店舗側の認証主体をどう保存するかは #58 の未決定であり、#63 で先に確定しない

前回草案の書き込みパスの例は、履歴として残します。この決定のエンドポイントには含めません。

| 前回草案の例 | 扱い |
| --- | --- |
| `POST /shops` | 決定に含めない |
| `PATCH /shops/{shopId}` | 決定に含めない。`PUT` との選択は未決定 |
| `DELETE /shops/{shopId}` | 決定に含めない。物理削除時の `ON DELETE CASCADE` は、合意済み方針のまま |
| `GET /shops/{shopId}/discounts` | パスは `/api/v1` 付きで読み取りに採用した |
| `POST /shops/{shopId}/discounts` と、本文に `shopId` を置く `POST /discounts` | どちらも決定に含めない |
| `PATCH /discounts/{discountId}` | 決定に含めない |
| `DELETE /discounts/{discountId}` | 決定に含めない |

## 学科長・企業側への確認事項

次は、この改訂では確定しません。開発責任者との設計検討で採用した読み取り方針とは別です。Gmail の件名 `SDGS` で確認できているコマンドは、学科長側の既存形式の記録です。12月末の必須承認でも、公開 API の項目決定でもありません。

確認できている店舗コマンドは `表追加,店舗,店舗名,緯度,経度` です。確認できている商品コマンドは `表追加,商品,店舗ID,商品名,定価,割引価格,在庫数,年月日,開始時間,終了時間` です。住所形式のコマンド構文は未決定です。決まるまで住所パーサは確定しません。根拠は [#82](https://github.com/H-ampk/butterchickenCalai/issues/82)、[#86](https://github.com/H-ampk/butterchickenCalai/issues/86)、[#87](https://github.com/H-ampk/butterchickenCalai/issues/87)、および #42 のコメントです。

| 確認したいこと | いまの位置づけ | 関連 |
| --- | --- | --- |
| 商品名を公開 API の必須項目にするか | 未決定。コマンドには含まれる。必須列にはしない | #82、#87 |
| 価格単位、小数価格、在庫の単位 | 未決定。現行の保存制約を維持する | #87 |
| 販売開始日時と販売終了日時を、すべての商品に必須にするか | 未決定。値があるときの境界と、`null` の意味は設計検討で採用した。必須にはしない | #42、#50、#87 |
| 商品が常に 1 店舗に属するか | 未決定。読み取りは `shopId` を使う。業務上の関係の確認ではない | #86、#87 |
| 商品と割引を、利用者から見て同一の情報として扱うか | 未決定。#87 は商品コマンドを割引情報として保存する前提。最終判断は未確認 | #87 |
| 外部公開時の承認方式 | 未決定。即公開とも承認制とも書かない。承認用の列は追加しない | #58、#85、#86、#87、[#90](https://github.com/H-ampk/butterchickenCalai/issues/90) |
| 在庫切れの商品を表示するか | 未決定。0 を登録するか拒否するかも #87 の未決定 | #87 |
| 住所入力形式 | 未決定。緯度・経度形式の廃止はしない | #82、#84、#86 |
| 12月末に必須とする機能の範囲 | 未決定。各 Issue の `deadline:candidate` は、学科長の必須承認ではない | #42、#82 以降 |
| 登録可能な送信者。誰が店舗と割引を登録してよいか | 未決定。方式は #58。無許可の送信者を登録しない、は #86 の作業範囲 | #58、#86 |

商品情報の公開は、全商品の値の必須化や管理者承認方式を決定するものではありません。

## 開発チーム内での未決定事項

次は、上の決定のあとにも残っているものです。学科長・企業側の表にある項目は、ここだけで決めません。

### 入出力

上の技術案を採用するか確認します。特に #58 による API と削除の要否、版の取得方法、再送キーの有効期間、表示用の日本標準時、住所省略時の空文字を確認します。

- 書き込みのパス。`PATCH` と `PUT` のどちらを使うか。割引登録の URL に店舗を含めるか
- 登録を 201 にするか。削除を 204 にするか。`Location` を付けるか
- 未知の項目を拒むか、無視するか
- 日時の省略と明示的な `null` を、登録・更新で同一視するか
- オフセット付きの書き込み入力を、UTC の保存形式へ正規化するか
- 公開 JSON に `createdAt` と `updatedAt` を含めるか
- 文字列の最大長。店舗名を一意にするか
- 割引単体の削除を物理削除にするか。論理削除の列は、今回の必須項目にまだ足さない
- 更新の競合を `updatedAt` で検出するか。409 を使うか
- 文字コードを UTF-8 で確定するか

### 保存と関連 Issue

- 識別子の生成方法。主キーが空でない `TEXT` であることは採用済み
- #63 で追加索引、版管理、再送記録の要否を検討する
- 座標の両方 `NULL` を使う保存経路と追加の状態列を持つか。#63 と #84
- ジオコーディングのサービス。Geolonia は #84 の第一候補であり、採用確定ではない
- 商品の再送を追加とみなすか更新とみなすか。一致キー。#88。決定前に更新処理を有効にしない
- 処理済みメッセージ ID の保存先。#63 と #85、#88
- 画像の保存先
- お気に入りの対象を店舗と投稿のどちらに揃えるか。architecture.md と #19 は未調整
- OpenAPI 定義ファイルの置き場所と、追加する時期
- #49 は #58 の判断後に実装範囲を決める。

### Gmail のコマンドとこの文書の関係

コマンドの解析、受信、D1 への登録は、公開の読み取り API とは別の Issue です。

| Issue | この文書との関係 |
| --- | --- |
| [#82](https://github.com/H-ampk/butterchickenCalai/issues/82) | 件名 `SDGS` の店舗コマンドと商品コマンドを解析する。D1 には書かない。住所構文が未決定のコマンドは確定しない。保存する日時の形式は `YYYY-MM-DDTHH:mm:ssZ`。入力タイムゾーンの解釈は未決定 |
| [#85](https://github.com/H-ampk/butterchickenCalai/issues/85) | 新着の取得。解析と登録はしない。即公開か承認制かは未決定 |
| [#84](https://github.com/H-ampk/butterchickenCalai/issues/84) | 住所から座標への変換を調査する。失敗した住所は公開しない、という作業範囲は、有効な座標が無い店舗を公開しない決定と合う。両方 `NULL` は保存可能。変換状態の列は #63 の未決定。この改訂ではジオコーダを採用済みにしない |
| [#86](https://github.com/H-ampk/butterchickenCalai/issues/86) | 店舗コマンドを D1 へ反映する経路。公開の登録 API には吸収しない。無許可の送信者は登録しない。座標が不正な店舗は公開しない |
| [#87](https://github.com/H-ampk/butterchickenCalai/issues/87) | 商品コマンドを割引情報として保存したい、という作業範囲。商品名は subject、価格・在庫は nullable な公開項目。商品コマンドの在庫数は商品情報として維持する。販売終了後の除外は #50。行は削除しない |
| [#88](https://github.com/H-ampk/butterchickenCalai/issues/88) | 二重登録の防止。再送を追加にするか更新にするかは未決定 |
| [#89](https://github.com/H-ampk/butterchickenCalai/issues/89) | 結合確認。未決定の承認制や住所構文を、テストの都合で決定しない |

禁止コマンド（`直接`、`再作成`、`全自動`、その他の SQL 実行）は #82 が拒否する対象です。この文書の API パスにはしません。

## 開発対象外

次の6機能は、2026年12月末のMVPにも、今後の完成版にも含めない。将来の拡張、後回し、実装候補としては扱わない。関連する Issue #9、#10、#28〜#34、#55、#56、#57、#66、#73 は not planned でクローズ済みであり、この文書から実装の依存先にはしない。

- 店舗レビュー・評価
- 商品の取り置き予約
- 取り置きに伴う在庫管理。商品コマンドに含まれる在庫数とは別である
- お気に入り店舗の新着通知。お気に入り店舗の IndexedDB 保存とは別である
- アプリ内通知画面。Gmail からの店舗・商品情報の取得とは別である
- 一般利用者のログイン・アカウント管理。管理者・店舗側の認証とは別である

店舗・割引の登録、更新、削除の認証と認可は [Issue #58](https://github.com/H-ampk/butterchickenCalai/issues/58) に残す。一般利用者のログインは、#58 の実装対象にしない。

## 将来の拡張機能

確認が無い限り、次を店舗と割引の必須項目やエンドポイントに足しません。店舗名と住所の `q` は、将来の拡張ではなく、設計検討で採用した初期検索です。前節の6機能は、この一覧に含めません。

- 投稿、ハッシュタグ、いいね、コメント。店舗レビュー・評価は開発対象外であり、この項目には含めない
- お気に入りのサーバー API。現行の方針はブラウザ内の IndexedDB であり、この API を実装予定にはしない
- カテゴリ、営業時間。画像の表示は開発対象に残す。保存方式と、公開 API の必須項目にするかは未決定
- AI による投稿文章からの割引抽出
- 店舗名と住所以外のサーバー検索、終了済みを一覧へ戻すクエリ

## 接続先

フロントエンドが API の基底 URL を参照する環境変数は `VITE_API_BASE_URL` です。値の例は [frontend/.env.example](../frontend/.env.example) にあります。実際の `.env` は Git の管理対象外です。

例の値は `http://127.0.0.1:8787` です。例のコメントには旧仮パスが残っています。設計検討で採用したフロントエンド方針は、同一オリジンの相対パスです。これは API の応答契約ではありません。この改訂では、環境変数の例もコードも変えていません。
