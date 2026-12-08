import { Download } from 'lucide-react'
import { useState } from 'react'
import { downloadAnalysisMarkdown } from '../services/analysisTaskService'

export function ReportDownloadButton({ taskId, taskTitle }: { taskId: string; taskTitle?: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function download() {
    setBusy(true)
    setError('')
    try {
      await downloadAnalysisMarkdown(taskId)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '結果をダウンロードできませんでした。')
    } finally {
      setBusy(false)
    }
  }

  const label = busy ? 'ダウンロード中…' : '結果のダウンロード'
  return <div className="flex min-w-0 flex-col items-end gap-2">
    <button type="button" className="framed-button" disabled={busy} onClick={() => void download()} aria-label={taskTitle ? `${taskTitle}の${label}` : undefined}>
      <Download size={18} aria-hidden="true" />{label}
    </button>
    {error && <p role="alert" className="max-w-md break-words text-right text-sm text-rose-100">{error}</p>}
  </div>
}
