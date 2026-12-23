// Dev performance numbers for the perf HUD. Off in normal packaged runs.
import * as electron from 'electron'
import type { PerfIpcChannel, PerfSample } from '@shared/api'

function detectDev(): boolean {
  try {
    return Boolean(electron.app && !electron.app.isPackaged)
  } catch {
    return false
  }
}

export const perfEnabled = detectDev()

const marks: Record<string, number> = {}
const ipcStats = new Map<string, PerfIpcChannel>()

/** Records a boot milestone once, in ms since the main process started. */
export function perfMark(name: string): void {
  if (perfEnabled && !(name in marks)) marks[name] = Math.round(performance.now() * 10) / 10
}

perfMark('main-module')

/** Estimates UTF-8 byte length of an IPC response payload without throwing on non-JSON values. */
export function perfByteLength(value: unknown): number {
  if (value === undefined || value === null) return 0
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8')
  if (value instanceof Uint8Array) return value.byteLength
  if (value instanceof ArrayBuffer) return value.byteLength
  if (ArrayBuffer.isView(value)) return value.byteLength
  try {
    const encoded = JSON.stringify(value)
    return encoded ? Buffer.byteLength(encoded, 'utf8') : 0
  } catch {
    return 0
  }
}

export function perfRecordIpc(channel: string, durationMs: number, responseBytes: number): void {
  if (!perfEnabled) return
  const prev = ipcStats.get(channel)
  const duration = Math.max(0, durationMs)
  const bytes = Math.max(0, responseBytes)
  if (prev) {
    prev.count += 1
    prev.totalMs = Math.round((prev.totalMs + duration) * 100) / 100
    prev.maxMs = Math.round(Math.max(prev.maxMs, duration) * 100) / 100
    prev.bytes += bytes
  } else {
    ipcStats.set(channel, {
      count: 1,
      totalMs: Math.round(duration * 100) / 100,
      maxMs: Math.round(duration * 100) / 100,
      bytes
    })
  }
}

export function perfSample(): PerfSample {
  const ipc: Record<string, PerfIpcChannel> = {}
  for (const [channel, stat] of ipcStats) ipc[channel] = { ...stat }
  return {
    uptime: Math.round(performance.now()),
    marks: { ...marks },
    processes: electron.app.getAppMetrics().map((m) => ({
      type: m.type,
      name: m.name ?? m.serviceName,
      pid: m.pid,
      cpu: Math.round(m.cpu.percentCPUUsage * 10) / 10,
      workingSetKB: m.memory.workingSetSize,
      privateKB: m.memory.privateBytes
    })),
    mainHeapUsed: process.memoryUsage().heapUsed,
    ipc
  }
}
