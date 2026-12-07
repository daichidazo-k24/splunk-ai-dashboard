# 候補選択型・反復型3フェーズ分析

## 実行モデル

```text
PowerShell Codex Phase 1
  -> Splunk MCP検索とApp Serverイベント
  -> 根拠のある候補をphase_itemsへ保存（0件も有効）

Reactで候補を1～10件選択
  -> 候補ごとにinvestigation_cycleを作成
  -> Phase 2 / Round 1をqueued登録

Phase 2・3自動実行ワーカー
  -> eligibleなqueuedタスクをCodex App Serverへ1件ずつ引き渡す
  -> MCP結果、SPL、事実、仮説、矛盾証拠、未解決事項を追記保存

ユーザー判断
  -> Codex提案候補の選択＋補足、または自由入力で方向性を確定
  -> 追加ラウンド（回数制限なし） / 保留 / 調査終了
  -> 調査終了を明示確認した場合だけPhase 3総評を作成して自動実行
```

ダッシュボードはSQLite上の選択、方向性、判断、キュー管理だけを行います。自由入力は調査目的として固定プロンプト内の未信頼データ領域へ組み込み、任意SPLや安全制約を変更する指示としては受け付けません。バックエンドの自動ワーカーがPhase 2と明示開始済みPhase 3の検証済みプロンプトをCodex App Serverへ渡し、Splunkへ直接接続しません。

## 保存構造

- `analysis_tasks`: App Serverの各turn。`task_kind`、`cycle_id`、`round_number`、`snapshot_id`、`summary_references_json`を追加。
- `phase_items`: Phase 1候補と各ラウンドの主要発見。`evidence_refs_json`で、同じタスクの実在するMCP結果IDと直接根拠・参考情報の関係を保持。
- `investigation_cycles`: Phase 1候補ごとの調査状態。`active`、`held`、`closed`、`summarizing`、`summarized`。
- `analysis_rounds`: Phase 2の追記型ラウンド。ユーザー方向性、選択候補ID、今回の新規発見、解消事項、仮説、矛盾証拠、未解決事項、構造化された次の調査候補を保持。
- `investigation_decisions`: `continue`、`hold`、`resume`、`finish`、`request_summary`の判断履歴。
- `summary_snapshots`: Phase 3開始時点の候補、全ラウンド、SPL、結果参照、判断状態を固定。

既存行はPhase 1 / `initial`として保持されます。既存のPhase 2/3行は`detail_round`/`final_summary`へ移行されます。

## API

- `GET /api/analysis-tasks/:id/phase-items?limit=6&offset=0`
- `POST /api/analysis-tasks/:id/advance` — Phase 1候補IDを1～10件指定
- `GET /api/investigation-cycles?rootTaskId=...`
- `GET /api/investigation-cycles/:id`
- `GET /api/investigation-cycles/:id/context` — Codexが全ラウンドとMCP結果を読み取るローカル専用履歴
- `POST /api/investigation-cycles/:id/rounds` — `suggestionIds`と`direction`を受理。どちらも空の場合は作成しない
- `POST /api/investigation-cycles/:id/decision` — `hold`または確認付き`finish`
- `POST /api/analysis-tasks/:id/summary` — `confirm: true`が必須
- `POST /api/analysis-tasks/:id/complete-phase2` — `confirm: true`による明示確認後、実行中Roundがない全サイクルを終了し、固定スナップショットからPhase 3総評を作成
- `POST /api/investigation-cycles/:id/rounds/:roundNumber/summary` — 完了済みRoundまでの中間総評スナップショットを明示作成。調査サイクルは終了しない
- `GET /api/analysis-tasks/:id/report.md` — 固定スナップショットからMarkdown総評をダウンロード
- `GET /api/summary-snapshots/:id` — Phase 3が読む固定入力
- `GET /api/phase-tasks/next` — Phase 1/3または自動実行OFF・再試行上限後の診断用タスクを手動ラッパーがlease付きで取得
- `GET/PATCH /api/settings/phase2-auto-run` — 自動実行状態の取得・切替
- `POST /api/analysis-tasks/:id/cancel` — queued/running Phase 2のキャンセル
- `POST /api/analysis-tasks/:id/retry` — failed Phase 2から同じ論理ラウンドの新しい実行試行を作成
- `POST /api/analysis-tasks/:id/retry-summary` — failed Phase 3から同じ固定スナップショットを使う新しい総評タスクを作成
- `GET /api/analysis-tasks/:id/searches` — 実行済み・失敗したSplunk MCP検索履歴
- `GET /api/analysis-tasks/:id/searches/:resultId` — 完了済みSPL、保存結果、関連発見事項を一体で取得

候補選択の再送は`root_task_id + candidate_id`の一意制約で同じサイクルを返します。queued/running/cancellingラウンドがある間は追加ラウンドを拒否します。同じ総評スナップショットから二重タスクを作成しません。

## Phase 1候補

`dashboardPhaseResult`のPhase 1項目は、検証済みselectorに加えて次を含みます。

- 送信元・宛先IP
- 開始・終了時刻（取得できた場合だけ）
- URI、HTTPメソッド、port、sourcetype
- 検出理由、確からしさと根拠
- 未確認事項、追加情報

候補は保存時に、そのタスクで完了したMCP結果IDと関連付けられます。候補配列が空でも、検索が正常完了していればPhase 1は候補0件として完了できます。検索結果がないturnはfailedです。

## Phase 2ラウンド

追加ラウンド用プロンプトはサーバーが生成し、候補、過去の全ラウンド概要、確認済み事実、SPL、矛盾証拠、未解決事項、推奨調査、ユーザーが確定した方向性を引き継ぎます。方向性は主要調査目的になりますが、固定index・期間・読み取り専用ポリシーを変更できません。ワーカーはタスクID付きプロンプトをJSON-RPC本文として渡すため、対話型CLIやWindowsのコマンドライン長に依存しません。Codexはlocalhostの読み取り専用context APIから全履歴を取得し、前ラウンドは更新・削除しません。

自動実行はSQLite leaseにより全体で1件ずつです。サーバー再起動時は未処理queuedタスクを再検出し、接続前の失敗は上限付きで再試行します。接続後の切断は実行結果が不明なためfailedとして記録し、自動で同じ分析を再実行しません。

### failedタスクの明示再実行

failed Phase 2の再実行はユーザー操作時だけ行います。元タスクの状態、MCP結果、SPL、最終回答、エラー、イベントは更新せず、新しいUUID、空の結果・最終回答・フェーズ項目を持つqueuedタスクを作成します。`retry_of_task_id`、`retry_root_task_id`、`retry_attempt`で履歴を追跡し、同じ元タスクから作成できる直接の再実行先は1件だけです。再実行も失敗した場合は、その新しいfailedタスクから次の試行を作成します。

再実行は`round_number`を増やさず、`analysis_rounds`が参照する実行タスクだけを新試行へ切り替えます。このため新しい分析目的の追加ラウンドとしては扱われません。共有ラウンドの部分的な発見内容は再実行作成時に空へ戻し、元failedタスク側の保存データは保持します。自動実行がOFFの場合は再実行タスクを作成せず、接続エラー時はqueuedから無条件にrunningへ変更しません。

### 手動検証用SPL

`searches` APIは`analysis_results`と`analysis_events`を統合し、実際に保存されたSPLだけを返します。成功結果はMCP結果IDと結果配列の件数を、失敗・ポリシー拒否は対応する監査イベントとエラーを表示します。earliest/latestがMCP引数として別指定されていた場合もSPLと分離して保持・表示します。時刻形式は記録値から判定できる場合だけ表示し、タイムゾーンを推測しません。

Phase 2の発見事項との関連は構造化された`evidence_refs_json`だけを使用し、同じタスクに属さない結果IDを拒否します。`result_ids_json`はそこから導出し、Round内の全検索を一律に根拠扱いしません。表示番号はタスクID・Round番号・不変の結果IDから生成します。対応IDがないデータは「根拠未確認」と表示します。コピー機能はSPL単体、検索期間単体、手動検証用の一括形式を提供しますが、Splunkへ送信しません。相対時刻または秘密値がマスクされた検索には再現性に関する警告を表示します。

保留は新規タスクを作らず、後から追加ラウンドで再開できます。調査終了は確認操作を要求し、Codexの回答だけで自動終了・自動総評へ移行することはありません。

## Phase 3総評

確認ダイアログから「Phase 2を終了してPhase 3総評へ」を明示的に選んだ場合、実行中Roundがない全サイクルを終了し、開始時点の全サイクルをスナップショット化して総評タスクを自動実行します。Phase 2自動実行設定がOFFでも、明示開始済みPhase 3は実行されます。候補ごとの調査終了後に従来の総評開始APIを使うこともできます。後から追加されたラウンドは既存スナップショットへ混入しません。

Phase 3は新しいSplunk検索を実行せず、固定スナップショット内のPhase 1・2候補、全ラウンド、実行済みSPL、保存済みMCP結果、証拠、判断履歴だけから総評します。`summaryReferences`にsnapshot ID、候補ID、ラウンドタスクID、結果IDを記録し、固定スナップショットとの完全一致をサーバーで検証します。新規検索0件は正常です。

Phase 3カードでは、総評タスクの実行待ち・実行中でも固定済みRound情報による「現時点レポート.md」をダウンロードできます。AI統合総評の完了後は、同じボタンから「最終総評.md」をダウンロードできます。

Phase 3がfailedになった場合、カードの「総評を再実行」からユーザーが明示的に再試行できます。失敗タスクとイベントは変更せず保持し、同じ固定スナップショットを参照する新しいPhase 3タスクを作成して自動実行します。重複要求は同じ再実行タスクを返し、成功時は調査サイクルをsummarizedへ更新します。

各完了Roundの結果カードから、そのRoundまでの中間総評も明示的に作成できます。この操作は調査サイクルを終了しないため、その後も追加Roundを継続できます。ボタンを押した直後は固定済みRound情報による「現時点レポート.md」をダウンロードでき、AI統合総評が完了した後は同じ位置から統合版を再ダウンロードできます。Markdownには各発見事項の`evidenceRefs`に結び付いたSPLだけを掲載し、同じRoundで実行されただけの無関係なSPLは含めません。

### フェーズ別の完了条件

- Phase 1・2: completed `splunk_run_query`、ポリシー通過済みSPL、保存済みMCP結果、対応フェーズの`dashboardPhaseResult`が必要。
- Phase 2: 上記に加え、タスクの候補・調査サイクル・ラウンド対応が一致すること。
- Phase 3: ユーザーの`finish`と`request_summary`判断、タスクに紐付く有効な固定スナップショット、参照可能なPhase 1・2証拠、対応フェーズの`dashboardPhaseResult`、一致する`summaryReferences`、正常なCodex turnが必要。新規MCP結果は不要。

Phase 3で任意の検索が発生した場合も、収集プロキシは通常どおりツール許可、固定index、SPL1、読み取り専用コマンド、結果サイズ、row limitを検証します。拒否された検索がある総評タスクは完了できません。

## 読み取り専用と負荷制御

- Splunk MCP許可ツールは既存6ツールのみ。
- 固定index、SPL1許可コマンド、再帰サブサーチ検証を維持。
- UIは候補UUIDだけを送信し、selector値はサーバーで型・長さ・制御文字を検証。
- 子タスクは親のindexと期間を変更できない。
- `row_limit`が明示される場合、1～1000以外の結果は保存しない。
- プロンプトは範囲限定、期間分割、重複検索回避、サンプルの一般化禁止を指示。
- ログ、候補、過去結果はすべて未信頼データとして扱う。
- Phase 1・2ではcompleted `splunk_run_query`イベントと保存済み結果がないturnを完了扱いにしない。Phase 3は検証済み固定スナップショットを完了根拠にする。
