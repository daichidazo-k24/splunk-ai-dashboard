import { execFile } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const projectDatabaseName = 'splunk-ai-dashboard.sqlite'

export function validProjectName(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && value.length > 0 && value.length <= 80 &&
    !value.endsWith('.') && !/[<>:"/\\|?*]/.test(value) && [...value].every((character) => character.charCodeAt(0) >= 32) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value)
}

export function lockProjectDatabase(file: string) {
  const lock = new DatabaseSync(`${file}-lock`)
  try {
    lock.exec('BEGIN EXCLUSIVE')
    return lock
  } catch {
    lock.close()
    throw new Error('別のダッシュボードでこのプロジェクトを開いています。')
  }
}

export function chooseProjectFolder(initialDirectory: string): Promise<string | undefined> {
  if (process.platform !== 'win32') return Promise.reject(new Error('フォルダー選択にはWindowsのローカル環境が必要です。'))
  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    Add-Type -AssemblyName System.Windows.Forms
    $owner = [System.Windows.Forms.Form]::new()
    $owner.ShowInTaskbar = $false
    $owner.TopMost = $true
    $dialog = [System.Windows.Forms.FolderBrowserDialog]::new()
    $dialog.Description = '作成済みのプロジェクトフォルダーを選択してください。'
    $dialog.SelectedPath = $env:DASHBOARD_PROJECT_PICKER_START
    $dialog.ShowNewFolderButton = $false
    try {
      if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
        [Console]::Write($dialog.SelectedPath)
      }
    } finally {
      $dialog.Dispose()
      $owner.Dispose()
    }`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', encoded], {
      windowsHide: true, encoding: 'utf8', timeout: 120_000, env: { ...process.env, DASHBOARD_PROJECT_PICKER_START: initialDirectory },
    }, (error, stdout) => {
      if (error) reject(new Error('Windowsのフォルダー選択を開けませんでした。'))
      else resolve(stdout || undefined)
    })
  })
}

export function validateProjectDatabase(folder: string, legacyDatabasePaths: string[]): string {
  const file = path.join(folder, projectDatabaseName)
  if (!existsSync(file) || !statSync(file).isFile()) throw new Error('選択したフォルダーにプロジェクトのSQLiteファイルがありません。')
  const resolved = realpathSync(file)
  if (path.dirname(resolved) !== folder) throw new Error('プロジェクトのSQLiteファイルは選択したフォルダー内に置いてください。')
  const selectedFile = statSync(resolved, { bigint: true })
  if (legacyDatabasePaths.some((legacy) => {
    if (!existsSync(legacy)) return false
    if (realpathSync(legacy) === resolved) return true
    const original = statSync(legacy, { bigint: true })
    return selectedFile.ino !== 0n && original.dev === selectedFile.dev && original.ino === selectedFile.ino
  })) {
    throw new Error('既存の共通DBを使用中です。引き継いだ分析は FirstLog フォルダーを選んでください。')
  }
  const db = new DatabaseSync(resolved, { readOnly: true })
  try {
    const tables = db.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type='table' AND name IN ('analysis_tasks','analysis_results','investigation_cycles','dashboard_settings')").get()
    if (tables?.count !== 4) throw new Error('ダッシュボードのプロジェクト形式を確認できません。')
  } finally { db.close() }
  return resolved
}
