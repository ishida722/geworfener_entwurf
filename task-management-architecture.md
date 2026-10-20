# 個人タスク管理システム 実装構成(ドラフト)

仕様は `task-management-spec.md` を参照。本書はそれを個人利用・最小構成でデプロイするための実装方針をまとめる。

## 1. 方針

- まず自分だけで使う。運用負荷とコストを最小にする。
- 1つのCloudflare WorkerでREST API・MCPサーバー・フロントエンド配信をまかなう。
- 言語はTypeScriptで統一し、型をDB・API・フロントで共有する。
- 状態遷移などのドメインルールは1か所のモジュールに集約し、すべての入口(REST / MCP)から同じものを呼ぶ。

## 2. 全体構成

```
                ┌──────────────── Cloudflare Worker ────────────────┐
ブラウザ / PWA ──┤ 静的アセット(React SPA)                            │
  (Access)      │                                                   │
                │ Hono                                              │
エージェント ────┤  ├─ REST API(/api/*)  ─┐                         │
  (APIトークン)  │  └─ MCP(/mcp)         ─┼─→ ドメインモジュール ──→ D1 │
                │                         │     (状態遷移・制約)       │
Claude ─────────┤ OAuth Provider ─────────┘                    └──→ R2 │
  (OAuth)       └───────────────────────────────────────────────────┘
```

## 3. 技術スタック

| 領域 | 採用 | 役割 |
|---|---|---|
| 実行環境 | Cloudflare Workers | API・MCP・フロント配信 |
| DB | Cloudflare D1(SQLite) | Project / Task / Context / Comment / TaskEvent |
| ストレージ | Cloudflare R2 | 添付ファイル(ContextのURI参照先) |
| 言語 | TypeScript | 全体 |
| APIフレームワーク | Hono | ルーティング、認証ミドルウェア |
| ORM | Drizzle ORM | スキーマ定義、マイグレーション、型 |
| バリデーション | Zod | API入力検証、MCPツール引数定義 |
| MCP | Cloudflare Agents SDK(`agents`)または `@modelcontextprotocol/sdk` | リモートMCPサーバー |
| OAuth | `workers-oauth-provider` | Claudeコネクタ向けOAuth |
| フロントエンド | React + Vite | SPA |
| API呼び出し | Hono RPC(`hc`) | 型付きクライアント |
| データ取得 | TanStack Query | キャッシュ・再取得 |
| スタイル | Tailwind CSS | UI、担当者による色分け |
| 開発・デプロイ | Wrangler | ローカル実行、D1マイグレーション、デプロイ |

## 4. ディレクトリ構成(案)

```
/
├─ src/
│  ├─ index.ts           # Workerエントリ。Honoアプリと静的アセット
│  ├─ db/
│  │  ├─ schema.ts       # Drizzleスキーマ
│  │  └─ migrations/
│  ├─ domain/            # ドメインモジュール(要)
│  │  ├─ transitions.ts  # 状態遷移ルール
│  │  ├─ views.ts        # next / 人間 / 今日 / プロジェクトビュー
│  │  └─ warnings.ts     # 止まったプロジェクト、日付整合性
│  ├─ api/               # REST(Hono)
│  ├─ mcp/               # MCPツール定義
│  └─ auth/              # トークン認証、OAuth
├─ web/                  # React SPA(Vite)
└─ wrangler.toml
```

## 5. ドメインモジュール

DB制約で守れるものはDBで守り、表現しきれないものをドメインモジュールで守る。

| ルール | 担保する場所 |
|---|---|
| inbox以外は project_id 必須 | DB(CHECK制約) |
| standby / in_review はエージェント担当のみ | DB(CHECK制約) |
| 許可された状態遷移のみ | ドメインモジュール |
| in_review → done は人間のみ | ドメインモジュール(認証済みactorで判定) |
| 遷移ごとにTaskEventを記録 | ドメインモジュール(同一トランザクション) |
| エージェント取得時に standby → doing | ドメインモジュール(条件付き更新で二重取得防止) |

## 6. 認証

| 経路 | 方式 | 備考 |
|---|---|---|
| 自分のエージェント | APIトークン(Bearer) | エージェントごとに発行。D1にはハッシュのみ保存。認証結果を actor_id とする |
| Claude(MCPコネクタ) | OAuth(`workers-oauth-provider`) | ログインはGitHub等の外部認証、自分のアカウントのみ許可 |
| ブラウザ / PWA | Cloudflare Access | アプリ側に認証コードを書かない。自分のメールのみ許可 |

- 認証で確定した主体を TaskEvent / Comment の actor・author に使う。リクエスト側の自己申告は使わない。

## 7. MCPツール(案)

| ツール | 内容 |
|---|---|
| list_standby | フェッチ条件に合うstandbyタスクの一覧 |
| claim_task | standby → doing(取得) |
| get_task | タスク詳細とコメント |
| list_context | タスク+プロジェクトのContextの key / description 一覧 |
| get_context | 指定keyの value 取得 |
| add_comment | コメント投稿 |
| submit_for_review | doing → in_review |
| add_to_inbox | inboxへタスク追加 |
| list_next | nextビュー(Claudeから「今日のnextは?」用) |

## 8. フロントエンド

初期の画面:

1. inbox入力(素早く追加できること)
2. 人間のビュー(next / doing、エージェントの in_review)
3. in_review(レビュー、承認・差し戻し)
4. プロジェクト一覧(状態、警告)

- 同じWorkerから静的アセットとして配信し、CORS不要。
- PWA化してスマホのホーム画面から入力できるようにする。
- 最小にしたい場合の代替:Hono JSX + htmx によるサーバー側描画。

## 9. 段階的な進め方

1. **DBとドメイン**:Drizzleスキーマ(制約込み)、状態遷移モジュール、TaskEvent記録。
2. **エージェント連携**:APIトークン認証とMCPツール。Trelloのstandby運用を置き換える。
3. **Claude連携**:OAuthを追加し、Claudeのコネクタからnext確認・inbox追加ができるようにする。
4. **フロントエンド**:4画面とPWA、Cloudflare Access。
5. **拡張**:未決事項(waiting、繰り返し、Area)の検討。
