param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$AppServerArguments
)

$ErrorActionPreference = 'Stop'
$codexCommand = Get-Command codex -ErrorAction Stop
# TOML literal strings survive the PowerShell -> native process argument boundary.
# Double-quoted TOML strings are stripped by Windows argument quoting and the
# array would otherwise be parsed as one string by Codex.
$splunkToolPolicy = "mcp_servers.splunk.enabled_tools=['splunk_run_query','splunk_get_indexes','splunk_get_index_info','splunk_get_info','splunk_get_metadata','splunk_get_user_info']"

Write-Host 'Starting Codex App Server on ws://127.0.0.1:4501'
Write-Host 'Existing Codex config and environment variables are inherited; no config file is modified.'
& $codexCommand.Source app-server --listen 'ws://127.0.0.1:4501' -c $splunkToolPolicy @AppServerArguments
exit $LASTEXITCODE
