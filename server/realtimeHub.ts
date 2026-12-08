import type { Response } from 'express'

export interface LiveEvent {
  type: 'task_changed' | 'collector_status' | 'auto_runner_status'
  taskId?: string
  timestamp: string
}

export class RealtimeHub {
  private readonly clients = new Set<Response>()

  add(response: Response) {
    this.clients.add(response)
    response.write(`event: connected\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`)
  }

  remove(response: Response) { this.clients.delete(response) }

  publish(event: Omit<LiveEvent, 'timestamp'>) {
    const payload: LiveEvent = { ...event, timestamp: new Date().toISOString() }
    for (const client of this.clients) client.write(`event: analysis-task\ndata: ${JSON.stringify(payload)}\n\n`)
  }

  heartbeat() {
    for (const client of this.clients) client.write(`: keepalive ${Date.now()}\n\n`)
  }

  close() {
    for (const client of this.clients) client.end()
    this.clients.clear()
  }
}
