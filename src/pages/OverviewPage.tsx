import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { parseSplunkIndexInput, SPLUNK_INDEXES } from '../../shared/taskOptions'
import { createProject, openProject } from '../services/analysisTaskService'
import type { OpenProject } from '../../shared/projects'
import { ScreenHeading } from '../components/Layout'

export function OverviewPage({ onOpened }: { onOpened: (project: OpenProject) => void }) {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [indexSelection, setIndexSelection] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    const form = event.currentTarget
    const values = new FormData(form)
    const token = String(values.get('token') ?? '').trim()
    const index = parseSplunkIndexInput(values.get(indexSelection === 'custom' ? 'customIndex' : 'index'))
    if (!index) {
      setError('対象インデックスを1つ指定してください。例：botsv1c')
      return
    }
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const project = await createProject({
        name: String(values.get('name') ?? '').trim(),
        token,
        index,
        prohibitedOperations: String(values.get('prohibitedOperations') ?? '').trim(),
        objective: String(values.get('objective') ?? '').trim(),
      })
      form.reset()
      setIndexSelection('')
      onOpened(project)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '初期分析を登録できませんでした。')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  async function selectProject() {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const project = await openProject()
      if (project) onOpened(project)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'プロジェクトを開けませんでした。')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <div className="screen-page home-screen">
    <ScreenHeading title="Splunk AI Dashboard" />
    <form className="home-form" onSubmit={(event) => void submit(event)}>
      <section className="input-card">
        <h2 className="input-card-title">プロジェクト</h2>
        <div className="input-card-body space-y-4">
          <label className="block space-y-2"><span className="field-label">プロジェクト名</span>
            <input name="name" required maxLength={80} className="input-field" />
          </label>
          <label className="block space-y-2"><span className="field-label">Splunk MCP トークン</span>
            <input name="token" type="password" autoComplete="off" required maxLength={4096} className="input-field" />
          </label>
        </div>
      </section>
      <section className="input-card">
        <h2 className="input-card-title">分析条件</h2>
        <div className="input-card-body space-y-4">
          <label className="block space-y-2"><span className="field-label">対象インデックス</span>
            <select name="index" className="input-field" required value={indexSelection} onChange={(event) => setIndexSelection(event.target.value)}>
              <option value="" disabled>選択してください</option>
              {SPLUNK_INDEXES.map((index) => <option key={index} value={index}>{index}</option>)}
              <option value="custom">その他</option>
            </select>
          </label>
          {indexSelection === 'custom' && <label className="block space-y-2">
            <span className="field-label">インデックス名</span>
            <input name="customIndex" className="input-field" required spellCheck={false} autoCapitalize="none" placeholder="例：botsv1c" />
          </label>}
          <label className="block space-y-2"><span className="field-label">分析目的</span>
            <textarea name="objective" required maxLength={2000} rows={6} className="input-field" placeholder="例：認証失敗が集中している送信元を抽出する" />
          </label>
        </div>
      </section>
      <section className="input-card">
        <label htmlFor="prohibited-operations" className="input-card-title">禁則事項 <span className="text-sm font-medium">任意</span></label>
        <textarea id="prohibited-operations" name="prohibitedOperations" maxLength={2000} rows={6} className="input-card-body input-card-entry" placeholder="例：監視端末の通信は検索しない。結果に個人名を含めない。" />
      </section>
      <div className="home-actions">
        <button type="submit" className="framed-button" aria-label="プロジェクトを作成して初期分析を開始" disabled={busy}>Go!!</button>
        <button type="button" className="framed-button" disabled={busy} onClick={() => void selectProject()}>OpenProject</button>
      </div>
      {error && <p role="alert" className="home-error">{error}</p>}
    </form>
  </div>
}
