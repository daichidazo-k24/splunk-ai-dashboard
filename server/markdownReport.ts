import type { AnalysisResultRecord, AnalysisTaskRecord, PhaseItemRecord, SplunkSearchExecutionRecord, SummarySnapshotRecord } from './analysisTypes.js'

type SnapshotResult = { id?: number; spl?: string; earliestTime?: string; latestTime?: string; evidence?: string }
type SnapshotFinding = { title?: string; overview?: string; facts?: string[]; inferences?: string[]; unverified?: string[]; evidenceRefs?: Array<{ resultId?: number; relationship?: string; note?: string; verificationGroup?: string; requiredForConclusion?: boolean; effect?: string }> }
type SnapshotRound = { roundNumber?: number; purpose?: string; direction?: string; newFindings?: string[]; resolvedQuestions?: string[]; unresolved?: string[]; task?: { summary?: string; facts?: string[]; inferences?: string[]; unverified?: string[]; findings?: SnapshotFinding[]; results?: SnapshotResult[] } }
type SnapshotCycle = { candidate?: { title?: string; overview?: string }; rounds?: SnapshotRound[] }
type SnapshotPayload = { scope?: { type?: string; throughRoundNumber?: number }; rootTask?: { index?: string; period?: string; summary?: string }; cycles?: SnapshotCycle[] }

function bullets(values: string[] | undefined, empty = 'なし'): string {
  return values?.length ? values.map((value) => `- ${value}`).join('\n') : `- ${empty}`
}

function codeFence(value: string, language = 'spl'): string {
  const length = (value.match(/`+/g) ?? []).reduce((minimum, run) => Math.max(minimum, run.length + 1), 3)
  const fence = '`'.repeat(length)
  return `\n${fence}${language}\n${value}\n${fence}\n`
}

export function buildMarkdownTask({ task, findings, searches, results }: {
  task: AnalysisTaskRecord
  findings: PhaseItemRecord[]
  searches: SplunkSearchExecutionRecord[]
  results: AnalysisResultRecord[]
}): string {
  const status = { completed: '完了', queued: '待機中', running: '実行中', failed: '失敗', cancelling: 'キャンセル中', cancelled: 'キャンセル済み' }
  const priority = { high: '高', medium: '中', low: '低' }
  const lines = [
    `# ${task.title}`, '',
    `- 状態: ${status[task.status]}`,
    `- タスク ID: ${task.id}`,
    `- フェーズ: Phase ${task.phase}${task.roundNumber ? ` / Round ${task.roundNumber}` : ''}`,
    `- 対象インデックス: ${task.index}`,
    `- 対象期間: ${task.period}`,
    `- 更新日時: ${task.updatedAt}`, '',
    '## 結果の概要', '', task.phaseSummary ?? task.finalAnswer ?? '結果の概要はまだありません。', '',
  ]
  const error = task.error ?? task.dispatchError
  if (error) lines.push('## エラー情報', '', error, '')
  lines.push('## 確認済みの事実', '', bullets(task.phaseFacts), '', '## 推論', '', bullets(task.phaseInferences), '', '## 未確認事項', '', bullets(task.phaseUnverified), '')

  lines.push('## 分析項目', '')
  if (!findings.length) lines.push('記録なし', '')
  for (const finding of findings) {
    lines.push(`### ${finding.title}`, '', finding.overview, '', `- 優先度: ${priority[finding.recommendation]}`, `- 判断根拠: ${finding.evidence.join(' / ') || '記録なし'}`, '')
    lines.push('**事実**', '', bullets(finding.facts), '', '**推論**', '', bullets(finding.inferences), '', '**未確認**', '', bullets(finding.unverified), '')
  }

  lines.push('## 使用した SPL', '')
  if (!searches.length) lines.push('記録なし', '')
  for (const search of searches) {
    const searchStatus = search.status === 'completed' ? '成功' : search.status === 'failed' ? '失敗' : '実行中'
    lines.push(`### ${search.splNumber} · ${searchStatus}`, '',
      `- 検索期間: ${search.earliestTime ?? '記録なし'} ～ ${search.latestTime ?? '記録なし'}`,
      `- 保存結果 ID: ${search.resultId ?? 'なし'}`, '')
    if (search.spl) lines.push(codeFence(search.spl))
    if (search.error) lines.push(search.error, '')
  }

  if (results.length) lines.push('## 保存済み検索結果', '')
  for (const result of results) {
    lines.push(`### MCP 結果 #${result.id}`, '', result.summary ?? '', result.evidence, '', codeFence(JSON.stringify(result.result, null, 2) ?? 'null', 'json'))
  }
  return lines.join('\n')
}

export function buildMarkdownSummary(task: AnalysisTaskRecord, snapshot: SummarySnapshotRecord): string {
  const payload = snapshot.payload as SnapshotPayload
  const lines: string[] = [
    `# ${task.title}`,
    '',
    `- 対象インデックス: ${payload.rootTask?.index ?? task.index}`,
    `- 対象期間: ${payload.rootTask?.period ?? task.period}`,
    `- スナップショットID: ${snapshot.id}`,
    `- 作成日時: ${task.completedAt ?? task.updatedAt}`,
    `- 範囲: ${payload.scope?.type === 'round_checkpoint' ? `Round ${payload.scope.throughRoundNumber ?? '不明'}までの中間総評` : '調査完了時点の最終総評'}`,
    '',
    '## 総合評価',
    '',
    task.phaseSummary ?? `AIによる統合総評は${task.status === 'queued' ? '実行待ち' : task.status === 'running' ? '作成中' : '未完了'}です。以下には、ボタンを押した時点で固定した各Roundの構造化結果と判断根拠を収録しています。`,
    '',
    '### 確認済みの事実', '', bullets(task.phaseFacts), '',
    '### 推論', '', bullets(task.phaseInferences), '',
    '### 未確認事項', '', bullets(task.phaseUnverified), '',
  ]

  for (const cycle of payload.cycles ?? []) {
    lines.push('## 調査対象', '', `**${cycle.candidate?.title ?? '名称未取得'}**`, '', cycle.candidate?.overview ?? '', '')
    for (const round of cycle.rounds ?? []) {
      lines.push(`## Round ${round.roundNumber ?? '不明'}`, '', `- 分析目的: ${round.purpose ?? '記録なし'}`, `- ユーザー指定の方向性: ${round.direction ?? round.purpose ?? '記録なし'}`, '', '### このRoundで新たに判明したこと', '', bullets(round.newFindings), '', '### 解消した疑問', '', bullets(round.resolvedQuestions), '', '### 未解決事項', '', bullets(round.unresolved), '', '### Round総評', '', round.task?.summary ?? '記録なし', '')
      const resultMap = new Map((round.task?.results ?? []).filter((result): result is SnapshotResult & { id: number } => typeof result.id === 'number').map((result) => [result.id, result]))
      lines.push('### 発見事項と判断根拠', '')
      for (const finding of round.task?.findings ?? []) {
        lines.push(`#### ${finding.title ?? '名称未取得'}`, '', finding.overview ?? '', '', '**事実**', '', bullets(finding.facts), '', '**推論**', '', bullets(finding.inferences), '', '**未確認**', '', bullets(finding.unverified), '')
        const references = finding.evidenceRefs ?? []
        if (references.length === 0) { lines.push('**判断につながったSPL**', '', '- 構造化された根拠SPL参照なし', ''); continue }
        lines.push('**判断につながったSPL**', '')
        for (const reference of references) {
          const result = typeof reference.resultId === 'number' ? resultMap.get(reference.resultId) : undefined
          if (!result) { lines.push(`- MCP結果 #${reference.resultId ?? '不明'}: スナップショット内に検証済みSPLなし`, ''); continue }
          const relationship = reference.relationship === 'direct' ? '直接根拠' : reference.requiredForConclusion ? '補助根拠・検証に必須' : '補助根拠'
          lines.push(`##### MCP結果 #${result.id}（${relationship}）`, '', `- 検証根拠セット: ${reference.verificationGroup ?? '記録なし'}`, `- 判断への作用: ${reference.effect ?? '記録なし'}`, `- このSPLで確認できること: ${reference.note ?? result.evidence ?? '記録なし'}`, `- 検索期間: ${result.earliestTime ?? '記録なし'} ～ ${result.latestTime ?? '記録なし'}`, codeFence(result.spl ?? 'SPL記録なし'))
        }
      }
      if ((round.task?.findings ?? []).length === 0) lines.push('- 発見事項なし', '')
    }
  }
  lines.push('---', '', 'このレポートには、各発見事項の構造化された根拠参照に結び付いたSPLだけを掲載しています。同じRoundで実行されても判断根拠に指定されなかったSPLは含みません。', '')
  return lines.join('\n')
}
