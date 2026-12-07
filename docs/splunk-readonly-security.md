# Splunk読み取り専用セキュリティ基準

## アプリケーション許可リスト

Splunk MCP Server 2.1の公式ツール一覧を基準に、既存ログ分析に必要な次の6ツールだけを許可します。

- `splunk_run_query`: 既存イベントの検索、絞り込み、集計
- `splunk_get_indexes`: 閲覧可能な既存インデックス一覧
- `splunk_get_index_info`: 既存インデックスの読み取り専用情報
- `splunk_get_info`: Splunkインスタンス情報
- `splunk_get_metadata`: host/source/sourcetypeメタデータ
- `splunk_get_user_info`: 現在のMCPユーザーのロール・権限確認

ユーザー一覧、KV Store、Knowledge Objects、保存済み検索、アラート、AI Assistant、Observability、Enterprise Security、カスタムツールは、このダッシュボード用途では許可しません。管理APIも許可リスト外のMCPイベントと結果を400で拒否します。

CLIを起動するときは、既存の`~/.codex/config.toml`を変更せず、セッション限定の上書きを使用できます。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/codex-splunk-readonly.ps1
```

この上書きは防御層の1つです。VS Codeを含むすべてのクライアントに対する強制は、Splunk MCP Server 2.1のAccess & GovernanceにあるTool Role PoliciesとSplunkロールで実施します。

## 許可するSPL

管理APIはSPL1だけを受け付け、パイプラインとサブサーチを再帰的に解析します。すべての検索にタスクと一致する固定`index=<name>`が必要です。ワイルドカード、別インデックス、マクロ、バッククォートコメント、セミコロン、SPL2、未解析コマンドは拒否します。

許可コマンドは`server/splunkReadOnlyPolicy.ts`の`ALLOWED_SPL_COMMANDS`が正本です。分類は次の通りです。

- 検索・絞り込み: `search`, `where`, `regex`, `rex`, `fields`, `table`, `dedup`, `sort`, `head`, `tail`, `sample`
- 構造化・変換: `eval`, `fieldformat`, `rename`, `spath`, `xpath`, `xmlkv`, `kv`, `convert`, `fillnull`, `filldown`, `makemv`, `mvcombine`, `mvexpand`, `nomv`
- 集計・時系列: `stats`, `eventstats`, `streamstats`, `timechart`, `chart`, `top`, `rare`, `bin`, `bucket`, `addtotals`, `accum`, `delta`, `autoregress`, `trendline`, `predict`, `cluster`, `geostats`
- 読み取り専用データ参照: `tstats`, `metadata`, `pivot`, `iplocation`, `transaction`
- 検証済みサブサーチ: `join`, `append`, `appendcols`, `multisearch`, `format`, `return`

`delete`, `collect`, `outputlookup`, `sendemail`, `script`, `map`, `rest`, `inputlookup`, `outputcsv`, `savedsearch`, `loadjob`などは許可リストにないため拒否されます。文字列中の単語だけを見る方式ではなく、実際に実行位置へ現れるコマンド単位で判定します。

## Splunk側の最小権限確認

既存アカウントは変更せず、Splunk管理者が読み取り確認を行います。

1. `splunk_get_user_info`を呼び、MCPトークンのユーザー名、割当ロール、継承ロール、capabilitiesを記録します。トークン値自体は記録しません。
2. Splunk Webの「Settings > Users and Authentication > Roles」で対象ロールを開きます。
3. `srchIndexesAllowed`を必要な既存インデックスだけに限定し、`srchIndexesDefault`も同じか空にします。不要な内部インデックスと全インデックスワイルドカードを許可しません。
4. `deleteIndexesAllowed`が空で、`delete_by_keyword` capabilityと`can_delete`継承がないことを確認します。
5. `indexes_edit`, `edit_indexer_cluster`, `edit_ingest_rulesets`, `edit_monitor`, `edit_tcp`, `edit_udp`, `edit_splunktcp`, `edit_token_http`, `input_file`、各`edit_modinput_*`、`admin_all_objects`がないことを確認します。
6. `edit_roles`, `edit_user`, `change_authentication`, `edit_saved_search`, `edit_local_apps`など設定・認証・Knowledge Object変更権限も付けません。
7. MCP Serverの「Access & Governance > Tool Role Policies」で、専用ロールに上記6ツールだけを対応付けます。カスタムツールも無効または未割当とします。
8. 権限継承は加算方式なので、`admin`, `power`, `can_delete`など広いロールをimportしない専用ロール・専用ユーザーを推奨します。

最低限必要なのは、対象インデックスを検索できる`search`、必要な場合の`get_metadata`、および上記読み取り専用MCPツールが参照する読み取り権限です。実際に必要なcapabilityは構成によって異なるため、権限エラーが出た場合も編集権限を一括付与せず、失敗した読み取りエンドポイントに必要な権限だけを追加します。

## 非破壊検証

危険なコマンドを実環境で試してはいけません。

1. `splunk_get_user_info`と`splunk_get_indexes`が成功することを確認します。
2. `splunk_run_query`で`index=example | stats count`を直近24時間に限定して実行します。
3. MCP Server Dashboardと`_audit`の検索監査で、実行ツールと検索だけが記録されていることを確認します。
4. 書き込み系SPL、変更系MCPツール、別インデックス、マクロの拒否は、このリポジトリの単体テストで確認します。
5. SQLiteへ保存した後、Splunkのイベント件数・インデックス設定が変化していないことは、同じ読み取り専用count検索で確認します。

専用ロールやTool Role Policiesへの移行はSplunk管理者の変更作業です。このリポジトリから既存ユーザー、ロール、トークン、MCP設定を変更しません。
