# Codex App Server自動収集

## 0.166.0で確認した仕様

- ローカル実機の`codex-cli 0.166.0`で`app-server --listen`が`stdio://`、`unix://`、`ws://IP:PORT`を受け付けることを確認しました。
- `codex --remote ws://127.0.0.1:4500`でTUIをApp Serverへ接続できます。`--remote`はApp Server側ではなくTUI側のオプションです。
- WebSocket transportは実験的です。App Serverはlocalhostの`/readyz`と`/healthz`も提供します。
- 接続後はJSON-RPCで`initialize`、`initialized`、`thread/start`、`turn/start`を使用し、`thread/*`、`turn/*`、`item/*`通知を受信します。
- `mcpToolCall` itemには`server`、`tool`、`status`、`arguments`、`result`、`error`、`durationMs`が含まれます。

公式仕様: https://developers.openai.com/codex/app-server

App Serverのイベントは、その接続が開始または購読したthreadへ送られます。管理APIが別接続でTUIの全イベントを無条件に傍受する仕様ではないため、このリポジトリではTUIとApp Serverの間に透過中継を置き、同じフレームを正規化します。

## 構成

```text
Phase 2・3自動ワーカー / PowerShell Codex TUI
  -> ws://127.0.0.1:4500  Node.jsイベント中継・検証・保存
  -> ws://127.0.0.1:4501  Codex App Server 0.166.0
  -> Splunk MCP (既存設定を再利用)

Node.js -> SQLite -> REST/SSE -> React
```

Node.jsはクライアントとApp ServerのJSON-RPC WebSocketを透過的に転送し、同じフレームから必要なイベントだけを正規化します。Phase 2・3自動ワーカーは`initialize`/`initialized`、`thread/start`、`turn/start`を実行し、`approvalPolicy=never`と`read-only` sandboxを指定します。App Serverから対話承認要求を受けた場合は無人実行を失敗扱いにし、暗黙に承認しません。

## 起動順序

通常は1つのPowerShellで起動します。`SPLUNK_MCP_TOKEN`は必ずこのPowerShellに設定し、値をコマンド引数やログへ出力しないでください。

```powershell
# App Server、Node.js収集・API・Phase 2・3ワーカー、React
npm run dev
```

Phase 1とトラブルシューティングの手動接続は別PowerShellで`npm run codex:connect`を実行します。明示開始済みのPhase 3はバックエンドが自動実行します。App Serverを別管理する場合は、`npm run codex:app-server`と`npm run dev:dashboard`を使用します。

`scripts/start-codex-app-server.ps1`は`config.toml`を書き換えず、Splunkの6個の読み取り専用ツール許可を`-c`でそのプロセスにだけ適用します。

任意設定:

- `CODEX_APP_SERVER_URL`: 既定`ws://127.0.0.1:4501`
- `CODEX_COLLECTOR_PORT`: 既定`4500`
- `CODEX_COLLECTOR_ENABLED=false`: 自動収集の無効化
- `PHASE2_AUTO_RUN_ENABLED=false`: Phase 2自動実行の初期値をOFFにする

自動ワーカーはSQLiteのleaseを使い、Phase 3を優先して対象タスクを1件ずつ取得します。Phase 2は自動実行設定がONの場合だけ、明示開始済みPhase 3は設定にかかわらず対象です。状態は`queued → running → completed / failed`（Phase 2のキャンセル要求中は`cancelling`）で、接続前の失敗は1秒、5秒、15秒後に最大3回再接続します。WebプロジェクトのPhase 2は上限に達すると`failed`になり、ラウンド画面またはHistoryから再実行できます。共通DBのPhase 2とPhase 3は手動実行用に`queued`に残ります。接続失敗の理由はイベントと`dispatch_error`へ保存します。

Webでトークンを設定すると、ワーカーはCodexのSplunk MCP設定から接続方式を確認します。HTTP方式は`SPLUNK_MCP_TOKEN`をBearer認証に使用します。標準入出力方式でこの環境変数を使う場合は、Splunk MCP側の`env_vars`に`SPLUNK_MCP_TOKEN`を指定します。

WebワーカーはPhase 1・2の`turn/start`前に、対象スレッドの`mcpServerStatus/list`でSplunk MCPの準備完了と`splunk_run_query`の公開を確認します。接続やツール一覧の取得に失敗した場合は、分析ターンを開始せずに接続失敗として記録します。

既存プロジェクトのTask画面でトークンを設定または更新すると、一時スレッドで接続と`splunk_run_query`の公開を確認します。確認に失敗した場合は、それまでの接続設定を保持します。

`dashboardPhaseResult`、完了済み`Splunk/splunk_run_query`イベント、読み取り専用SPL、保存済みMCP結果の検証がすべて成功するまで、turnが成功してもタスクをcompletedにしません。

構造化結果を保存できない場合は、Collectorが`collector/phase-output`イベントへ失敗段階を記録します。`missing_dashboard_result`、`json_parse`、`schema_validation`、`evidence_validation`、`completion_prerequisite`、`sqlite_save_verification`、`sqlite_exception`、`output_truncated`を区別し、スキーマエラーでは可能な限り`dashboardPhaseResult...`のJSONパスも保存します。turn自体がcompletedでも、この診断イベントがある場合はその具体的な理由をタスクのerrorへ引き継ぎます。

App Serverと収集ポートは必ずループバックにbindします。WebSocket転送はCodex 0.166.0で実験的機能です。

## 取得データ

| 情報 | 取得元 | 取得条件 |
| --- | --- | --- |
| セッション開始・Session/Thread ID | `thread/start` response, `thread/started` | 最初のturnへ`session_started`として記録 |
| Turn ID・開始・完了状態 | `turn/started`, `turn/completed` | 取得可能 |
| 分析指示 | `turn/start`, `userMessage` | テキスト入力のみ保存 |
| MCPツール名・状態 | `mcpToolCall` | `server=splunk`かつ許可ツールだけ保存 |
| SPL | `mcpToolCall.arguments` | `query`/`spl`/`search`等に含まれる場合 |
| 検索期間 | `mcpToolCall.arguments` | earliest/latestが引数にある場合のみ |
| 検索結果 | completed `mcpToolCall.result` | `splunk_run_query`かつSPL安全性検証成功時のみ |
| 分析中メッセージ | completed `agentMessage` | commentary/partial/finalをイベント化 |
| 最終回答 | `agentMessage.phase=final_answer` | 別フィールドに保存 |
| 失敗・中断 | `turn/completed` | failed/interruptedを分離 |

取得しないもの:

- raw reasoning本文
- `agentMessage` deltaの逐次本文（完了itemを保存し、turnのrunning状態は即時表示）
- command outputとファイル変更内容
- ツール引数に存在しないSPLや検索期間の推測値
- 認証トークン、Authorizationヘッダー、Cookie、Password

`item/started`と`item/completed`は別のライフサイクルイベントとして保存します。同一イベントの再送は`external_event_id`、検索結果の再送は`source_item_id`の一意制約で除外します。

ダッシュボードの実行済みSPL表示は、成功した`analysis_results`と、成功・失敗・ポリシー拒否を含む`mcpToolCall`監査イベントを`turn_id + item_id`で対応付けます。SPL、earliest/latest、結果ID、結果件数は保存された値だけを表示します。画面とコピーAPIの返却時にも既知の秘密値を再マスクし、マスクされた検索には再現性警告を付けます。

## 接続実証

0.166.0で次を確認できます。

```powershell
npm run codex:app-server
Invoke-WebRequest http://127.0.0.1:4501/readyz
```

別PowerShellで`npm run dev:server`を起動すると、`ws://127.0.0.1:4500`への`initialize`が中継され、`GET /api/health`の`codexCollector`と`phase2AutoRunner`に接続状態が反映されます。自動実行テストは一時SQLiteと疑似App Serverを使用し、実モデルturnや実Splunk検索を行いません。
