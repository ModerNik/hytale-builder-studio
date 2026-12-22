// Codex uses newline-delimited messages. Antigravity ACP also requires the JSON-RPC 2.0 marker.
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { createInterface } from 'readline'
import { killTree } from '../app/process'

export type RpcMessage = { method: string; params: Record<string, unknown>; id?: string | number }
export interface CodexConnection {
  initialized(): void
  request<T>(method: string, params: unknown): Promise<T>
  respond(id: string | number, result: unknown): void
  reject(id: string | number, message: string): void
  close(): void
}

export type RpcEnvelope = {
  id?: string | number
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { message: string; [key: string]: unknown }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function parseRpcEnvelope(raw: unknown): RpcEnvelope {
  if (!isPlainRecord(raw)) throw new Error('Expected JSON-RPC frame to be an object')
  const { id, method, params, error } = raw
  if (
    id !== undefined &&
    typeof id !== 'string' &&
    !(typeof id === 'number' && Number.isFinite(id))
  )
    throw new Error('Expected JSON-RPC "id" to be a string or finite number')
  if (method !== undefined && typeof method !== 'string')
    throw new Error('Expected JSON-RPC "method" to be a string')
  if (params !== undefined && !isPlainRecord(params))
    throw new Error('Expected JSON-RPC "params" to be an object')
  if (error !== undefined && (!isPlainRecord(error) || typeof error.message !== 'string'))
    throw new Error('Expected JSON-RPC "error" to be an object with a string "message"')
  return raw as RpcEnvelope
}

export class StdioRpc implements CodexConnection {
  private process: ChildProcessWithoutNullStreams
  private next = 0
  private ended = false
  private stderr = ''
  private pending = new Map<
    number,
    { resolve(v: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout }
  >()

  constructor(
    file: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv },
    receive: (message: RpcMessage) => void,
    failed: (error: Error) => void,
    private acp = false
  ) {
    const label = acp ? 'Antigravity' : 'Codex app-server'
    this.process = spawn(file, args, { ...options, windowsHide: true, stdio: 'pipe' })
    const fail = (e: Error): void => {
      if (this.ended) return
      this.close(e)
      failed(e)
    }
    this.process.on('error', fail)
    this.process.stdin.on('error', fail)
    this.process.on('exit', (code) =>
      fail(
        new Error(
          `${label} exited (${code}). Check its executable and provider settings.${this.stderr ? `\n${this.stderr}` : ''}`
        )
      )
    )
    this.process.stderr.on('data', (data: Buffer) => {
      if (acp) return
      this.stderr = (this.stderr + data.toString('utf8'))
        .slice(-2000)
        .replace(/Bearer\s+\S+|sk-[\w-]+|eyJ[\w.-]+/gi, '[redacted]')
    })
    createInterface({ input: this.process.stdout }).on('line', (line) => {
      if (this.ended) return
      try {
        const m = parseRpcEnvelope(JSON.parse(line))
        if (m.method) receive({ method: m.method, params: m.params ?? {}, id: m.id })
        else if (typeof m.id === 'number') {
          const pending = this.pending.get(m.id)
          if (!pending) return
          this.pending.delete(m.id)
          clearTimeout(pending.timer)
          if (m.error) pending.reject(new Error(m.error.message))
          else pending.resolve(m.result)
        }
      } catch (e) {
        fail(new Error(`Invalid ${label} message: ${e instanceof Error ? e.message : String(e)}`))
      }
    })
  }

  private write(message: unknown): void {
    if (this.ended) throw new Error('Provider is closed')
    this.process.stdin.write(
      JSON.stringify(this.acp ? { jsonrpc: '2.0', ...(message as object) } : message) + '\n'
    )
  }

  async request<T>(method: string, params: unknown): Promise<T> {
    const id = ++this.next
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(id)
          reject(new Error(`Provider ${method} timed out. Check the provider and retry.`))
        },
        this.acp && method === 'session/prompt' ? 3600000 : 30000
      )
      this.pending.set(id, { resolve: (v) => resolve(v as T), reject, timer })
      try {
        this.write({ id, method, params })
      } catch (e) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(e)
      }
    })
  }

  notify(method: string, params: unknown): void {
    this.write({ method, params })
  }
  initialized(): void {
    this.write({ method: 'initialized', params: {} })
  }
  respond(id: string | number, result: unknown): void {
    this.write({ id, result })
  }
  reject(id: string | number, message: string): void {
    this.write({ id, error: { code: -32601, message } })
  }

  close(error = new Error('Provider closed')): void {
    if (this.ended) return
    this.ended = true
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(error)
    }
    this.pending.clear()
    this.process.stdin.end()
    killTree(this.process)
  }
}

export { StdioRpc as CodexRpc }
