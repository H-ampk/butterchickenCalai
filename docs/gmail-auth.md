# 専用受信箱の Gmail 認証（Refs #83）

現在は workers/src/gmail/auth.ts の単体利用と模擬検証まで。公開 GET、定期実行、本文処理、D1 には接続していない。OAuth は受信箱へのアクセスを許すだけで、送信者の本人確認や登録権限を保証しない。[登録権限の設計](authorization-design.md)に従う。

## 接続前の判断

運営側で検証専用受信箱の所有者、Google Cloud プロジェクトと OAuth クライアントの管理者、Cloudflare の対象 Worker の Secrets 管理者を決める。組織アカウントは Workspace 管理者にも API 制限と利用許可を確認する。提出用との分離や本番利用は未決定。

- [Gmail スコープ](https://developers.google.com/workspace/gmail/api/auth/scopes)のうち本文を読める最小限の読み取り専用権限 https://www.googleapis.com/auth/gmail.readonly だけを申請する。metadata では本文を読めない。送信・削除・既読化・ラベル変更は認めない。受信箱全体を読めるため私用と共用しない。
- 制限付きスコープ。管理者は[許可される用途とデータ利用制限](https://developers.google.com/workspace/gmail/api/policy)に照らし、店舗情報の取り込みや公開が許されるか確認する。適合が確認できるまで実データを扱わない。外部公開時は例外の適用、OAuth 審査、プライバシーポリシー、サーバーで制限対象データを保存・転送する場合のセキュリティ評価の要否と費用を確認する。
- [Gmail API の割当](https://developers.google.com/workspace/gmail/api/reference/quota)は標準枠が無償。上位枠の課金条件、利用量と [Workers 料金](https://developers.cloudflare.com/workers/platform/pricing/)の無料枠・有料契約を開始前に確認する。無料運用は未保証。

## 管理者による初回認可（未実施）

1. 検証用 Google Cloud プロジェクトを選択し、API とサービスのライブラリで Gmail API を有効化する。[Google の設定例](https://developers.google.com/workspace/gmail/api/quickstart/python)を参照。
2. [Google Auth Platform](https://developers.google.com/workspace/guides/configure-oauth-consent) で Branding にアプリ名、サポート先、連絡先を登録。Audience は対象組織内なら Internal、外部検証なら External の Testing にして Test users に検証用所有者を追加する。Data Access に上記一つだけを登録する。
3. Clients で初回認可用の [Desktop app](https://developers.google.com/identity/protocols/oauth2/native-app) を新規作成。設定 JSON は管理端末のリポジトリ外で所有者だけが読めるよう保管する。デスクトップクライアントは公開クライアントなので client secret 単独に依存しない。
4. 管理端末で Google の OAuth ライブラリ（Python の InstalledAppFlow 等）を使い、上記 scope、PKCE S256、state、access_type=offline、prompt=consent を指定。システムブラウザーで検証用所有者が同意し、127.0.0.1 の一時ポートでコードを受ける。state を検証し、同じ redirect URI と code verifier でライブラリにコードを交換させる。認可 URL・コールバック・HTTP のログを無効にし、取得した credentials.refresh_token は安全な秘密管理先へ直接移す。サンプルの token.json 保存やメール一覧表示は行わない。
5. 付与権限が指定の一つだけか確認する。[オフラインアクセス](https://developers.google.com/identity/protocols/oauth2/web-server)では再認可で refresh token が返らない場合がある。既存の許可を確認し、必要なら専用プロジェクトの許可を取り消して同意し直す。

## Secret の受け渡し

ローカルだけで使う場合は workers/.dev.vars に次の形式で設定する。値はすべて架空。Git 除外を git check-ignore workers/.dev.vars で確認し、アクセス権を限定する。模擬テストには不要。

```dotenv
GMAIL_CLIENT_ID="example-client-id"
GMAIL_CLIENT_SECRET="example-client-secret"
GMAIL_REFRESH_TOKEN="example-refresh-token"
```

[Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) は対象環境の作成・変更が別途許可された後に設定する。現在の Wrangler 設定はローカル専用。管理者が対象アカウントと環境を確認し、workers で次の各プロンプトに対応する値を入力する。通常の secret put は即時デプロイを伴う。下記はバージョン作成のみで、反映には全項目が揃った版の別途承認・デプロイが必要。

```sh
npx wrangler versions secret put GMAIL_CLIENT_ID
npx wrangler versions secret put GMAIL_CLIENT_SECRET
npx wrangler versions secret put GMAIL_REFRESH_TOKEN
```

値を引数、GitHub、D1、Wrangler vars、VITE_、ブラウザーのアプリ、ログや例外に残さない。過去の GmailPython の認証ファイルを流用しない。

## 更新と接続確認

- イベント内で createGmailAuth(env) を一度作成し getAccessToken() を共有する。固定の Google token URL にフォームを POST し転送を拒否。応答本文を含め10秒で中断。開始時刻から expires_in 秒の満了より60秒前（短命なら寿命の半分）に利用を止め、次の呼び出しで更新する。成功のみメモリで保持し、イベント間・isolate 間では共有しない。
- 自動再試行は0回。timeout、network_error、rate_limited、google_unavailable は時間を置いて再実行する。missing_config、invalid_credentials、forbidden は設定と管理ポリシーを確認。redirect、invalid_response は通信先と形式を調査。invalid_grant は処理を止めて再認可を確認する。記録する場合は固定コードだけに限る。
- 後日、許可された検証用受信箱に架空メールを用意する。非公開の一時的なローカル Worker で上記アクセストークンを Authorization の Bearer として [users.messages.list](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list) に渡す。GET https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&fields=messages(id) に redirect: manual で要求し、200 と messages[0].id の非空だけをメモリで判定する。空なら対象を再確認。結果は成否だけを残し、一時コードと不要な秘密を撤去する。実接続、実 ID 取得、Secret 反映、審査は未検証。

## 失効・漏えい

[Google の失効条件](https://developers.google.com/identity/protocols/oauth2)では External の Testing でこの権限を使うと原則7日で失効する。6か月未使用、利用者の取り消し、Gmail を含む許可でのパスワード変更、発行数上限、期限付き許可や組織制限にも注意する。

漏えい時は処理を停止し所有者と管理者に連絡する。Google アカウントの接続管理からアプリの許可を直ちに取り消す。必要に応じてクライアントを再作成し旧クライアントを無効化する。ログ・履歴・共有先の露出範囲を調査し、閲覧制限と削除、必要な通知を行う。通常の交換時も再認可後に対応する Secret 一式を更新し、旧版への切り戻しを避ける。検証をやり直してから再開する。
