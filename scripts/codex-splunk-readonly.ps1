param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$CodexArguments
)

$codexCommand = Get-Command codex -ErrorAction Stop
$effectiveArguments = $CodexArguments
if (-not $effectiveArguments -or $effectiveArguments.Count -eq 0) {
  try {
    $queued = Invoke-RestMethod -Uri 'http://127.0.0.1:3001/api/phase-tasks/next' -Method Get -TimeoutSec 2
    if ($queued.task -and $queued.task.prompt) {
      $effectiveArguments = @([string]$queued.task.prompt)
      Write-Host "Queued Phase $($queued.task.phase) task found. Starting it through Codex."
    }
  } catch {
    Write-Host 'Dashboard phase queue is unavailable; starting an interactive Codex session.'
  }
}
Write-Host 'Connecting Codex CLI to ws://127.0.0.1:4500 through the dashboard collector.'
& $codexCommand.Source --remote 'ws://127.0.0.1:4500' @effectiveArguments
exit $LASTEXITCODE
