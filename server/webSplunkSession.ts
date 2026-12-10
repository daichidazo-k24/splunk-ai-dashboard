import { randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { ALLOWED_SPLUNK_MCP_TOOLS } from './splunkReadOnlyPolicy.js'

type CodexCommand = [executable: string, ...args: string[]]
type SplunkTransport = 'stdio' | 'streamable_http'
interface WorkerCredentials { token: string; command: CodexCommand; transport: SplunkTransport }

const runCodex = promisify(execFile)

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

async function splunkTransport([executable, ...prefix]: CodexCommand): Promise<SplunkTransport> {
  try {
    const { stdout } = await runCodex(executable, [...prefix, 'mcp', 'get', 'splunk', '--json'], {
      encoding: 'utf8', timeout: 5_000, maxBuffer: 256 * 1024, windowsHide: true,
    })
    const config = JSON.parse(stdout) as { transport?: { type?: unknown } } | null
    const transport = config?.transport?.type
    if (transport === 'stdio' || transport === 'streamable_http') return transport
  } catch {
    // Codex configuration output may include credentials.
  }
  throw new Error('CodexのSplunk MCP設定から接続方式を確認できません。')
}

export class WebSplunkSession {
  readonly workerKey = randomUUID()
  private credentials?: WorkerCredentials
  private connectionCheck?: { key: string; credentials?: WorkerCredentials }

  constructor(
    private readonly resolveCommand: () => CodexCommand = codexCommand,
    private readonly resolveTransport: (command: CodexCommand) => Promise<SplunkTransport> = splunkTransport,
  ) {}

  get token() { return this.credentials?.token }

  clear() { this.credentials = undefined; this.connectionCheck = undefined }

  async authorize(token: string | undefined) {
    const prepared = !this.credentials && token ? await this.prepareCredentials(token) : undefined
    if (this.credentials) {
      if (token && this.token !== token) throw new Error('トークンを変更するにはダッシュボードを再起動してください。')
      return
    }
    if (!prepared) throw new Error('Splunk MCP トークンを入力してください。')
    this.credentials = prepared
  }

  async replace(token: string, verify?: (workerKey: string) => Promise<void>) {
    if (this.connectionCheck) throw new Error('Splunk MCPの接続確認が実行中です。')
    const check: NonNullable<WebSplunkSession['connectionCheck']> = { key: randomUUID() }
    this.connectionCheck = check
    try {
      check.credentials = await this.prepareCredentials(token)
      if (this.connectionCheck !== check) throw new Error('Splunk MCPの接続確認が中断されました。')
      await verify?.(check.key)
      if (this.connectionCheck !== check) throw new Error('Splunk MCPの接続確認が中断されました。')
      this.credentials = check.credentials
    } finally {
      if (this.connectionCheck === check) this.connectionCheck = undefined
    }
  }

  private async prepareCredentials(token: string) {
    const command = this.credentials?.command ?? this.resolveCommand()
    const transport = await this.resolveTransport(command)
    return { token, command, transport }
  }

  ownsWorker(key: string) {
    return key === this.workerKey || key === this.connectionCheck?.key
  }

  private workerCredentials(key: string | string[] | undefined) {
    if (key === this.workerKey) return this.credentials
    if (this.connectionCheck && key === this.connectionCheck.key) return this.connectionCheck.credentials
  }

  tokenForWorker(key: string | string[] | undefined) { return this.workerCredentials(key)?.token }

  openWorker(key: string | string[] | undefined) {
    const credentials = this.workerCredentials(key)
    if (!credentials) return undefined
    const { token, transport, command: [executable, ...argumentsPrefix] } = credentials
    const auth = transport === 'streamable_http' ? ['-c', 'mcp_servers.splunk.bearer_token_env_var="SPLUNK_MCP_TOKEN"'] : []
    return spawn(executable, [
      ...argumentsPrefix, 'app-server', '--listen', 'stdio://',
      '-c', `mcp_servers.splunk.enabled_tools=${JSON.stringify(ALLOWED_SPLUNK_MCP_TOOLS)}`,
      ...auth,
    ], {
      env: { ...process.env, SPLUNK_MCP_TOKEN: token },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })
  }
}
