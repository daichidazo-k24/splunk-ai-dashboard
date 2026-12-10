import { useEffect, useState, type FormEvent } from 'react'
import type { ProjectDefinition } from '../../shared/projects'
import { getProjectDefinition, setProjectToken, updateProjectDefinition } from '../services/analysisTaskService'

export function ProjectSettings() {
  const [definition, setDefinition] = useState<ProjectDefinition>()
  const [editing, setEditing] = useState(false)
  const [tokenReady, setTokenReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [checkingConnection, setCheckingConnection] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    let active = true
    void getProjectDefinition().then((data) => {
      if (!active) return
      setDefinition(data.definition)
      setTokenReady(data.tokenReady)
    }).catch((error: Error) => { if (active) setMessage(error.message) })
    return () => { active = false }
  }, [])

  async function save(event: FormEvent<HTMLFormElement>, mode: 'definition' | 'token') {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    setBusy(true)
    setCheckingConnection(mode === 'token')
    setMessage('')
    try {
      if (mode === 'token') {
        await setProjectToken(String(fields.get('token') ?? '').trim())
        form.reset()
        setTokenReady(true)
        setMessage('Splunk MCPに接続し、検索ツールを確認しました。')
      } else {
        setDefinition(await updateProjectDefinition({
          objective: String(fields.get('objective') ?? ''),
          prohibitedOperations: String(fields.get('prohibitedOperations') ?? ''),
        }))
        setEditing(false)
        setMessage('定義を保存しました。次に登録する分析から適用されます。')
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'プロジェクト設定を保存できませんでした。')
    } finally { setCheckingConnection(false); setBusy(false) }
  }

  return <section aria-label="プロジェクト設定" className="panel space-y-3 p-4">
    <form onSubmit={(event) => void save(event, 'token')} className="flex flex-wrap items-end gap-3">
      <label className="min-w-0 flex-1 space-y-2">
        <span className="field-label">Splunk MCP トークン</span>
        <input name="token" type="password" autoComplete="off" required maxLength={4096} className="input-field" />
      </label>
      <button type="submit" className="secondary-button" disabled={busy}>{checkingConnection ? '接続を確認中…' : tokenReady ? 'トークンを更新' : 'トークンを設定'}</button>
    </form>
    {!tokenReady && <p className="text-sm text-[var(--text-secondary)]">新しい分析を実行するにはトークンを設定してください。</p>}
    {editing && definition
      ? <form onSubmit={(event) => void save(event, 'definition')} className="space-y-3">
        <label className="block space-y-2"><span className="field-label">禁則事項</span>
          <textarea name="prohibitedOperations" defaultValue={definition.prohibitedOperations} maxLength={2000} rows={3} className="input-field" />
        </label>
        <label className="block space-y-2"><span className="field-label">分析目的</span>
          <textarea name="objective" defaultValue={definition.objective} required maxLength={2000} rows={3} className="input-field" />
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="secondary-button" disabled={busy}>定義を保存</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => setEditing(false)}>取り消し</button>
        </div>
      </form>
      : <button type="button" className="secondary-button" disabled={busy || !definition} onClick={() => setEditing(true)}>定義を変更</button>}
    {message && <p role="status" className="text-sm">{message}</p>}
  </section>
}
