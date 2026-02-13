# promptgen

画像をAIで解析し、画像生成用のプロンプトを自動作成するバックエンドAPI。Cloudflare Workers上で動作します。

## 技術スタック

- **ランタイム**: Cloudflare Workers
- **言語**: TypeScript
- **AI**: Google Gemini API（Vision）
- **データベース**: Cloudflare D1（SQLite）
- **ストレージ**: Cloudflare R2（画像保存）
- **認証**: Cloudflare Access（JWT検証 + Service Token対応）
- **地域制限対策**: Durable Objects（`locationHint: "wnam"` で米国リージョンからGemini APIを呼び出し）
- **依存ライブラリ**: [jose](https://github.com/panva/jose)（JWT検証）

## 機能

### API エンドポイント

#### `POST /api/analyze`

画像を解析してプロンプトを生成します。

- **Content-Type**: `multipart/form-data`
- **フィールド**:
  - `file` — 画像ファイル（PNG / JPEG / WebP、最大6MB）
  - `hint` — ユーザーからの補足ヒント（任意）
- **レスポンス**:
  ```json
  {
    "id": "uuid",
    "prompt_en": "生成されたプロンプト（英語）",
    "extracted": {
      "subject": "被写体の説明",
      "clothing": ["衣装の詳細"],
      "background": "背景",
      "lighting": "照明",
      "camera": "カメラアングル",
      "style": ["スタイル"],
      "mood": ["雰囲気"],
      "text_elements": ["画像内テキスト"]
    },
    "image_r2_key": "R2上の画像パス",
    "created_at": "ISO8601タイムスタンプ",
    "cache": false
  }
  ```

#### `GET /api/history?limit=20`

ユーザーの生成履歴を取得します（最大50件）。

- **レスポンス**:
  ```json
  {
    "items": [
      {
        "id": "uuid",
        "prompt_en": "プロンプト",
        "image_r2_key": "R2上の画像パス",
        "created_at": "ISO8601タイムスタンプ"
      }
    ]
  }
  ```

## アーキテクチャ

```
クライアント（promptgen-ui）
  ↓ Service Token + ユーザーメール
Cloudflare Access（JWT検証）
  ↓
Cloudflare Worker（promptgen）
  ├── 認証: Access JWT検証 or Service Token認証
  ├── 画像バリデーション（形式・サイズ）
  ├── キャッシュ確認（同一ユーザー + 同一画像 + 同一ヒント → D1照会）
  ├── R2に画像保存
  ├── Durable Object (GeminiProxy, locationHint: wnam)
  │     └── Gemini API呼び出し（Vision → 構造化JSON抽出）
  ├── プロンプト組み立て
  └── D1に結果保存
```

### 地域制限対策

Gemini API は一部のCloudflareエッジロケーション（アジアなど）からのアクセスを制限しています。この問題を回避するため、Gemini APIの呼び出しを **Durable Object（GeminiProxy）** 経由で行い、`locationHint: "wnam"`（米国西部）を指定しています。加えて、Worker全体に **Smart Placement** を有効化しています。

### キャッシュ戦略

同一ユーザーが同一画像・同一ヒントで解析を再実行した場合、D1のキャッシュインデックス（`user_key + image_sha256 + hint_sha256`）にヒットすると、Gemini APIを呼ばずにキャッシュ結果を返します。

## プロジェクト構成

```
promptgen/
├── src/
│   ├── index.ts           # メインWorker（ルーティング・ビジネスロジック）
│   ├── access.ts          # Cloudflare Access JWT検証・認証
│   ├── gemini.ts          # Gemini API呼び出し（画像解析）
│   ├── gemini-do.ts       # Durable Object（Gemini APIプロキシ、地域制限回避）
│   ├── prompts.ts         # プロンプトテンプレート組み立て
│   ├── image.ts           # 画像バリデーション・SHA256ハッシュ
│   └── db.ts              # D1データベース操作（キャッシュ・保存）
├── migrations/
│   ├── 0001_create_comments_table.sql   # 初期テーブル（テンプレート由来）
│   └── 0002_create_generations_table.sql # generations テーブル
├── wrangler.json          # Cloudflare Workers設定
├── tsconfig.json
└── package.json
```

## データベーススキーマ

### generations テーブル

| カラム | 型 | 説明 |
|--------|------|------|
| `id` | TEXT (PK) | UUID |
| `user_email` | TEXT | ユーザーメールアドレス |
| `user_key` | TEXT | メールのSHA256ハッシュ（先頭16文字） |
| `image_r2_key` | TEXT | R2上の画像パス |
| `image_sha256` | TEXT | 画像のSHA256ハッシュ |
| `hint_sha256` | TEXT | ヒントのSHA256ハッシュ |
| `hint_text` | TEXT | ユーザーが入力したヒント |
| `extracted_json` | TEXT | Gemini APIの解析結果（JSON） |
| `prompt_en` | TEXT | 生成されたプロンプト |
| `created_at` | TEXT | 作成日時（ISO8601） |

**インデックス**:
- `idx_cache` — `(user_key, image_sha256, hint_sha256)` UNIQUE（キャッシュ用）
- `idx_user_time` — `(user_key, created_at)`（履歴クエリ用）

## セットアップ

### 必要なもの

- Node.js 20+
- Cloudflare アカウント
- Google AI Studio の API キー
- Cloudflare Access の設定

### インストール

```bash
npm install
```

### Cloudflare リソースの作成

```bash
# D1 データベース作成
npx wrangler d1 create promptgen-db

# R2 バケット作成
npx wrangler r2 bucket create promptgen-images
```

`wrangler.json` の `database_id` を更新してください。

### 環境変数・シークレット

| 変数名 | 設定方法 | 説明 |
|--------|----------|------|
| `CF_ACCESS_TEAM_DOMAIN` | wrangler.json vars | Cloudflare Access のチームドメイン |
| `CF_ACCESS_AUD` | wrangler.json vars | Access Application の Audience Tag |
| `GEMINI_MODEL` | wrangler.json vars | Gemini モデル名（例: `gemini-3-flash-preview`） |
| `MAX_IMAGE_BYTES` | wrangler.json vars | 画像の最大サイズ（デフォルト: 6291456 = 6MB） |
| `GEMINI_API_KEY` | `wrangler secret put` | Google AI Studio の API キー |

```bash
# シークレットの設定
npx wrangler secret put GEMINI_API_KEY
```

### D1 マイグレーション

```bash
# ローカル
npx wrangler d1 migrations apply DB --local

# リモート（本番）
npx wrangler d1 migrations apply DB --remote
```

### ローカル開発

```bash
npm run dev
```

### デプロイ

```bash
npm run deploy
```

`predeploy` スクリプトにより、デプロイ前に自動でD1マイグレーションが実行されます。

## フロントエンド

このバックエンドAPIに対応するフロントエンドUIは [promptgen-ui](https://github.com/koura718/promptgen-ui) です。

## ライセンス

MIT
