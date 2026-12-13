# 地域割引SNSアプリ

近くのお得を、SNS感覚で見つけられるWebアプリケーションです。

地域の店舗が割引情報を投稿し、一般ユーザーが投稿、検索、地図を通じて割引情報を発見できます。チーム開発を始めるための初期構成です。ホームと地図の画面枠、開発用のモック店舗一覧は入っています。割引投稿などの機能と、地図ライブラリの導入はこれからです。割引情報をメモリ上で扱う FastAPI の試作が [frontend/src/api/main.py](frontend/src/api/main.py) にあります。データベースへの保存は未実装です。

想定する利用者は、割引情報を探す一般ユーザーと、割引情報を発信する地域の店舗です。将来の一般公開を見据え、ホスティング、API、共有データのデータベースは Cloudflare を採用する方針です。Cloudflare の環境構築、デプロイ、大学側の利用許可は終わっていません。

## 主要機能

店舗一覧、店舗検索、地図上の店舗表示、店舗詳細、割引情報の一覧と詳細を中心にしたアプリです。

### 開発する機能

- 店舗一覧と店舗詳細
- 割引情報の一覧と詳細
- 店舗検索
- 地図表示と店舗ピン
- 店舗・割引情報の登録と更新
- Gmail からの店舗・商品情報の取得・登録と、コマンドの解析
- 住所から緯度・経度への変換。変換方式の最終採用は未決定
- 販売終了後の割引の非表示
- お気に入り店舗の IndexedDB への保存。方針は [IndexedDB のお気に入り](#indexeddb-のお気に入り)
- 店舗・商品画像の表示。保存方式は未決定
- 管理者・店舗側の認証と権限管理。方式は [Issue #58](https://github.com/H-ampk/butterchickenCalai/issues/58) で決める。この README では確定しない
- Cloudflare Workers、Cloudflare D1、セキュリティ対策、CI、結合テスト、テスト環境と本番環境の整備

商品情報としての在庫数は、取り置きのための在庫管理とは別に維持します。在庫数を公開 API の必須項目にするかは未決定です。

### 開発対象外

次の6機能は、2026年12月末のMVPにも、今後の完成版にも含めません。将来の実装予定、後回し、拡張候補にはしません。

1. 店舗レビュー・評価
2. 商品の取り置き予約
3. 取り置きに伴う在庫管理
4. お気に入り店舗の新着通知
5. アプリ内通知画面
6. 一般利用者のログイン・アカウント管理

いいね、コメント、AI による割引情報の抽出、割引率やカテゴリや期限での検索、おすすめ表示は、上の6機能とは別です。実装方式は未決定です。ハッシュタグ検索を12月末の必須にするかも未決定です。通知、一般利用者ログイン、レビュー、取り置きは、これらの候補に含めません。

## 使用技術

フロントエンドの現行構成は Vite、React、TypeScript です。画面の切り替えは React の state で行い、React Router は入れていません。Vue と Next.js は採用していません。

次の表は、採用予定と、リポジトリ上の状態を分けたものです。Cloudflare の行は方針であり、アカウント、Workers、D1 は作成していません。

| 分野 | 技術 | 状態 |
| --- | --- | --- |
| フロントエンド | HTML / CSS / TypeScript / React | 現行。Vite と React。画面遷移に React Router は未使用 |
| ビルド | Vite | 現行。`frontend/package.json` の `build` は `tsc` と `vite build` |
| ホスティング | Cloudflare Workers（Static Assets） | ローカルの配信手順あり。本番は未公開 |
| API | Cloudflare Workers | ローカルのヘルスチェックのみ。店舗・割引 API は未実装 |
| データベース | Cloudflare D1 | ローカル接続の確認のみ。リモートのデータベースは未作成 |
| ブラウザ内保存 | IndexedDB | 採用予定。お気に入りの最小情報のみ。未実装 |
| 地図 | Leaflet / OpenStreetMap | 採用予定。`frontend/package.json` に地図ライブラリは無い |
| バージョン管理 | Git / GitHub | 現行 |
| CI | GitHub Actions | 現行は Frontend CI のみ。Cloudflare への自動デプロイは未実装 |
| AI | AI API | 将来実装 |

### 旧設計

これまで文書と Issue が前提にしていた構成は、次のとおりです。`main` にある FastAPI は [frontend/src/api/main.py](frontend/src/api/main.py) の試作です。割引データはプロセスのメモリ上にあり、PostgreSQL には接続しません。Python の依存関係を定義するファイルは無く、[backend/README.md](backend/README.md) が示す `backend/` の基本環境は未実装です。

| 分野 | 技術 | 状態 |
| --- | --- | --- |
| バックエンド | Python / FastAPI | 旧設計。`frontend/src/api/main.py` にメモリ上の試作がある。`backend/` の基本環境は未実装。Workers への置き換えは未実施 |
| データベース | PostgreSQL | 旧設計。未実装。置き場は [database/README.md](database/README.md) |

採用予定の API は Cloudflare Workers、共有データのデータベースは Cloudflare D1 です。D1 は SQLite 系です。PostgreSQL 向けの設計や migration を、そのまま D1 で使えるとは限りません。

[Issue #4](https://github.com/H-ampk/butterchickenCalai/issues/4)、[Issue #5](https://github.com/H-ampk/butterchickenCalai/issues/5)、[Issue #6](https://github.com/H-ampk/butterchickenCalai/issues/6) は FastAPI と PostgreSQL を前提にしています。この文書の更新では、Issue の本文、状態、担当者は変更していません。担当範囲の調整が必要です。

## インフラとデプロイの方針

将来の一般公開を想定します。初期の運用は、Cloudflare の無料枠の範囲に収めることを目標にします。大学サーバーのポート開放には依存しません。

採用予定の配信とデータの置き場所は次のとおりです。

- 静的ファイルと API は、Cloudflare Workers で配信する
- 店舗や割引情報などの共有データは、Cloudflare D1 で管理する
- お気に入りは共有データに含めず、利用者のブラウザ内に置く。詳細は [IndexedDB のお気に入り](#indexeddb-のお気に入り)

GitHub Actions による Cloudflare への自動デプロイは、今後整備します。現在のワークフローにデプロイジョブはありません。詳細は [継続的インテグレーション](#継続的インテグレーション) を参照してください。

正式公開の前に、無料枠の制限、Cloudflare の利用規約、運用責任、大学側の利用許可を確認します。利用許可は未了です。

## IndexedDB のお気に入り

お気に入りは、利用者のブラウザ内に保存する方針です。保存には IndexedDB を使います。この保存処理は未実装です。

- 保存対象は、店舗 ID と登録日時など、最小限の情報とする
- 一般利用者のログインは開発対象外であり、お気に入りにもアカウントを要しない
- デバイス間の同期は、初期実装の対象外とする
- ブラウザのデータを削除すると、お気に入りは消える
- IndexedDB には、認証情報や秘密情報を保存しない

[Issue #19](https://github.com/H-ampk/butterchickenCalai/issues/19) の本文は、ログインした利用者の投稿お気に入りを API で保存する内容です。コメントでは、店舗お気に入りをサーバー側に置く案が挙がっていますが、未採用です。店舗 ID を IndexedDB に保存するこの方針とは揃っていません。Issue は変更していません。一般利用者のログインは開発対象外であり、この未調整を、ログイン機能を実装する理由にはしません。

## ディレクトリ構成

```text
.
├── README.md
├── .gitignore
├── .editorconfig
├── workers/                  ローカルの Workers と D1 接続確認
│   ├── package.json
│   ├── wrangler.jsonc
│   └── src/
├── frontend/                 フロントエンド（TypeScript / Vite）
│   ├── package.json
│   ├── package-lock.json
│   ├── tsconfig.json
│   ├── index.html
│   ├── .env.example
│   ├── .gitignore
│   ├── public/
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── style.css
│       ├── components/       再利用するUI部品
│       ├── pages/            HomePage.tsx と MapPage.tsx。検索などの画面は未実装
│       ├── api/              クライアント通信用の予定だった置き場。main.py は FastAPI の試作
│       ├── types/            TypeScriptの型定義
│       ├── utils/            共通関数
│       └── assets/           画像などの静的リソース
├── backend/                  旧設計の FastAPI 用ディレクトリ（未実装）
│   └── README.md
├── database/                 旧設計の PostgreSQL 用ディレクトリ（未実装）
│   └── README.md
└── docs/                     設計と共同開発の文書
    ├── architecture.md
    ├── api-contract.md
    └── development-guide.md
```

中身のないディレクトリには、Gitで追跡するための `.gitkeep` があります。`backend/` と `database/` の名前は旧設計のままです。ローカルの Workers は `workers/` にあります。手順は [Workers とローカル D1](docs/workers-local.md) です。

## 開発環境のセットアップ

フロントエンドだけを起動するために必要な環境:

- Git
- Node.js 20.19.0 以上、または 22.12.0 以上（Vite 8 の要件）
- npm

ローカルの Workers と D1 には、Node.js 22.18.0 以上が必要です。23 系を使う場合は 23.6.0 以上です。この範囲は `workers/package.json` の `engines`（`>=22.18.0 <23 || >=23.6.0`）と同じです。フロントエンド単体の要件は、この条件へ置き換えません。フロントエンドと Workers の両方を動かすときは、両方を満たすバージョンを使います。22 系なら 22.18.0 以上、23 系なら 23.6.0 以上です。

フロントエンドの起動:

```bash
cd frontend
npm install
npm run dev
```

開発サーバーは `http://localhost:5173` で開きます。本番向けの確認は次のコマンドです。

```bash
npm run build
npm run preview
```

APIの基底URLは `frontend/.env.example` の `VITE_API_BASE_URL` を参照します。ローカルで使う場合は、このファイルを `frontend/.env` にコピーしてください。`.env` は Git に含めません。例の値は `http://localhost:8000` であり、旧設計のローカル待受を想定したままです。Workers の URL へは変更していません。

Vite のビルド結果をローカルの Workers から開く手順、ローカル D1 の接続確認、ヘルスチェックは [Workers とローカル D1](docs/workers-local.md) にあります。Cloudflare へのログインとデプロイは不要です。本番のアカウント、リモート D1、大学の利用許可は未了です。

旧設計の Python / FastAPI と PostgreSQL は、バックエンド担当とデータベース担当の作業範囲として [backend/README.md](backend/README.md) と [database/README.md](database/README.md) に残っています。[frontend/src/api/main.py](frontend/src/api/main.py) は FastAPI の試作ですが、依存パッケージの定義と PostgreSQL 接続は無く、[Issue #6](https://github.com/H-ampk/butterchickenCalai/issues/6) の完了条件は満たしていません。この試作は Workers の公開 API にしていません。

## チーム開発

担当者名は未確定です。担当領域は次のとおりです。バックエンドとデータベースの行は、旧設計の担当内容と、採用予定の担当内容を併記しています。Issue と担当範囲の書き換えは、別途調整します。

| 担当領域 | 内容 |
| --- | --- |
| 全体管理・GitHub管理・統合 | リポジトリ運用、Issue と Pull Request の進行、各担当の統合 |
| フロントエンド・UI | 画面、スタイル、利用者の操作。TypeScript担当がフロントエンドの TypeScript 開発を担当する |
| バックエンド・API | 旧設計は FastAPI による API と認証。採用予定は Cloudflare Workers の API。調整が必要 |
| データベース | 旧設計は PostgreSQL のテーブル設計と migration。採用予定は Cloudflare D1。調整が必要 |
| 地図・AI | Leaflet による地図表示と、将来の AI 連携。地図ライブラリは未導入 |

## Git運用

1. `main` は動作確認済みのコードを保持する。
2. `main` への直接 push は禁止する。
3. 作業は Issue 単位で管理する。
4. すべての変更は作業ブランチで行い、Issue ごとに作業ブランチを作る。
5. 変更後に必要なテストを実行し、Pull Request を作成する。
6. レビュー依頼とレビュー承認は不要とする。
7. 必須 CI が成功し、[共同開発ガイド](docs/development-guide.md) の確認を終えたらマージできる。AI エージェントがマージするには、人間による対象 PR の明示的な指示が必要となる。本番デプロイには対象と操作を明示した許可が必要となる。
8. Issue は [機能追加・改善](.github/ISSUE_TEMPLATE/feature_request.md) または [バグ報告](.github/ISSUE_TEMPLATE/bug_report.md) のテンプレートを使う。当てはまらない作業は空白の Issue で作成する。
9. Pull Request は [テンプレート](.github/pull_request_template.md) に沿って書く。

ブランチ名の例:

```text
feat/home-page
feat/shop-registration
feat/post-api
feat/map-view
fix/login-error
docs/update-readme
```

手順の詳細は [docs/development-guide.md](docs/development-guide.md) を参照してください。

## 継続的インテグレーション

実装済みのワークフローは [Frontend CI](.github/workflows/frontend-ci.yml) です。動作は次のとおりです。

- `main` 向けの Pull Request、`main` への push、GitHub Actions 画面からの手動実行で起動する
- ジョブは `Frontend Build & Typecheck` の 1 つである
- `frontend` ディレクトリで、`frontend/package-lock.json` を使った `npm ci` のあと、`npm run build` を実行する
- `npm run build` は TypeScript の型チェック（`tsc`）と Vite の本番ビルドである
- Node.js のバージョンは 22 である。対象は `frontend` の型チェックとビルドだけで、Workers は実行しない

CI の成功は、型チェックとビルドが通ったことだけを示します。アプリの全機能が動作することの保証ではありません。バックエンド、データベース、自動テスト、デプロイはこのワークフローの対象外です。

Cloudflare への自動デプロイは未実装です。Frontend CI にデプロイ権限は追加していません。

## セキュリティ方針

次は設計方針です。対策の実装はまだありません。

- APIキーや秘密情報をフロントエンドに埋め込まない
- 機密情報は Cloudflare の Secrets などで管理する
- D1 への更新処理では、サーバー側で認証と認可を行う
- 店舗情報の不正な登録、編集、削除を防ぐ
- 入力値の検証と XSS 対策を行う
- 取り置き予約と、取り置きに伴う在庫の増減は開発対象外である。商品情報としての在庫数は残す
- 通信は HTTPS を前提とする

詳細は [docs/architecture.md](docs/architecture.md) を参照してください。

## 開発状況

`main` にあるのは、Vite と React のフロントエンド、ホームと地図の画面枠、開発用のモック店舗一覧、メモリ上の割引データを返す FastAPI の試作（[frontend/src/api/main.py](frontend/src/api/main.py)）、Frontend CI、共同開発用の文書です。地図ライブラリは未導入です。店舗一覧は API へ通信せず、モックデータを返します。この試作 API は Cloudflare Workers でも Cloudflare D1 でもありません。PostgreSQL、IndexedDB、Cloudflare へのデプロイは未実装です。

Cloudflare は採用方針です。ローカルの Workers 配信とローカル D1 の接続確認は [Workers とローカル D1](docs/workers-local.md) にあります。リモート D1、デプロイ、大学側の利用許可は未了です。

## ドキュメント

- [Workers とローカル D1](docs/workers-local.md)
- [システム構成](docs/architecture.md)
- [API連携方針](docs/api-contract.md)
- [共同開発ガイド](docs/development-guide.md)
