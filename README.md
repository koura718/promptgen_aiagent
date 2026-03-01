# promptgen_aiagent

画像をAIで解析し、画像生成用のプロンプトを自動作成するバックエンドAPI。Cloudflare Workers上で動作します。

## 技術スタック

- **ランタイム**: Cloudflare Workers（`compatibility_date: 2026-02-09`）
- **言語**: TypeScript 5.9
- **AI**: OpenRouter API（Vision対応モデル） — デフォルト: `openai/gpt-4.1-mini`、フォールバック: `mistral/mistral-small`
- **データベース**: Cloudflare D1（SQLite）
- **ストレージ**: Cloudflare R2（画像保存）
- **認証**: Cloudflare Access（JWT検証 + Service Token対応）
- **最適化**: Smart Placement（バックエンドサービスに近いロケーションでWorkerを実行）
- **可観測性**: Cloudflare Observability（有効）、ソースマップアップロード（`upload_source_maps: true`）
- **依存ライブラリ**: [jose](https://github.com/panva/jose)（JWT検証）
- **パッケージマネージャ**: pnpm 10+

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
- **エラー**:
  - `400` — `multipart/form-data` でない、または `file` フィールドがない
  - `413` — 画像サイズが `MAX_IMAGE_BYTES` を超過
  - `415` — サポートされていない画像形式（PNG / JPEG / WebP 以外）
  - `401` — 認証失敗（`BYPASS_ACCESS` が `"true"` でない場合）
  - `500` — OpenRouter API エラー等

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

### 認証

- **Cloudflare Access JWT** — `Cf-Access-Jwt-Assertion` ヘッダーまたは `CF_Authorization` Cookie からトークンを取得し、リモートJWKSで検証
- **Service Token 対応** — `common_name` あり・`email` なしの場合、`Cf-Access-Authenticated-User-Email` ヘッダーからメールを取得
- **ローカル開発用バイパス** — `BYPASS_ACCESS=true` 設定時、認証をスキップし `local@example.com` として動作

## アーキテクチャ

```
クライアント（promptgen-ui）
  ↓ Service Token + ユーザーメール
Cloudflare Access（JWT検証）
  ↓
Cloudflare Worker（promptgen_aiagent）  ← Smart Placement 有効
  ├── 認証: Access JWT検証 or Service Token認証（BYPASS_ACCESS で省略可）
  ├── 画像バリデーション（形式: PNG/JPEG/WebP、サイズ: ≤6MB）
  ├── キャッシュ確認（同一ユーザー + 同一画像 + 同一ヒント → D1照会）
  ├── R2に画像保存（images/{userKey}/{yyyy}/{mm}/{sha256}.{ext}）
  ├── OpenRouter API呼び出し（Vision → 構造化JSON抽出、DEFAULT→FALLBACK）
  ├── プロンプト組み立て（buildNanoBananaPrompt）
  ├── D1に結果保存
  └── 構造化JSONログ出力（rid ベース）
```

### OpenRouter フォールバック戦略

OpenRouter 呼び出しは `OPENROUTER_DEFAULT_MODEL` を第一候補として実行し、`429` / `5xx` / 非JSON応答 / JSONスキーマ不一致時は `OPENROUTER_FALLBACK_MODEL` に自動フォールバックします。両モデルで失敗した場合は `500` を返します（厳格JSONモード）。

### キャッシュ戦略

同一ユーザーが同一画像・同一ヒントで解析を再実行した場合、D1のキャッシュインデックス（`user_key + image_sha256 + hint_sha256`）にヒットすると、OpenRouter APIを呼ばずにキャッシュ結果を返します（レスポンスの `cache: true` で判別可能）。

### 監査ログ

すべてのAPIリクエストにリクエストID（`rid`）を割り当て、以下のイベントを構造化JSONでログ出力します:

- `cache_hit` — キャッシュヒット時
- `analyze_ok` — 画像解析成功時
- `history_ok` — 履歴取得成功時
- `error` — エラー発生時（メッセージ・スタックトレース付き）

Cloudflare Observability が有効になっているため、Workers のダッシュボードからログを確認できます。

## プロジェクト構成

```
promptgen_aiagent/
├── src/
│   ├── index.ts           # メインWorker（ルーティング・ビジネスロジック・監査ログ）
│   ├── access.ts          # Cloudflare Access JWT検証・認証
│   ├── openrouter.ts      # OpenRouter API呼び出し（画像解析 → 構造化JSON、フォールバック）
│   ├── prompts.ts         # プロンプトテンプレート組み立て（buildNanoBananaPrompt）
│   ├── image.ts           # 画像バリデーション・SHA256ハッシュ・ヒント正規化
│   └── db.ts              # D1データベース操作（キャッシュ照会・レコード保存）
├── migrations/
│   ├── 0001_create_comments_table.sql   # 初期テーブル（テンプレート由来、未使用）
│   └── 0002_create_generations_table.sql # generations テーブル
├── wrangler.json          # Cloudflare Workers設定
├── worker-configuration.d.ts  # wrangler types で自動生成される型定義
├── tsconfig.json
├── package.json
└── pnpm-workspace.yaml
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
| `extracted_json` | TEXT | OpenRouter APIの解析結果（JSON） |
| `prompt_en` | TEXT | 生成されたプロンプト |
| `created_at` | TEXT | 作成日時（ISO8601） |

**インデックス**:
- `idx_cache` — `(user_key, image_sha256, hint_sha256)` UNIQUE（キャッシュ用）
- `idx_user_time` — `(user_key, created_at)`（履歴クエリ用）

## セットアップ

### 必要なもの

- Node.js 22+（Volta: 22.22.0）
- pnpm 10+（`packageManager: pnpm@10.15.1`）
- Cloudflare アカウント
- OpenRouter の API キー
- Cloudflare Access の設定（本番環境のみ）

### インストール

```bash
pnpm install
```

### Cloudflare リソースの作成

```bash
# D1 データベース作成
pnpm exec wrangler d1 create promptgen-db

# R2 バケット作成
pnpm exec wrangler r2 bucket create promptgen-images
```

`wrangler.json` の `database_id` を更新してください。

### 環境変数・シークレット

| 変数名 | 設定方法 | 説明 |
|--------|----------|------|
| `CF_ACCESS_TEAM_DOMAIN` | wrangler.json vars | Cloudflare Access のチームドメイン |
| `CF_ACCESS_AUD` | wrangler.json vars | Access Application の Audience Tag |
| `OPENROUTER_BASE_URL` | wrangler.json vars | OpenRouter API ベースURL（通常 `https://openrouter.ai/api/v1`） |
| `OPENROUTER_DEFAULT_MODEL` | wrangler.json vars | 優先モデル（例: `openai/gpt-4.1-mini`） |
| `OPENROUTER_FALLBACK_MODEL` | wrangler.json vars | フォールバックモデル（例: `mistral/mistral-small`） |
| `OPENROUTER_APP_REFERER` | wrangler.json vars | OpenRouter 任意ヘッダ `HTTP-Referer` |
| `OPENROUTER_APP_TITLE` | wrangler.json vars | OpenRouter 任意ヘッダ `X-OpenRouter-Title` |
| `MAX_IMAGE_BYTES` | wrangler.json vars | 画像の最大サイズ（デフォルト: `6291456` = 6MB） |
| `BYPASS_ACCESS` | wrangler.json vars | `"true"` でCloudflare Access認証をスキップ（ローカル開発用） |
| `OPENROUTER_API_KEY` | `wrangler secret put` | OpenRouter API キー |

```bash
# シークレットの設定（本番）
pnpm exec wrangler secret put OPENROUTER_API_KEY --env production

# （任意）ローカル開発で実際に OpenRouter を叩く場合
pnpm exec wrangler secret put OPENROUTER_API_KEY --env dev
```

### npm スクリプト

| コマンド | 説明 |
|----------|------|
| `pnpm run dev` | ローカルD1にマイグレーション適用後、`wrangler dev` でローカル開発サーバーを起動 |
| `pnpm run deploy` | 本番D1にマイグレーション自動適用（`predeploy`）後、Cloudflare にデプロイ |
| `pnpm run cf-typegen` | `wrangler types` で `worker-configuration.d.ts` を再生成 |
| `pnpm run check` | TypeScript型チェック + デプロイ dry-run |

### D1 マイグレーション

```bash
# ローカル（pnpm run dev 実行時に自動適用）
pnpm exec wrangler d1 migrations apply DB --local

# リモート（本番 — pnpm run deploy 実行時に自動適用）
pnpm exec wrangler d1 migrations apply DB --remote
```

### ローカル開発

```bash
pnpm run dev
```

> `BYPASS_ACCESS` が `"true"` に設定されている場合、Cloudflare Access 認証がスキップされ、`local@example.com` ユーザーとして動作します。

### デプロイ

```bash
pnpm run deploy
```

`predeploy` スクリプトにより、デプロイ前に自動でD1マイグレーションが実行されます。

## フロントエンド

このバックエンドAPIに対応するフロントエンドUIは [promptgen-ui](https://github.com/koura718/promptgen-ui) です。

## ライセンス

MIT
