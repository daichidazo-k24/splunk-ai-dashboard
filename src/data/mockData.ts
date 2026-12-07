import type {
  AnalysisTask,
  AttackCandidate,
  HistoryItem,
  TechniqueStat,
  TimeSeriesPoint,
} from '../types'

export const mockTasks: AnalysisTask[] = [
  {
    id: 'TSK-1048',
    instruction: '過去24時間のWebアクセスから攻撃の可能性があるリクエストを調査',
    index: 'web_access',
    period: '過去24時間',
    status: 'running',
    progress: 64,
    createdAt: '2026-11-02 14:18',
    findings: 3,
    events: [
      { id: 'e1', time: '14:18:04', type: 'system', title: 'モックタスク開始', detail: 'サンプルデータによる画面デモを開始しました。外部処理は実行していません。' },
      { id: 'e2', time: '14:18:07', type: 'tool', title: 'splunk.search（デモ）', detail: 'index=web_access earliest=-24h | stats count by src_ip, status' },
      { id: 'e3', time: '14:18:12', type: 'analysis', title: 'パターン照合', detail: 'SQLi / XSS / Path Traversal のサンプルルールを照合中です。' },
    ],
  },
  {
    id: 'TSK-1047',
    instruction: '認証失敗が急増した送信元IPを特定',
    index: 'auth_logs',
    period: '過去6時間',
    status: 'completed',
    progress: 100,
    createdAt: '2026-11-02 12:42',
    completedAt: '2026-11-02 12:44',
    findings: 2,
    duration: '1分42秒',
    events: [
      { id: 'e4', time: '12:42:11', type: 'system', title: 'サンプル分析開始', detail: 'auth_logs を対象にデモ分析を開始しました。' },
      { id: 'e5', time: '12:42:18', type: 'tool', title: 'SPL生成（デモ）', detail: 'index=auth_logs action=failure | stats count by src_ip | where count > 20' },
      { id: 'e6', time: '12:44:03', type: 'analysis', title: 'サンプル分析完了', detail: '攻撃候補 2件をサンプル結果として記録しました。' },
    ],
  },
  {
    id: 'TSK-1046',
    instruction: '管理画面への不審なアクセスを確認',
    index: 'web_access',
    period: '過去7日間',
    status: 'failed',
    progress: 28,
    createdAt: '2026-11-02 10:05',
    findings: 0,
    duration: '32秒',
    events: [
      { id: 'e7', time: '10:05:32', type: 'system', title: 'サンプル分析開始', detail: 'デモタスクを開始しました。' },
      { id: 'e8', time: '10:06:04', type: 'error', title: '接続エラー（デモ）', detail: 'Splunk MCP 未接続のため、実データは取得されていません。' },
    ],
  },
  {
    id: 'TSK-1045',
    instruction: 'エラー応答と直前の不審なペイロードを相関分析',
    index: 'web_access',
    period: '過去48時間',
    status: 'completed',
    progress: 100,
    createdAt: '2026-11-01 17:26',
    completedAt: '2026-11-01 17:30',
    findings: 4,
    duration: '3分51秒',
    events: [],
  },
  {
    id: 'TSK-1044',
    instruction: '深夜帯の大量リクエストを調査',
    index: 'proxy_logs',
    period: '過去30日間',
    status: 'queued',
    progress: 0,
    createdAt: '2026-11-01 15:02',
    findings: 0,
    events: [],
  },
]

export const mockAttacks: AttackCandidate[] = [
  {
    id: 'ATK-2841', technique: 'SQL Injection', sourceIp: '203.0.113.42', httpStatus: 500,
    timestamp: '2026-11-02 13:47:21', endpoint: '/api/orders?id=1%27+OR+1%3D1--', method: 'GET', severity: 'critical',
    verdict: 'confirmed', investigationStatus: 'action-required', payload: "id=1' OR 1=1--",
    spl: 'index=web_access (uri_query="*OR*1=1*" OR uri_query="*UNION*SELECT*") | table _time, src_ip, method, uri, status, bytes',
    evidence: ['SQL構文を含む入力の直後にDB構文エラーが発生', '同一セッションで通常時の12倍のレスポンスサイズを観測', 'WAFルール 942100 とアプリケーションログの双方で一致'],
    decision: '複数の独立した証拠が一致したため、攻撃成功の可能性が高いと判断。HTTP 500は補助情報としてのみ使用。',
  },
  {
    id: 'ATK-2840', technique: 'Cross-Site Scripting', sourceIp: '198.51.100.18', httpStatus: 200,
    timestamp: '2026-11-02 12:31:06', endpoint: '/search?q=%3Cscript%3Ealert(1)%3C/script%3E', method: 'GET', severity: 'high',
    verdict: 'suspicious', investigationStatus: 'investigating', payload: '<script>alert(1)</script>',
    spl: 'index=web_access uri_query="*%3Cscript%3E*" | transaction session_id maxspan=5m | table _time, src_ip, uri, status, referer',
    evidence: ['XSSペイロードに一致', 'HTTP 200を確認', 'ブラウザ実行・DOM反映の証跡は未確認'],
    decision: 'HTTP 200だけでは実行成功を示さないため「要調査」。レスポンス本文とCSPレポートの確認が必要。',
  },
  {
    id: 'ATK-2839', technique: 'Path Traversal', sourceIp: '192.0.2.77', httpStatus: 403,
    timestamp: '2026-11-02 11:58:44', endpoint: '/download?file=../../../../etc/passwd', method: 'GET', severity: 'medium',
    verdict: 'not-confirmed', investigationStatus: 'resolved', payload: 'file=../../../../etc/passwd',
    spl: 'index=web_access uri_query="*../*" | stats count values(status) values(uri) by src_ip',
    evidence: ['Traversalパターンに一致', 'WAFがHTTP 403で遮断', 'ファイル読み取りを示す後続イベントなし'],
    decision: '試行は確認したが防御で遮断されており、成功は確認されていない。',
  },
  {
    id: 'ATK-2838', technique: 'Brute Force', sourceIp: '203.0.113.91', httpStatus: 401,
    timestamp: '2026-11-02 10:22:19', endpoint: '/auth/login', method: 'POST', severity: 'high',
    verdict: 'suspicious', investigationStatus: 'unreviewed', payload: '87 login attempts / 5 min',
    spl: 'index=auth_logs action=failure | bin _time span=5m | stats count dc(user) by _time, src_ip | where count >= 50',
    evidence: ['5分間に87回の認証失敗', '14アカウントへの分散試行', '認証成功イベントとの相関は未確認'],
    decision: 'ブルートフォース試行の可能性が高い。成功判定には後続の認証成功と端末情報の確認が必要。',
  },
  {
    id: 'ATK-2837', technique: 'Command Injection', sourceIp: '198.51.100.64', httpStatus: 502,
    timestamp: '2026-11-01 23:16:52', endpoint: '/tools/ping?host=127.0.0.1;id', method: 'GET', severity: 'critical',
    verdict: 'confirmed', investigationStatus: 'action-required', payload: 'host=127.0.0.1;id',
    spl: 'index=web_access uri_query="*%3Bid*" OR uri_query="*;id*" | join request_id [search index=app_logs "uid="]',
    evidence: ['シェルメタ文字を含む入力を確認', '同一request_idのアプリログに「uid=1001」を確認', '通常処理にない子プロセス起動をEDRが記録'],
    decision: 'コマンド出力とプロセス実行証跡が一致したため、成功と判断。',
  },
]

export const mockHistory: HistoryItem[] = [
  { id: 'HST-881', analyzedAt: '2026-11-02 12:44', instruction: '認証失敗が急増した送信元IPを特定', spl: 'index=auth_logs action=failure | stats count by src_ip | where count > 20', result: '2件の攻撃候補。成功判定には追加調査が必要。', findings: 2, status: 'investigating', duration: '1分42秒' },
  { id: 'HST-880', analyzedAt: '2026-11-01 17:30', instruction: 'エラー応答と直前の不審なペイロードを相関分析', spl: 'index=web_access status>=500 | transaction session_id maxspan=10m', result: '4件を検出し、うち1件で複数証拠が一致。', findings: 4, status: 'action-required', duration: '3分51秒' },
  { id: 'HST-879', analyzedAt: '2026-10-31 09:18', instruction: 'WAF遮断イベントの傾向を確認', spl: 'index=waf action=blocked | timechart span=1h count by rule_id', result: '遮断 128件。攻撃成功を示す証拠なし。', findings: 3, status: 'resolved', duration: '2分08秒' },
  { id: 'HST-878', analyzedAt: '2026-10-30 16:02', instruction: '管理者アカウントの異常ログインを調査', spl: 'index=auth_logs user_role=admin | iplocation src_ip | rare country', result: '通常と異なる地域からのログイン候補1件。', findings: 1, status: 'unreviewed', duration: '1分19秒' },
  { id: 'HST-877', analyzedAt: '2026-10-29 11:36', instruction: 'XSS文字列を含むアクセスを抽出', spl: 'index=web_access uri_query="*script*" | table _time src_ip uri status', result: 'HTTP 200の2件を検出。実行証跡は未確認。', findings: 2, status: 'investigating', duration: '48秒' },
]

export const mockAttackTimeline: TimeSeriesPoint[] = [
  { time: '00:00', candidates: 3, confirmed: 0 }, { time: '03:00', candidates: 5, confirmed: 1 },
  { time: '06:00', candidates: 4, confirmed: 0 }, { time: '09:00', candidates: 9, confirmed: 2 },
  { time: '12:00', candidates: 14, confirmed: 3 }, { time: '15:00', candidates: 10, confirmed: 2 },
  { time: '18:00', candidates: 12, confirmed: 2 }, { time: '21:00', candidates: 7, confirmed: 1 },
]

export const mockTechniqueStats: TechniqueStat[] = [
  { name: 'SQLi', count: 12, color: '#38bdf8' }, { name: 'XSS', count: 8, color: '#34d399' },
  { name: 'Brute Force', count: 6, color: '#a78bfa' }, { name: 'Traversal', count: 4, color: '#f59e0b' },
  { name: 'Command', count: 3, color: '#fb7185' },
]
