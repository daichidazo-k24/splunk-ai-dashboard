import type { ReactNode } from 'react'
import type { CodexUsageWindow } from '../../shared/codexUsage'

export function Layout({ children }: { children: ReactNode }) {
  return <main className="screen-layout">{children}</main>
}

function usageWindowLabel(minutes: number) {
  if (minutes % 1440 === 0) return `${minutes / 1440}日枠`
  if (minutes % 60 === 0) return `${minutes / 60}時間枠`
  return `${minutes}分枠`
}

export function ScreenHeading({ title, status, usage }: { title: string; status?: ReactNode; usage?: CodexUsageWindow[] }) {
  return <header className="screen-heading">
    <h1>{title}</h1>
    {status}
    {usage && <div className="screen-usage" aria-label="Codexの利用上限の残り">
      <span>Codex 残り</span>
      {usage.length === 0
        ? <span className="text-[var(--text-muted)]">取得できません</span>
        : usage.map((window, index) => <span key={index} className="screen-usage-value">{window.durationMinutes ? `${usageWindowLabel(window.durationMinutes)} ` : ''}{window.remainingPercent}%</span>)}
    </div>}
  </header>
}

export function ScreenFooter({ onBack, onHome, children }: { onBack?: () => void; onHome: () => void; children?: ReactNode }) {
  return <footer className="screen-footer">
    {children}
    {onBack && <button type="button" className="framed-button" onClick={onBack}>戻る</button>}
    <button type="button" className="framed-button" onClick={onHome}>TOP</button>
  </footer>
}
