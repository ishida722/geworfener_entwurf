# 個人タスク管理システム

仕様は [task-management-spec.md](task-management-spec.md)、実装方針は [task-management-architecture.md](task-management-architecture.md) を参照。

現在は Phase 1(DB・ドメイン)、REST API、フロントエンド(React SPA)、エージェント向け MCP まで実装済み。MCP の OAuth は Cloudflare Access の Managed OAuth に任せる(下記「Managed OAuth で接続する」)。

## ローカルで動かす

```sh
bun install
cp .dev.vars.example .dev.vars        # DEV_USER_AUTH="true"(Bearer なしを人間として扱う)
bun run db:migrate:local              # ローカル D1 にマイグレーションを適用
bun run dev                           # http://localhost:5173(画面と /api を同じサーバーで配信)
bun run test                          # Workers ランタイム上でテスト
```

## 操作例

```sh
API=http://localhost:5173/api

# プロジェクト作成
curl -s -X POST $API/projects -H 'Content-Type: application/json' \
  -d '{"name":"ブログ移行","completionCondition":"新ドメインで全記事が読める"}'

# inbox に追加 → プロジェクトを決めて next へ
curl -s -X POST $API/tasks -H 'Content-Type: application/json' -d '{"title":"記事をエクスポート"}'
curl -s -X POST $API/tasks/<taskId>/transition -H 'Content-Type: application/json' \
  -d '{"to":"next","projectId":"<projectId>"}'

# ビュー
curl -s $API/views/next
curl -s $API/views/human
curl -s $API/warnings

# エージェント登録(token はこのときだけ返る)→ エージェントに渡す
curl -s -X POST $API/agents -H 'Content-Type: application/json' -d '{"name":"claude-code"}'
curl -s -X POST $API/tasks/<taskId>/transition -H 'Content-Type: application/json' \
  -d '{"to":"standby","agentId":"<agentId>"}'

# エージェントとして取得 → レビューに出す
curl -s -X POST $API/agent/claim -H "Authorization: Bearer <token>"
curl -s -X POST $API/tasks/<taskId>/transition -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' -d '{"to":"in_review","comment":"対応しました"}'

# 人間が承認(差し戻しは {"to":"standby","comment":"..."})
curl -s -X POST $API/tasks/<taskId>/transition -H 'Content-Type: application/json' -d '{"to":"done"}'
```

## 画面

| 画面 | 内容 |
|---|---|
| 今日 | 今日の予定、作業中、エージェントからのレビュー待ち、プロジェクト別の次の一手(人間のビュー) |
| ボード | プロジェクト横断のカンバン(後で / 次 / エージェント待ち / 作業中 / レビュー待ち / 完了(7日))。カードをドラッグして状態の変更と優先順位の並び替えができる。列の背景(カード以外)をドラッグすると横にスクロールする |
| Inbox | 一件ずつプロジェクトを決めて「次にやる / 後で / 捨てる」 |
| レビュー | エージェントの作業結果を承認・差し戻し |
| プロジェクト | 警告、進行中 / 一時停止中 / いつか / 終わったもの、プロジェクトごとのタスク |

タスクを押すと詳細パネルが開き、状態遷移・日付・コメント・Context・履歴を扱える。どの画面でも上部の入力欄から Inbox に追加できる。

タスクごとにパーマネント URL(`<origin>/#/tasks/<タスクID>`)がある。詳細パネルを開く・切り替える・閉じると URL も変わり、ブラウザの戻る・リロードで同じ状態に戻れる。URL を直接開くと、今日の画面の上に詳細パネルが開く。詳細パネルの「リンクをコピー」で URL をコピーでき、エージェントやメモにそのまま貼れる(クリップボードが使えない環境では URL を選択状態で表示する)。
色は「次に動くのが誰か」を表す(青: 人間、紫: エージェント。in_review は人間側)。

PWA としてホーム画面に追加できる(HTTPS で開いたとき。Tailscale の ts.net や Cloudflare Access 経由など)。サービスワーカーはオフライン時の案内ページだけを持ち、画面と API はキャッシュしないので、常に最新のタスクを表示する。アイコンを変えるときは `public/icon.svg` と `public/icon-maskable.svg` を直し、PNG(`icon-192.png` / `icon-512.png` / `icon-maskable-512.png` / `apple-touch-icon.png`)を作り直す。

## MCP(エージェント向け)

`/mcp` で MCP サーバー(Streamable HTTP、ステートレス)を公開している。認証は REST と同じ Bearer トークンか、Cloudflare Access の Managed OAuth。

```sh
# エージェントを登録してトークンを発行(token はこのときだけ返る)
curl -s -X POST http://localhost:5173/api/agents -H 'Content-Type: application/json' -d '{"name":"claude-code"}'

# Claude Code に登録
claude mcp add --transport http entwurf http://localhost:5173/mcp --header "Authorization: Bearer <token>"
```

### Managed OAuth で接続する(Cloudflare Access 経由)

Cloudflare Access の Managed OAuth を有効にすると、トークンを発行してヘッダーに書かなくても、MCP クライアントがブラウザでのログイン(OAuth)で接続できる。

- Access の OAuth を通ったリクエストは、オリジンにはブラウザのログインと同じく `Cf-Access-Jwt-Assertion` 付きで届く。`/mcp` ではこれをエージェントとして扱い、利用者(JWT の email。service token は common_name)ごとに初回の接続でエージェントを自動登録する(名前は `<email> (Access)`。`GET /api/agents` で確認できる)
- `/api` と画面では、同じ JWT を今までどおり人間として扱う
- Managed OAuth のアクセストークンが `Authorization: Bearer` のまま届いても、登録済みのトークンでなければ無視して JWT で認証する(`/mcp` のみ)。登録済みの Bearer トークンは今までどおり使え、JWT より優先する

設定と確認の手順(Cloudflare の管理画面での作業を含む):

1. デプロイ前に本番 D1 にマイグレーションを適用する(`wrangler d1 migrations apply DB --remote`)
2. Zero Trust の Access controls > Applications で entwurf のアプリを編集し、Advanced settings で Managed OAuth を有効にする。Claude Code はローカルのコールバックを使うので「Allow localhost clients」を有効にする(claude.ai のコネクタから使う場合は、そのコールバック URL を Allowed redirect URIs に追加する)
3. `/mcp` が、自分の ID(メールアドレスなど)を許可する Allow ポリシーの対象になっていることを確認する。Service Auth だけのポリシーや Bypass では OAuth のログインができない
4. Claude Code にヘッダーなしで登録し、`/mcp` から認証する。ブラウザでログインしたあと、`list_standby` が呼べれば接続できている

```sh
claude mcp add --transport http entwurf https://<entwurf のドメイン>/mcp
```

同じ利用者でログインした MCP クライアント(Claude Code と claude.ai など)は、同じエージェントとして扱われる。

| ツール | 内容 |
|---|---|
| `list_standby` | 自分が取得できる standby のタスク |
| `claim_task` | standby → doing。taskId を省略すると先頭を取る(実行予定日が今日以前のもの)。taskId を指定すれば実行予定日より前でも取得できる。取得できないときはエラーに理由(他のエージェントが取得済み、プロジェクトが進行中でない など)が書かれる |
| `get_task` | 詳細・コメント・履歴 |
| `list_context` / `get_context` | Context の一覧(key と description)と値。file はテキスト・画像・その他(blob)として中身を返す |
| `add_comment` | コメント(担当に関係なく、どのタスクにも書ける) |
| `submit_for_review` | doing → in_review |
| `return_task` | doing → standby(続けられないとき。理由は必須) |
| `add_to_inbox` | inbox に追加。`body` を渡すと最初のコメントとして詳細を残せる。`projectId`・`dueOn`・`scheduledOn` も指定できる |
| `update_task` | タイトル・プロジェクト・締切・実行予定日・状態を変更する。状態は整理(inbox → 後で / 次、後で ⇄ 次)のみ |
| `list_projects` | プロジェクトの一覧(ID の確認用) |
| `create_project` | プロジェクトを作成する。名前・完了条件は必須、説明・状態(進行中 / 一時停止 / いつか)は任意 |
| `update_project` | プロジェクトの名前・完了条件・説明・状態(進行中 / 一時停止 / いつか)を変更する。完了・手放すは人間が行い、完了・手放したプロジェクトは変更できない |
| `list_next` | 全プロジェクト横断の next |
| `list_tasks` | 状態・プロジェクト・キーワード(タイトルとコメント本文)でタスクを一覧・検索する。すべての状態が対象 |

`taskId` を受け取るツールには、ID の代わりにタスクのパーマネント URL(`http://localhost:5173/#/tasks/<ID>` など)を渡してもよい。URL から ID を取り出して扱うので、ホスト部分はどのアドレスでもよい。

### エージェントに作業を頼む流れ

1. 人間がタスクを「エージェントに渡す」(next → standby)。画面から渡すときは担当エージェントを指定せず、どのエージェントでも取得できる(エージェントの指定は一旦画面から外している。API の `agentId` では指定できる)。実行予定日を入れておくと、その日まで `list_standby` と taskId を省略した `claim_task` の対象にならない(taskId を指定すれば取得できる)
2. エージェントに「standby のタスクを取得して処理して」と頼む。Claude Code なら、`entwurf` MCP が登録されていればこの一言で動く
3. エージェントは次の順に作業する
   1. `list_standby` で取得できるタスクを確認し、`claim_task` で取得する(standby → doing)
   2. `get_task` でコメントを読む。差し戻されたタスクなら、直近のコメントに修正の指示がある
   3. `list_context` で参照情報の一覧を見て、必要なものだけ `get_context` で取得する
   4. 作業する。途中経過や人間への質問は `add_comment` で残す
   5. 終わったら `submit_for_review` で何をしたかを書いてレビューに出す(doing → in_review)。続けられないときは `return_task` で理由を書いて戻す(doing → standby)
4. 人間がレビュー画面で承認する(in_review → done)か、コメントを付けて差し戻す(in_review → standby)。差し戻したタスクは、エージェントが再び取得して修正する

エージェントが作業中に気づいたことは `add_to_inbox` で Inbox に入れてもらい、人間が整理する。

## エンドポイント

| メソッド | パス | 内容 |
|---|---|---|
| GET | `/api/views/{next,human,today,inbox,in-review}` | 各ビュー |
| GET | `/api/warnings` | 止まったプロジェクト、日付の不整合など |
| GET/POST/PATCH | `/api/projects[/:id]` | プロジェクト |
| GET | `/api/projects/:id/tasks` | プロジェクトビュー |
| GET/POST | `/api/projects/:id/notes` | プロジェクトの時系列メモ(新しい順) |
| PATCH/DELETE | `/api/projects/:id/notes/:noteId` | メモの編集・削除(人間のみ) |
| POST/GET/PATCH | `/api/tasks[/:id]` | タスク(状態以外の属性) |
| GET | `/api/tasks?status=inbox,next&projectId=<id\|none>&q=<キーワード>&limit=50` | タスクの一覧・検索(すべての状態が対象) |
| POST | `/api/tasks/:id/transition` | 状態遷移 `{to, projectId?, agentId?, comment?}` |
| GET | `/api/views/board` | ボード(active なプロジェクトのタスク、優先順位の順) |
| POST | `/api/tasks/:id/move` | ボードでの移動 `{to?, prevId?, nextId?}`(列の変更と並び替え) |
| POST | `/api/tasks/:id/comments` | コメント |
| PATCH/DELETE | `/api/tasks/:id/comments/:commentId` | コメントの編集・削除(書いた本人のみ) |
| GET | `/api/tasks/:id/effective-contexts[/:key]` | タスク + プロジェクトの Context |
| GET/PUT/DELETE | `/api/{projects,tasks}/:id/contexts[/:key]` | Context の管理(text / url) |
| PUT/GET | `/api/{projects,tasks}/:id/contexts/:key/file` | ファイルのアップロード(multipart: `file`, `description`)・取得 |
| GET | `/api/tasks/:id/effective-contexts/:key/file` | タスク + プロジェクトの Context からファイルを取得(`?download=1` で保存用) |
| GET/POST | `/api/agents` | エージェント登録(トークン発行) |
| GET | `/api/agent/standby` | 取得可能なタスク(エージェント用) |
| POST | `/api/agent/claim`, `/api/agent/tasks/:id/claim` | 取得(standby → doing) |

## 仕様からの補足・仮決め

- タスクに `dropped` 状態を追加。inbox からプロジェクト未定のまま捨てられる。復活は `dropped → inbox`
- 遷移は `src/domain/transitions.ts` の `TRANSITIONS` に列挙したものだけ許可する
- エージェントが取得できるのは、自分宛てか担当未指定(`assignee_id` が NULL)の standby のみ
- 「今日」は `TIME_ZONE`(既定 `Asia/Tokyo`)で判定する
- 今日のビュー・人間のビューも、next ビューと同様に active なプロジェクトに限る
- プロジェクトの一時停止(`paused`): 終わってはいないが、いまは動かさないプロジェクト。次の一手(next / standby / doing / in_review)のタスクがないときだけ一時停止にでき、止まったプロジェクトの警告に含めない。タスクのプロジェクト選択には出る。そのプロジェクトのタスクが next / standby / doing になった時点(起票・整理・再開・エージェントに渡す・着手・別プロジェクトからの移動)で、自動で進行中(`active`)に戻る

## ファイルの添付

タスク・プロジェクトの Context に `kind: file` としてファイルを添付できる。本体は R2(ローカルでは `.wrangler/state`)に保存される。

```sh
curl -s -X PUT $API/tasks/<taskId>/contexts/spec/file \
  -F 'file=@./仕様書.pdf' -F 'description=実装方針を決めるときに読む'
```
