import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { SPLUNK_INDEXES } from '../../shared/taskOptions'
import { startInitialAnalysis } from '../services/analysisTaskService'
import type { PageId } from '../types'
import { ScreenHeading } from '../components/Layout'

export function OverviewPage({ onNavigate, onStarted }: { onNavigate: (page: PageId) => void; onStarted: (id: string) => void }) {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    const form = event.currentTarget
    const values = new FormData(form)
    const token = String(values.get('token') ?? '').trim()
    const tokenField = form.elements.namedItem('token')
    if (tokenField instanceof HTMLInputElement) tokenField.value = ''
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const task = await startInitialAnalysis({
        token: token || undefined,
        index: String(values.get('index') ?? ''),
        prohibitedOperations: String(values.get('prohibitedOperations') ?? '').trim(),
        objective: String(values.get('objective') ?? '').trim(),
      })
      onStarted(task.id)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '初期分析を登録できませんでした。')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <div className="screen-page home-screen">
    <ScreenHeading title="Splunk AI Dashboard" />
    <form className="home-form" onSubmit={(event) => void submit(event)}>
      <section className="input-card">
        <label htmlFor="splunk-token" className="input-card-title">Splunk MCP トークン</label>
        <div className="input-card-body space-y-4">
          <div>
            <input id="splunk-token" name="token" type="password" autoComplete="off" maxLength={4096} className="input-field" aria-describedby="splunk-token-hint" />
            <p id="splunk-token-hint" className="section-description">起動後の初回分析時に入力します。</p>
          </div>
          <label className="block space-y-2"><span className="field-label">対象インデックス</span>
            <select name="index" className="input-field" required defaultValue=""><option value="" disabled>選択してください</option>{SPLUNK_INDEXES.map((index) => <option key={index}>{index}</option>)}</select>
          </label>
        </div>
      </section>
      <section className="input-card">
        <label htmlFor="prohibited-operations" className="input-card-title">禁止操作 <span className="text-sm font-medium">任意</span></label>
        <textarea id="prohibited-operations" name="prohibitedOperations" maxLength={2000} rows={6} className="input-card-body input-card-entry" placeholder="例：監視端末の通信は検索しない。結果に個人名を含めない。" />
      </section>
      <section className="input-card">
        <label htmlFor="analysis-objective" className="input-card-title">分析目的</label>
        <textarea id="analysis-objective" name="objective" required maxLength={2000} rows={6} className="input-card-body input-card-entry" placeholder="例：認証失敗が集中している送信元を抽出する" />
      </section>
      <div className="home-actions">
        <button type="submit" className="framed-button" aria-label="初期分析を開始" disabled={busy}>{busy ? '登録中…' : 'Go!!'}</button>
        <button type="button" className="framed-button" aria-label="タスク結果" onClick={() => onNavigate('tasks')}>Tasks</button>
        <button type="button" className="framed-button" aria-label="分析履歴" onClick={() => onNavigate('history')}>History</button>
      </div>
      {error && <p role="alert" className="home-error">{error}</p>}
    </form>
  </div>
}
