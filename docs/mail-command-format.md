# SDGS メール本文の解析（#82）

[parseMailCommand(subject, body)](../workers/src/mailCommand/parseMailCommand.ts) はデコード済みの件名とプレーンテキストを受け取る純粋関数。件名は `SDGS` と完全一致させる。次のいずれか1件だけを扱う。

```text
表追加,店舗,店舗名,緯度,経度
表追加,商品,店舗ID,商品名,定価,割引価格,在庫数,年月日,開始時間,終了時間
```

## MailResult の読み方

| kind と型 | 項目と検査 |
| --- | --- |
| shop（ShopCommand、5項目入力） | name は空白だけでない文字列。latitude と longitude は number。緯度は −90〜90、経度は −180〜180（両端を含む）。所在地の確認は別途必要。 |
| product（ProductCommand、10項目入力） | shopId と productName は空白だけでない文字列。ID の先頭ゼロも残す。regularPrice と discountPrice は非負の十進文字列。割引価格は定価以下。stock は非負の安全整数（number）。date、startTime、endTime は下記の文字列。 |
| error | code は下記 MailErrorCode のみ。件名・本文・入力値を返さない。 |

## 暫定規則

- 本文は末尾の LF または CRLF 1個を含め最大4096 UTF-16コード単位。半角カンマで分割し、各項目の前後を trim した後で最大256単位。内部の通常の空白は残す。複数行、署名行、全角カンマ、二重引用符、制御・書式文字、孤立サロゲート、Unicode 行・段落区切りを拒否。署名の推定除去はしない。
- GmailPython の商品例に合わせ、名称・店舗ID・日付・時刻だけ外側の ASCII 単引用符一組を許し、内側の前後空白も除く。引用内のカンマやエスケープは未対応。命令と対象は引用不可。
- 数字は半角。整数部は1桁以上。座標と価格だけ小数点と1桁以上の小数部を許し、座標だけ先頭のマイナスを許す。指数や単位は拒否。価格は小数点を除いた整数が 9007199254740991 以下。比較は BigInt で桁をそろえ、通貨換算や丸めをしない。
- 日付は YYYY-MM-DD（0001〜9999年の実在するグレゴリオ暦日）。時刻は HH:mm または HH:mm:ss（00〜23時、分秒00〜59）。同時刻や終了が早い場合も値を保持する。翌日や UTC に補正しない。

## エラーと例

| code | 判定 |
| --- | --- |
| invalid_subject / empty_body / too_long | 件名不一致、空本文、長さ超過 |
| invalid_syntax | 禁止文字、複数行、名称などの引用不備 |
| unknown_command / unknown_target | 表追加以外（直接・再作成・全自動・更新・削除も禁止）、店舗・商品以外 |
| field_count / missing_field | 項目数不一致、名称・店舗IDの欠落 |
| invalid_coordinates / invalid_price / invalid_stock | 座標、価格、在庫の形式・範囲違反（空欄を含む） |
| discount_exceeds_price | 割引価格が定価超過 |
| invalid_date / invalid_time | 暦日、時刻の不正 |

件名 SDGS での架空例を示す。

| 本文 | 結果 |
| --- | --- |
| 表追加,店舗,架空店,35.25,-140 | shop |
| 表追加,商品,001,架空パン,120,99,2,2024-02-29,10:00,12:00 | product |
| 表追加,店舗,架空店,架空町 | field_count（住所形式は未対応） |
| 表追加,商品,001,架空パン,120,99,2,2025-02-29,10:00,12:00 | invalid_date |
| 直接,架空命令 | unknown_command |

## 後続処理と未決定事項

- #85 は件名を isMailSubject で選別できる。失敗時は固定コードだけを扱い、本文・解析結果・認証情報をログに出さない。成功時も文字列は信頼せず、SQL への連結や HTML としての実行を避ける。
- #86 は shop の座標を未確認として扱う。住所構文の確定と #84 の変換は別作業。
- #87 は product の全項目を引き継ぐ。価格単位・小数の業務上の可否、在庫ゼロの扱い、入力時間帯・日またぎ・期間の前後関係、保存先の合意まで登録を保留する。再送規則は #88 で扱う。
- いずれも解析成功だけで認証・店舗ごとの認可・登録・公開を確定しない。即公開か承認制かも未決定。[API契約](api-contract.md)、[権限設計](authorization-design.md)、[D1設計](database-design.md) を参照。
