import { ANALYSIS_PHASES, RECOMMENDATION_LEVELS } from './analysisTypes.js'
import { isIP } from 'node:net'
import type { AnalysisPhase, CandidateMetadata, FindingEvidenceReference, InvestigationSuggestion, PhaseOutput, PhaseSelector, RecommendationLevel, RoundAnalysis, SelectionCondition, SummaryReferences } from './analysisTypes.js'

type JsonObject = Record<string, unknown>
export type PhaseResultFailureStage = 'json_parse' | 'missing_dashboard_result' | 'schema_validation'
export interface PhaseResultParseOutcome { value?: PhaseOutput; error?: string; failureStage?: PhaseResultFailureStage; path?: string }
const operators = new Set<SelectionCondition['operator']>(['eq', 'neq', 'contains', 'prefix', 'exists', 'gt', 'gte', 'lt', 'lte'])
const detailKeys = new Set(['assessment', 'communicationTrend', 'anomalyAssessment', 'relatedEvents', 'detailRecommendationReason', 'attackAssessment', 'correlation', 'timeline', 'impact', 'webDefacementRelation', 'recommendedActions'])

function objectValue(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
}

function boundedText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() && value.trim().length <= max ? value.trim() : undefined
}

function textList(value: unknown, maxItems = 50, maxLength = 2_000): string[] | undefined {
  if (!Array.isArray(value) || value.length > maxItems) return undefined
  const output: string[] = []
  for (const item of value) {
    const text = boundedText(item, maxLength)
    if (!text) return undefined
    output.push(text)
  }
  return output
}

function parseSelector(value: unknown): PhaseSelector | undefined {
  const selector = objectValue(value)
  if (!selector || !Array.isArray(selector.conditions) || selector.conditions.length < 1 || selector.conditions.length > 10) return undefined
  const conditions: SelectionCondition[] = []
  for (const raw of selector.conditions) {
    const condition = objectValue(raw)
    const field = boundedText(condition?.field, 100)
    const operator = condition?.operator
    const valueText = condition?.value === undefined ? undefined : boundedText(condition.value, 500)
    if (!field || !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(field) || typeof operator !== 'string' || !operators.has(operator as SelectionCondition['operator']) || (valueText && /[\r\n\0]/.test(valueText))) return undefined
    if (operator !== 'exists' && !valueText) return undefined
    conditions.push({ field, operator: operator as SelectionCondition['operator'], ...(valueText ? { value: valueText } : {}) })
  }
  return { conditions }
}

function parseCandidate(value: unknown): CandidateMetadata | undefined {
  const candidate = objectValue(value)
  if (!candidate) return undefined
  const sourceIps = textList(candidate.sourceIps, 20, 100)
  const destinationIps = textList(candidate.destinationIps, 20, 100)
  const uris = textList(candidate.uris, 30, 2_000)
  const httpMethods = textList(candidate.httpMethods, 20, 30)
  const sourcetypes = textList(candidate.sourcetypes, 30, 200)
  const additionalInformation = textList(candidate.additionalInformation, 30, 2_000)
  const detectionReason = boundedText(candidate.detectionReason, 4_000)
  const confidence = candidate.confidence
  const confidenceReason = boundedText(candidate.confidenceReason, 4_000)
  const startTime = candidate.startTime === null || candidate.startTime === undefined ? undefined : boundedText(candidate.startTime, 100)
  const endTime = candidate.endTime === null || candidate.endTime === undefined ? undefined : boundedText(candidate.endTime, 100)
  if (!sourceIps || !destinationIps || !uris || !httpMethods || !sourcetypes || !additionalInformation || !detectionReason || typeof confidence !== 'string' || !RECOMMENDATION_LEVELS.includes(confidence as RecommendationLevel) || !confidenceReason || (candidate.startTime != null && !startTime) || (candidate.endTime != null && !endTime) || !Array.isArray(candidate.ports)) return undefined
  if ([...sourceIps, ...destinationIps].some((value) => isIP(value) === 0) || [...uris, ...httpMethods, ...sourcetypes].some((value) => /[\r\n\0]/.test(value))) return undefined
  const ports = candidate.ports.map(Number)
  if (ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65_535)) return undefined
  return { sourceIps, destinationIps, startTime, endTime, uris, httpMethods, ports, sourcetypes, detectionReason, confidence: confidence as RecommendationLevel, confidenceReason, additionalInformation }
}

function parseRound(value: unknown): RoundAnalysis | undefined {
  const round = objectValue(value)
  if (!round) return undefined
  const purpose = boundedText(round.purpose, 4_000)
  const direction = round.direction === undefined ? purpose : boundedText(round.direction, 4_000)
  const findings = textList(round.findings)
  const newFindings = round.newFindings === undefined ? findings : textList(round.newFindings)
  const hypotheses = textList(round.hypotheses)
  const contradictions = textList(round.contradictions)
  const resolvedQuestions = round.resolvedQuestions === undefined ? [] : textList(round.resolvedQuestions)
  const unresolved = textList(round.unresolved)
  const recommendedNext = textList(round.recommendedNext)
  const suggestions = round.suggestions === undefined ? [] : parseSuggestions(round.suggestions)
  return purpose && direction && findings && newFindings && hypotheses && contradictions && resolvedQuestions && unresolved && recommendedNext && suggestions
    ? { purpose, direction, newFindings, findings, hypotheses, contradictions, resolvedQuestions, unresolved, recommendedNext, suggestions }
    : undefined
}

function parseEvidenceRefs(value: unknown): FindingEvidenceReference[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) return undefined
  const output: FindingEvidenceReference[] = []
  for (const raw of value) {
    const item = objectValue(raw)
    const resultId = item?.resultId
    const relationship = item?.relationship
    const note = item?.note === undefined ? undefined : boundedText(item.note, 2_000)
    const verificationGroup = item?.verificationGroup === undefined ? undefined : boundedText(item.verificationGroup, 200)
    const requiredForConclusion = item?.requiredForConclusion
    const effect = item?.effect
    if (typeof resultId !== 'number' || !Number.isSafeInteger(resultId) || resultId < 1 || (relationship !== 'direct' && relationship !== 'supporting') || (item?.note !== undefined && !note) || (item?.verificationGroup !== undefined && !verificationGroup) || (requiredForConclusion !== undefined && typeof requiredForConclusion !== 'boolean') || (relationship === 'supporting' && typeof requiredForConclusion !== 'boolean') || (relationship === 'direct' && requiredForConclusion !== undefined) || (effect !== undefined && effect !== 'supports' && effect !== 'contradicts' && effect !== 'limits')) return undefined
    output.push({ resultId, relationship, ...(note ? { note } : {}), ...(verificationGroup ? { verificationGroup } : {}), ...(requiredForConclusion === undefined ? {} : { requiredForConclusion }), ...(effect ? { effect } : {}) })
  }
  return output
}

function parseSuggestions(value: unknown): InvestigationSuggestion[] | undefined {
  if (!Array.isArray(value) || value.length > 10) return undefined
  const output: InvestigationSuggestion[] = []
  for (const raw of value) {
    const item = objectValue(raw)
    const id = boundedText(item?.id, 100)
    const title = boundedText(item?.title, 200)
    const purpose = boundedText(item?.purpose, 2_000)
    const reason = boundedText(item?.reason, 2_000)
    const expectedOutcome = boundedText(item?.expectedOutcome, 2_000)
    const relatedFindingTitles = textList(item?.relatedFindingTitles, 20, 200)
    const resultIds = Array.isArray(item?.resultIds) && item.resultIds.length <= 100 && item.resultIds.every((entry) => typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0) ? item.resultIds as number[] : undefined
    const priority = item?.priority
    const logAvailability = item?.logAvailability
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id) || !title || !purpose || !reason || !expectedOutcome || !relatedFindingTitles || !resultIds || typeof priority !== 'string' || !RECOMMENDATION_LEVELS.includes(priority as RecommendationLevel) || !['available', 'unconfirmed', 'unavailable'].includes(String(logAvailability))) return undefined
    output.push({ id, title, purpose, reason, expectedOutcome, relatedFindingTitles, resultIds, priority: priority as RecommendationLevel, logAvailability: logAvailability as InvestigationSuggestion['logAvailability'] })
  }
  if (new Set(output.map((item) => item.id)).size !== output.length) return undefined
  return output
}

function parseSummaryReferences(value: unknown): SummaryReferences | undefined {
  const references = objectValue(value)
  const snapshotId = boundedText(references?.snapshotId, 100)
  const uuidList = (raw: unknown): string[] | undefined => {
    if (!Array.isArray(raw) || raw.length > 1_000) return undefined
    const values = raw.filter((item): item is string => typeof item === 'string')
    if (values.length !== raw.length || values.some((item) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item)) || new Set(values).size !== values.length) return undefined
    return values
  }
  const candidateIds = uuidList(references?.candidateIds)
  const roundTaskIds = uuidList(references?.roundTaskIds)
  const resultIds = Array.isArray(references?.resultIds) && references.resultIds.length <= 5_000 && references.resultIds.every((item) => typeof item === 'number' && Number.isSafeInteger(item) && item > 0) ? references.resultIds as number[] : undefined
  if (!snapshotId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(snapshotId) || !candidateIds || !roundTaskIds || !resultIds || new Set(resultIds).size !== resultIds.length) return undefined
  return { snapshotId, candidateIds, roundTaskIds, resultIds }
}

function parseDetails(value: unknown): Record<string, string | string[]> | undefined {
  if (value === undefined) return {}
  const details = objectValue(value)
  if (!details || Object.keys(details).some((key) => !detailKeys.has(key))) return undefined
  const output: Record<string, string | string[]> = {}
  for (const [key, raw] of Object.entries(details)) {
    if (typeof raw === 'string') {
      const text = boundedText(raw, 4_000)
      if (!text) return undefined
      output[key] = text
    } else {
      const list = textList(raw, 50, 2_000)
      if (!list) return undefined
      output[key] = list
    }
  }
  return output
}

function jsonCandidates(text: string): string[] {
  const candidates = [text.trim()]
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) if (match[1]) candidates.push(match[1].trim())
  return candidates.reverse()
}

function roundSchemaError(value: unknown): { error: string; path: string } {
  const round = objectValue(value)
  if (!round) return { error: 'roundはオブジェクトである必要があります。', path: 'dashboardPhaseResult.round' }
  const stringFields = ['purpose', 'direction'] as const
  for (const field of stringFields) if (field === 'purpose' || round[field] !== undefined) if (!boundedText(round[field], 4_000)) return { error: `${field}は1〜4000文字の文字列である必要があります。`, path: `dashboardPhaseResult.round.${field}` }
  const listFields = ['newFindings', 'findings', 'hypotheses', 'contradictions', 'resolvedQuestions', 'unresolved', 'recommendedNext'] as const
  for (const field of listFields) if ((field === 'findings' || field === 'hypotheses' || field === 'contradictions' || field === 'unresolved' || field === 'recommendedNext' || round[field] !== undefined) && !textList(round[field])) return { error: `${field}は文字列配列である必要があります。`, path: `dashboardPhaseResult.round.${field}` }
  if (round.suggestions !== undefined) {
    if (!Array.isArray(round.suggestions) || round.suggestions.length > 10) return { error: 'suggestionsは最大10件の配列である必要があります。', path: 'dashboardPhaseResult.round.suggestions' }
    for (let index = 0; index < round.suggestions.length; index += 1) {
      const suggestion = objectValue(round.suggestions[index])
      if (!suggestion) return { error: '調査候補はオブジェクトである必要があります。', path: `dashboardPhaseResult.round.suggestions[${index}]` }
      if (!['available', 'unconfirmed', 'unavailable'].includes(String(suggestion.logAvailability))) return { error: 'logAvailabilityはavailable、unconfirmed、unavailableのいずれかである必要があります。', path: `dashboardPhaseResult.round.suggestions[${index}].logAvailability` }
      if (typeof suggestion.priority !== 'string' || !RECOMMENDATION_LEVELS.includes(suggestion.priority as RecommendationLevel)) return { error: 'priorityはhigh、medium、lowのいずれかである必要があります。', path: `dashboardPhaseResult.round.suggestions[${index}].priority` }
      if (!parseSuggestions([suggestion])) return { error: '調査候補の必須フィールドまたは型が不正です。', path: `dashboardPhaseResult.round.suggestions[${index}]` }
    }
  }
  return { error: 'roundの構造が不正です。', path: 'dashboardPhaseResult.round' }
}

function itemSchemaError(value: unknown, index: number, phase: AnalysisPhase): { error: string; path: string } {
  const base = `dashboardPhaseResult.items[${index}]`
  const item = objectValue(value)
  if (!item) return { error: '発見事項はオブジェクトである必要があります。', path: base }
  const details = objectValue(item.details)
  if (!details) return { error: 'detailsはオブジェクトである必要があります。', path: `${base}.details` }
  const unknownDetail = Object.keys(details).find((key) => !detailKeys.has(key))
  if (unknownDetail) return { error: `detailsに未許可のフィールド「${unknownDetail}」があります。`, path: `${base}.details.${unknownDetail}` }
  for (const [key, raw] of Object.entries(details)) {
    if (typeof raw === 'string') { if (!boundedText(raw, 4_000)) return { error: 'detailsの文字列が空または長すぎます。', path: `${base}.details.${key}` } }
    else if (!textList(raw, 50, 2_000)) return { error: 'detailsの値は文字列または文字列配列である必要があります。', path: `${base}.details.${key}` }
  }
  if (!parseEvidenceRefs(item.evidenceRefs)) return { error: 'evidenceRefsのresultId、relationship、note、verificationGroup、requiredForConclusion、effectが不正です。', path: `${base}.evidenceRefs` }
  if (phase < 3 && !parseSelector(item.selector)) return { error: 'selector.conditionsの形式が不正です。', path: `${base}.selector` }
  return { error: '発見事項の必須フィールド、型、または長さが不正です。', path: base }
}

export function parsePhaseResult(text: string, expectedPhase: AnalysisPhase): PhaseResultParseOutcome {
  if (!text.includes('dashboardPhaseResult')) return { error: 'dashboardPhaseResult JSONが最終回答にありません。', failureStage: 'missing_dashboard_result', path: 'dashboardPhaseResult' }
  let parsed: unknown
  for (const candidate of jsonCandidates(text)) {
    try { parsed = JSON.parse(candidate); break } catch { /* Try the next JSON candidate. */ }
  }
  if (parsed === undefined) return { error: '最終回答から有効なJSONを解析できません。', failureStage: 'json_parse' }
  const root = objectValue(parsed)
  const envelope = objectValue(root?.dashboardPhaseResult)
  if (!envelope) return { error: 'dashboardPhaseResult JSONが最終回答にありません。', failureStage: 'missing_dashboard_result', path: 'dashboardPhaseResult' }
  const phase = envelope.phase
  if (typeof phase !== 'number' || !ANALYSIS_PHASES.includes(phase as AnalysisPhase) || phase !== expectedPhase) return { error: 'phaseがタスクと一致しません。', failureStage: 'schema_validation', path: 'dashboardPhaseResult.phase' }
  const summary = boundedText(envelope.summary, 20_000)
  const facts = textList(envelope.facts)
  const inferences = textList(envelope.inferences)
  const unverified = textList(envelope.unverified)
  const round = phase === 2 ? parseRound(envelope.round) : undefined
  const summaryReferences = phase === 3 ? parseSummaryReferences(envelope.summaryReferences) : undefined
  if (!summary || !facts || !inferences || !unverified || !Array.isArray(envelope.items) || envelope.items.length > 100) return { error: 'フェーズ総評または項目配列が不正です。', failureStage: 'schema_validation', path: 'dashboardPhaseResult' }
  if (phase === 2 && !round) return { ...roundSchemaError(envelope.round), failureStage: 'schema_validation' }
  if (phase === 3 && !summaryReferences) return { error: 'Phase 3にはsummaryReferencesが必要です。', failureStage: 'schema_validation', path: 'dashboardPhaseResult.summaryReferences' }
  const items: PhaseOutput['items'] = []
  for (const raw of envelope.items) {
    const item = objectValue(raw)
    const title = boundedText(item?.title, 200)
    const overview = boundedText(item?.overview, 10_000)
    const evidence = textList(item?.evidence)
    const recommendation = item?.recommendation
    const recommendationReason = boundedText(item?.recommendationReason, 4_000)
    const itemFacts = textList(item?.facts)
    const itemInferences = textList(item?.inferences)
    const itemUnverified = textList(item?.unverified)
    const details = parseDetails(item?.details)
    const candidate = phase === 1 ? parseCandidate(item?.candidate) : item?.candidate === undefined ? undefined : parseCandidate(item.candidate)
    const evidenceRefs = parseEvidenceRefs(item?.evidenceRefs)
    const selector = item?.selector === undefined || phase === 3 ? undefined : parseSelector(item.selector)
    const rawEventCount = item?.eventCount
    const eventCount = rawEventCount === null || rawEventCount === undefined ? undefined : typeof rawEventCount === 'number' ? rawEventCount : Number.NaN
    if (!title || !overview || !evidence || !evidenceRefs || typeof recommendation !== 'string' || !RECOMMENDATION_LEVELS.includes(recommendation as RecommendationLevel) || !recommendationReason || !itemFacts || !itemInferences || !itemUnverified || !details || (phase === 1 && !candidate)) return { ...itemSchemaError(raw, items.length, phase as AnalysisPhase), failureStage: 'schema_validation' }
    if (phase < 3 && !selector) return { error: 'Phase 1/2項目には検証可能なselectorが必要です。', failureStage: 'schema_validation', path: `dashboardPhaseResult.items[${items.length}].selector` }
    if (eventCount !== undefined && (!Number.isInteger(eventCount) || eventCount < 0 || eventCount > Number.MAX_SAFE_INTEGER)) return { error: 'eventCountが不正です。', failureStage: 'schema_validation', path: `dashboardPhaseResult.items[${items.length}].eventCount` }
    items.push({ title, overview, eventCount, evidence, evidenceRefs, recommendation: recommendation as RecommendationLevel, recommendationReason, selector, facts: itemFacts, inferences: itemInferences, unverified: itemUnverified, details, candidate })
  }
  return { value: { phase: phase as AnalysisPhase, summary, facts, inferences, unverified, items, round, summaryReferences } }
}

export function phaseName(phase: AnalysisPhase): string {
  return phase === 1 ? '候補抽出' : phase === 2 ? '反復型詳細分析' : '総評'
}
