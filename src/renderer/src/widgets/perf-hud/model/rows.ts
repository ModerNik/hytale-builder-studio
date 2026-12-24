// Kept apart from perf.ts so tests load without window.studio.
import type { PerfSample } from '@shared/api'

export interface PerfRow {
  label: string
  value: string
  tone?: 'warn' | 'bad'
}
export interface PerfGroup {
  title: string
  rows: PerfRow[]
}

export const mb = (bytes: number): string => `${(bytes / 1048576).toFixed(0)} MB`
export const kb = (bytes: number): string =>
  bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`
export const ms = (n: number): string => `${n.toFixed(n < 10 ? 1 : 0)} ms`
export const tone = (v: number, warn: number, bad: number): PerfRow['tone'] =>
  v >= bad ? 'bad' : v >= warn ? 'warn' : undefined

export interface FrameWindowStats {
  fps: number
  p95Ms: number
  worstMs: number
  dropped16: number
  dropped33: number
}

/** Linear-interpolated percentile (p in 0..100) of an ascending array. */
function percentile(sorted: readonly number[], p: number): number {
  const rank = (p / 100) * (sorted.length - 1)
  const lo = Math.floor(rank)
  return sorted[lo] + (sorted[Math.ceil(rank)] - sorted[lo]) * (rank - lo)
}

/** Summarizes a window of requestAnimationFrame frame deltas (ms). */
export function frameStats(deltas: readonly number[]): FrameWindowStats {
  if (deltas.length === 0) {
    return { fps: 0, p95Ms: 0, worstMs: 0, dropped16: 0, dropped33: 0 }
  }
  const sorted = [...deltas].sort((a, b) => a - b)
  let dropped16 = 0
  let dropped33 = 0
  for (const d of sorted) {
    if (d > 20) dropped16++
    if (d > 33.4) dropped33++
  }
  return {
    fps: deltas.length,
    p95Ms: percentile(sorted, 95),
    worstMs: sorted[sorted.length - 1],
    dropped16,
    dropped33
  }
}

const PROCESS_LABEL: Record<string, string> = {
  Browser: 'Main',
  Tab: 'Renderer',
  GPU: 'GPU',
  Utility: 'Utility'
}

export function processRows(sample: PerfSample): PerfRow[] {
  const by = new Map<string, { cpu: number; kb: number; n: number }>()
  for (const p of sample.processes) {
    const key = PROCESS_LABEL[p.type] ?? p.type
    const a = by.get(key) ?? { cpu: 0, kb: 0, n: 0 }
    by.set(key, { cpu: a.cpu + p.cpu, kb: a.kb + p.workingSetKB, n: a.n + 1 })
  }
  const rows = [...by].map(([label, a]) => ({
    label: a.n > 1 ? `${label} ×${a.n}` : label,
    value: `${a.cpu.toFixed(1)}% · ${mb(a.kb * 1024)}`,
    tone: tone(a.cpu, 25, 60)
  }))
  const cpu = sample.processes.reduce((s, p) => s + p.cpu, 0)
  const kbTotal = sample.processes.reduce((s, p) => s + p.workingSetKB, 0)
  return [...rows, { label: 'Total', value: `${cpu.toFixed(1)}% · ${mb(kbTotal * 1024)}` }]
}

export function ipcRows(sample: PerfSample): PerfRow[] {
  const entries = Object.entries(sample.ipc ?? {})
  if (entries.length === 0) return []
  let calls = 0
  let bytes = 0
  let heaviest: [string, { count: number; bytes: number; maxMs: number }] | null = null
  for (const [channel, stat] of entries) {
    calls += stat.count
    bytes += stat.bytes
    if (!heaviest || stat.bytes > heaviest[1].bytes) heaviest = [channel, stat]
  }
  const rows: PerfRow[] = [{ label: 'Calls · payload', value: `${calls} · ${kb(bytes)}` }]
  if (heaviest) {
    rows.push({
      label: heaviest[0],
      value: `${heaviest[1].count}× · ${kb(heaviest[1].bytes)} · max ${ms(heaviest[1].maxMs)}`,
      tone: tone(heaviest[1].maxMs, 50, 200)
    })
  }
  return rows
}
