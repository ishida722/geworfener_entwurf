# 個人タスク管理システム 仕様(ドラフト)

## 1. 基本思想

- **プロジェクト**とは「複数のタスクで構成され、完了条件が明確なもの」である。
- 日常の思いや目標の多くは「方角」(終わりのない関心領域)であり、プロジェクトはそこから一時的に切り出した「目的地」である。
- タスクの大きな順序は**状態(next など)が表す**。完了のたびに「今いちばん分かっている時点」で次を選び直す。
- 同じ状態の中での優先順位は、ボードでカードを並べ替えて人間が決める(`position`)。
- システムの中心的なビューは「各プロジェクトの次の一手(next)が横断的に見える」状態である。
- 人間とエージェントが同じタスク基盤の上で協働することを想定する。

## 2. データモデル

### 2.1 Project

| 属性 | 型 | 説明 |
|---|---|---|
| id | ID | |
| name | string | |
| completion_condition | text | 完了条件 |
| description | text / NULL | 時系列に関係ない説明(背景・前提・方針など) |
| status | enum | `active` / `someday` / `done` / `dropped` |
| is_default | bool | 単発アクション用の既定プロジェクト |

- `done`(完了条件を満たした)と `dropped`(意味を失い手放した)は区別して記録する。
- 休止状態は設けず、`someday` が兼ねる。
- 既定プロジェクトは完了条件を持たない例外とする。

### 2.2 Task

| 属性 | 型 | 説明 |
|---|---|---|
| id | ID | |
| title | string | |
| project_id | ID / NULL | 所属プロジェクト(ただ一つ)。inboxのときのみNULL可 |
| status | enum | 3章参照 |
| assignee_type | enum | `user` / `agent` |
| assignee_id | ID | 担当者(複数エージェントの識別用) |
| due_on | date / NULL | 締切(いつまでにやるべきか) |
| scheduled_on | date / NULL | 実行予定日(いつやるか、プランニングで設定) |
| completed_at | datetime / NULL | 完了日時 |
| position | real | 並び順(優先順位)。全タスクで一つの順序を持ち、各状態の中ではその相対順で並べる。状態が変わると移動先の末尾に置く |

### 2.3 Context(プロジェクト・タスク共通)

タスクを完了させるのに必要なコンテクストを保持する。エージェントが必要に応じて取得する。

| 属性 | 型 | 説明 |
|---|---|---|
| id | ID | |
| owner_type | enum | `project` / `task` |
| owner_id | ID | |
| key | string | 例: `repo`, `spec`, `design` |
| kind | enum | `text` / `url` / `file` |
| value | text | 本文 / URL / ストレージURI |
| description | text | エージェントが取得要否を判断するための説明 |

- ファイル本体はオブジェクトストレージ(R2)に置き、`value` にはオブジェクトキーのみを持つ。`file` はアップロードでのみ作成でき、置き換え・削除時に古いファイルも消す(1ファイル 50MB まで)。
- タスク実行時に参照されるのは「タスクのContext + 所属プロジェクトのContext」。同じkeyはタスク側が優先される。
- `description` には「何が書いてあるか」より「いつ必要か」を書く。key だけで十分に分かる場合は空欄でよい。
- 秘密情報は `value` に直接入れず、シークレット管理先への参照を持つ。
- エージェントにはまず `key` と `description` の一覧を渡し、必要なものだけ `value` を取得させる。

### 2.4 ProjectNote(プロジェクトの時系列メモ)

プロジェクトの状況や経緯を時系列で書き足していく。

| 属性 | 型 | 説明 |
|---|---|---|
| id | ID | |
| project_id | ID | |
| author_type | enum | `user` / `agent` |
| author_id | ID | |
| body | text | |
| created_at | datetime | |
| updated_at | datetime | |

- プロジェクトの情報は3種類に分ける。`description` は常に正しい状態に保つ説明、ProjectNote はその時点の状況の記録、Context はエージェントがタスク実行時に参照する情報。
- 誤字の修正などのため、人間は編集・削除できる。エージェントは追加のみ。
- 新しい順に表示する。

### 2.5 Comment

タスク上のやりとりと作業経過を記録する。書いた本人だけが編集・削除できる(編集すると updated_at が入り、画面に「編集済み」と出る)。

| 属性 | 型 | 説明 |
|---|---|---|
| id | ID | |
| task_id | ID | |
| author_type | enum | `user` / `agent` |
| author_id | ID | |
| body | text | |
| created_at | datetime | |

- Contextは人間が整えた参照情報、Commentはやりとりと経過、という役割分担とする。
- エージェントの作業ログもCommentに統合する。

### 2.6 TaskEvent(状態遷移の履歴)

| 属性 | 型 | 説明 |
|---|---|---|
| task_id | ID | |
| from_status | enum | |
| to_status | enum | |
| actor_type | enum | `user` / `agent` |
| actor_id | ID | |
| created_at | datetime | |

## 3. タスクの状態と遷移

### 3.1 状態一覧

| 状態 | 意味 |
|---|---|
| inbox | 未処理(まだ考えていない)。プロジェクト未定でもよい |
| later | 考えたうえで今ではないもの |
| next | 今やれること(複数可) |
| standby | エージェントに渡したもの。エージェントの取得待ち |
| doing | 作業中 |
| in_review | エージェントの作業完了、人間のレビュー待ち |
| done | 完了 |

### 3.2 遷移

```
共通:         inbox → later ⇄ next
エージェント:   next → standby → doing → in_review → done
                                          ↓ 差し戻し
                                        standby
人間:          next / later → doing → done
```

- 整理(inbox → later / next、later ⇄ next)は、人間もエージェントもできる。エージェントは MCP の update_task で、担当に関係なく整理できる。完了・手放す・エージェントに渡す・着手は人間だけが行う。
- 人間はどの状態(inbox / later / next / standby / doing / in_review)からでも直接 `done` にできる。終わっていたことに後から気づいた場合や、エージェントの作業を待たずに片付けた場合に使う。inbox から完了にするときもプロジェクトは必須。
- 「エージェントに渡す」操作 = ステータスを `standby` にすること。next からだけでなく、inbox から直接渡すこともできる(プロジェクトは必須)。
- エージェントは `standby` のタスクを取得すると同時に `doing` に変える(二重取得の防止)。
- レビューでNGの場合、コメントを付けて `in_review → standby` に差し戻す。エージェントは再取得時にコメントを読んで修正する。

### 3.3 制約

```
status != 'inbox'      ⇒ project_id IS NOT NULL
status = 'standby'     ⇒ assignee_type = 'agent'
status = 'in_review'   ⇒ assignee_type = 'agent'
in_review → done の遷移は actor_type = 'user' のみ
```

## 4. ビュー

### 4.1 nextビュー(全プロジェクト横断)

```sql
SELECT t.* FROM task t
JOIN project p ON t.project_id = p.id
WHERE t.status = 'next' AND p.status = 'active';
```

- プロジェクトを `someday` に移すとそのnextは自動的に消え、`active` に戻すと復活する。
- 復活時にnextが古くなっていないか見直す(運用ルール)。

### 4.2 プロジェクトビュー

```sql
SELECT * FROM task WHERE project_id = ? AND status != 'done';
```

### 4.3 人間のビュー

in_reviewのタスクは、担当者がエージェントでも次に動くのは人間である。

```
(assignee_type = 'user'  AND status IN ('next', 'doing'))
OR (assignee_type = 'agent' AND status = 'in_review')
```

UIでは担当者による色分けを想定する(in_reviewは人間側の色)。

### 4.4 今日のビュー

```
scheduled_on <= 今日 AND status IN ('next', 'doing')
```

過ぎた実行日も含め、やり残しが消えないようにする。

### 4.5 日付の組み合わせの意味

| due_on | scheduled_on | 意味 |
|---|---|---|
| なし | なし | いつでもいいnext |
| なし | あり | 締切はないが、この日にやると決めたもの |
| あり | なし | いつやるか未定(要プランニング) |
| あり | あり | 計画済み |

## 5. 警告

### 5.1 止まったプロジェクト

activeなプロジェクトで、進行中のタスクが一つもないもの。

```sql
SELECT p.* FROM project p
WHERE p.status = 'active'
  AND p.is_default = false
  AND NOT EXISTS (
    SELECT 1 FROM task t
    WHERE t.project_id = p.id
      AND t.status IN ('next', 'standby', 'doing', 'in_review')
  );
```

### 5.2 日付の整合性

- `scheduled_on > due_on`(締切より後に実行予定)を警告する。

## 6. エージェントのフェッチ条件

```sql
SELECT t.* FROM task t
JOIN project p ON t.project_id = p.id
WHERE t.status = 'standby'
  AND t.assignee_type = 'agent'
  AND p.status = 'active'
  AND (t.scheduled_on IS NULL OR t.scheduled_on <= 今日);
```

- somedayのプロジェクトのタスクは進めない。
- 事前にstandbyへ入れ、実行予定日に着手させる予約的な渡し方ができる。
- 取得時に `doing` へ遷移させる。

## 7. 週次レビュー

1. **インボックスゼロ**:各タスクを「捨てる / 既存プロジェクトに入れる / 新しいプロジェクトを作る」のどれかにし、ステータスを決める。
2. **止まったプロジェクトにnextを定義**:警告に出たプロジェクトを見る。次の一手が思いつかない場合は、完了条件が曖昧か意味を失っている可能性がある。
3. **人間待ちの確認**:in_reviewのタスクを処理する。
4. **実行日の見直し**:実行日が過ぎて未完了のものを、再設定するか外すか決める。
5. **プロジェクトの問い直し**:activeなプロジェクトについて「完了条件はまだ正しいか」「方角とつながっているか」を確認し、必要なら `someday` / `dropped` に移す。

- `someday` のプロジェクトは週次レビューの対象外とする(初期)。

## 8. 未決事項・将来の検討

- **waitingの扱い**:外部の返事待ちやエージェントからの質問を表す状態を設けるか。質問はin_reviewで受ける案と、waitingを残す案がある。
- **繰り返し(ルーチン)**:後で考慮する。当面は外部のカレンダーやリマインダーで代替。
- **関心領域(Area / 方角)**:Projectに `area_id` を持たせるか。
- **someday の定期レビュー**:溜まってきたら月1回などで見る運用を追加する。
- **日付の粒度**:初期は日付のみ。時刻は必要になったら追加。
- **エージェントのツール公開**:Contextの一覧取得・個別取得をMCPのリソース/ツールとして公開する。
