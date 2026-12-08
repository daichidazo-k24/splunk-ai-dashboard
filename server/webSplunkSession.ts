import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { ALLOWED_SPLUNK_MCP_TOOLS } from './splunkReadOnlyPolicy.js'

type CodexCommand = [executable: string, ...args: string[]]

function codexCommand(): CodexCommand {
  if (process.platform !== 'win32') return ['codex']
  for (const directory of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const native = path.join(directory, 'codex.exe')
    if (existsSync(native)) return [native]
    const npmEntry = path.join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    if (existsSync(npmEntry)) return [process.execPath, npmEntry]
  }
  throw new Error('Codex CLI が PATH に見つかりません。')
}

export class WebSplunkSession {
  readonly workerKey = randomUUID()
  private credentials?: { token: string; command: CodexCommand }

  constructor(private readonly resolveCommand: () => CodexCommand = codexCommand) {}

  get token() { return this.credentials?.token }

  clear() { this.credentials = undefined }

  authorize(token: string | undefined) {
    if (!token && !this.credentials) throw new Error('Splunk MCP トークンを入力してください。')
    if (this.credentials) {
      if (token && this.token !== token) throw new Error('トークンを変更するにはダッシュボードを再起動してください。')
      return
    }
    if (token) this.credentials = { token, command: this.resolveCommand() }
  }

  replace(token: string) {
    this.credentials = { token, command: this.credentials?.command ?? this.resolveCommand() }
  }

  openWorker(key: string | string[] | undefined) {
    if (key !== this.workerKey || !this.credentials) return undefined
    const { token, command: [executable, ...argumentsPrefix] } = this.credentials
    return spawn(executable, [
      ...argumentsPrefix, 'app-server', '--listen', 'stdio://',
      '-c', `mcp_servers.splunk.enabled_tools=${JSON.stringify(ALLOWED_SPLUNK_MCP_TOOLS)}`,
      '-c', 'mcp_servers.splunk.bearer_token_env_var="SPLUNK_MCP_TOKEN"',
    ], {
      env: { ...process.env, SPLUNK_MCP_TOKEN: token },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })
  }
}
