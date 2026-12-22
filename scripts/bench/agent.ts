import type { AgentMsg } from '../../src/shared/api'
import { batchDeltas } from '../../src/main/agent/delta-batch'
import { ToolOutputStore } from '../../src/main/agent/tool-output'
import { parseChatCommand } from '../../src/renderer/src/features/agent-chat/model/commands'
import { createLazyToolOutputSession } from '../../src/renderer/src/features/agent-chat/model/tool-output'
import {
  buildTranscript,
  reduceLive,
  type Item
} from '../../src/renderer/src/features/agent-chat/model/transcript'
import {
  computeVirtualMetrics,
  computeVirtualWindow,
  projectTranscript
} from '../../src/renderer/src/features/agent-chat/model/virtual'
import {
  measureMetric,
  summarizeSamples,
  type BenchReport,
  type BenchScenarioResult
} from '../../src/shared/perf-bench'
import { collectHardwareMetadata, parseCliArgs, writeBenchReport } from './common.mts'

/** Matches the roadmap Step 05 baseline: user prompt, Read call, tool result, assistant text, turn-end. */
function makeHistoryMessages(turns: number): AgentMsg[] {
  const msgs: AgentMsg[] = []
  for (let i = 0; i < turns; i++) {
    const t = 1700000000000 + i * 1000
    const isBuild = i % 5 === 0
    msgs.push({
      type: 'user',
      id: `u-${i}`,
      text: `Refine tower roof pitch and window spacing for iteration ${i}.`,
      point: `u-${i}`,
      timestamp: t
    })
    msgs.push({
      type: 'tool',
      id: `tool-${i}`,
      name: isBuild ? 'Bash' : 'Read',
      input: isBuild
        ? { command: 'python builds/tower/build.py full' }
        : { file_path: 'builds/tower/DESIGN.md' },
      parent: null
    })
    msgs.push({
      type: 'tool-result',
      id: `tool-${i}`,
      text: isBuild
        ? [
            '@hyb {"event":"stage","name":"build","label":"Building tower"}',
            '@hyb {"event":"wrote","path":"builds/tower/out/full.lpf","blocks":12400}',
            '@hyb {"event":"done","ok":true}'
          ].join('\n')
        : `# Tower Design\n## Status\n- Round ${i} reviewed and updated.`,
      error: false
    })
    msgs.push({
      type: 'text',
      id: `a-${i}`,
      text: `Updated iteration ${i} with tighter eaves, corner buttresses, and balanced window rhythm.`,
      parent: null,
      timestamp: t + 500
    })
    msgs.push({
      type: 'turn-end',
      id: `end-${i}`,
      text: 'Turn complete',
      error: false
    })
  }
  return msgs
}

export async function run(repoRoot: string, argv: string[]): Promise<void> {
  const opts = parseCliArgs(argv)
  const sizes = opts.sizes?.length ? opts.sizes : [50, 100, 200, 400, 800]
  const warmup = opts.warmup ?? 2
  const samples = opts.samples ?? 7
  const scenarios: BenchScenarioResult[] = []

  // 1. Transcript history reconstruction scaling (50..800 turns)
  const mediansBySize = new Map<number, number>()
  for (const turns of sizes) {
    const msgs = makeHistoryMessages(turns)
    let itemCount = 0
    let peakHeapDeltaMB = 0

    const duration = await measureMetric({
      name: 'history reduce duration',
      unit: 'ms',
      direction: 'lower-is-better',
      warmup,
      samples,
      run: () => {
        const before = process.memoryUsage().heapUsed
        const t0 = performance.now()
        const items = buildTranscript(msgs)
        const elapsed = performance.now() - t0
        const after = process.memoryUsage().heapUsed
        itemCount = items.length
        peakHeapDeltaMB = Math.max(peakHeapDeltaMB, Math.max(0, (after - before) / 1048576))
        return elapsed
      }
    })
    mediansBySize.set(turns, duration.warm.median)

    scenarios.push({
      id: `history-reduce-${turns}`,
      title: `Transcript history restore (${turns} turns · ${msgs.length} messages)`,
      params: { turns, messages: msgs.length, resultingItems: itemCount },
      metrics: [
        duration,
        {
          name: 'message throughput',
          unit: 'msgs/s',
          direction: 'higher-is-better',
          warm: summarizeSamples(
            duration.warm.samples.map((ms) => (ms > 0 ? (msgs.length / ms) * 1000 : 0))
          )
        },
        {
          name: 'peak heap delta',
          unit: 'MB',
          direction: 'lower-is-better',
          warm: summarizeSamples([peakHeapDeltaMB])
        }
      ]
    })
  }

  // 2. Streaming delta batching & live reducer throughput (2,000 tokens)
  const tokens = 2000
  let emittedMessages = 0
  let emittedBytes = 0
  const streamMetric = await measureMetric({
    name: 'streaming delta batch + reduceLive (2000 tokens)',
    unit: 'ms',
    direction: 'lower-is-better',
    warmup,
    samples,
    run: () => {
      let items: Item[] = []
      let sent = 0
      let bytes = 0
      const deliver = batchDeltas((_ch, payload) => {
        sent++
        bytes += Buffer.byteLength(JSON.stringify(payload), 'utf8')
        const data = (payload as { data: AgentMsg }).data
        items = reduceLive(items, data)
      }, 50)
      const t0 = performance.now()
      for (let i = 0; i < tokens; i++) {
        deliver('agent:msg', {
          thread: 't-bench',
          data: {
            type: 'text',
            id: 'live:',
            text: `tok${i % 32} `,
            delta: true,
            parent: null
          }
        })
      }
      deliver('agent:msg', {
        thread: 't-bench',
        data: {
          type: 'turn-end',
          id: 'end-stream',
          text: 'Done',
          error: false
        }
      })
      const elapsed = performance.now() - t0
      emittedMessages = sent
      emittedBytes = bytes
      return elapsed
    }
  })

  // 3. Composer command parsing latency (keystroke simulation)
  const inputs = [
    '/compact focus on the north facade',
    '/rewind',
    '/fork',
    '/rename Grand Citadel',
    'Add flying buttresses along the nave walls'
  ]
  const parseMetric = await measureMetric({
    name: 'composer command parse (1000 keystrokes)',
    unit: 'ms',
    direction: 'lower-is-better',
    warmup,
    samples,
    run: () => {
      const t0 = performance.now()
      let hits = 0
      for (let i = 0; i < 1000; i++) {
        if (parseChatCommand(inputs[i % inputs.length])) hits++
      }
      if (hits === -1) throw new Error('unreachable')
      return performance.now() - t0
    }
  })

  const ratio800vs400 =
    mediansBySize.has(800) && mediansBySize.has(400) && mediansBySize.get(400)! > 0
      ? Math.round((mediansBySize.get(800)! / mediansBySize.get(400)!) * 100) / 100
      : undefined

  scenarios.push({
    id: 'agent-streaming',
    title: 'Agent streaming delta batching and composer input latency',
    params: {
      inputTokens: tokens,
      emittedIpcMessages: emittedMessages,
      emittedIpcBytes: emittedBytes,
      ...(ratio800vs400 !== undefined ? { scaling800vs400: ratio800vs400 } : {})
    },
    metrics: [
      streamMetric,
      {
        name: 'batch IPC message count',
        unit: 'msgs',
        direction: 'lower-is-better',
        warm: summarizeSamples([emittedMessages])
      },
      {
        name: 'batch IPC bytes',
        unit: 'KB',
        direction: 'lower-is-better',
        warm: summarizeSamples([Math.round((emittedBytes / 1024) * 100) / 100])
      },
      parseMetric
    ]
  })

  // 4. Virtualized transcript windowing across an 800-turn conversation (50 scroll steps)
  const longItems = buildTranscript(makeHistoryMessages(800))
  const emptyAsks = new Set<string>()
  let maxMountedRows = 0
  const virtualMetric = await measureMetric({
    name: 'virtual transcript project + 50 scroll frames (800 turns)',
    unit: 'ms',
    direction: 'lower-is-better',
    warmup,
    samples,
    run: () => {
      const t0 = performance.now()
      const projected = projectTranscript(longItems, emptyAsks)
      const metrics = computeVirtualMetrics(projected.rows, new Map())
      let peak = 0
      const maxScroll = Math.max(0, metrics.totalHeight - 640)
      for (let step = 0; step < 50; step++) {
        const y = (maxScroll * step) / 49
        const win = computeVirtualWindow({
          rows: projected.rows,
          metrics,
          scrollTop: y,
          viewportHeight: 640,
          indexByKey: projected.indexByKey
        })
        if (win.segments.length > peak) peak = win.segments.length
      }
      maxMountedRows = peak
      return performance.now() - t0
    }
  })

  scenarios.push({
    id: 'agent-virtual-transcript',
    title: 'Virtualized transcript projection and 50-frame scroll sweep (800 turns)',
    params: { turns: 800, totalItems: longItems.length, maxMountedRows },
    metrics: [
      virtualMetric,
      {
        name: 'max mounted rows',
        unit: 'count',
        direction: 'lower-is-better',
        warm: summarizeSamples([maxMountedRows])
      }
    ]
  })

  // 5. Lazy tool output IPC payload budget, log fidelity, and repeated expand/collapse cycles
  const heavyTurns = 40
  const heavyLogBody = Array.from(
    { length: 320 },
    (_, i) =>
      `[${String(i + 1).padStart(4, '0')}] placing layer y=${i % 48} · Rock_Stone_Brick=${180 + (i % 16)} · Wood_Oak_Roof=${32 + (i % 8)}`
  ).join('\n')
  const heavyMsgs: AgentMsg[] = []
  for (let i = 0; i < heavyTurns; i++) {
    const isBuild = i % 2 === 0
    heavyMsgs.push({
      type: 'user',
      id: `hu-${i}`,
      text: `Run iteration ${i}`,
      point: `hu-${i}`,
      timestamp: 1700000000000 + i * 1000
    })
    heavyMsgs.push({
      type: 'tool',
      id: `ht-${i}`,
      name: isBuild ? 'Bash' : 'Read',
      input: isBuild
        ? { command: 'python builds/tower/build.py full' }
        : { file_path: 'builds/tower/build.py' },
      parent: null
    })
    heavyMsgs.push({
      type: 'tool-result',
      id: `ht-${i}`,
      text: isBuild
        ? [
            '@hyb {"v":1,"event":"stage","name":"build"}',
            heavyLogBody,
            '@hyb {"v":1,"event":"wrote","path":"builds/tower/out/full.prefab.json","shape":[16,24,16],"paste":[0,0,0]}',
            '@hyb {"v":1,"event":"done","seconds":8.5}'
          ].join('\n')
        : heavyLogBody,
      error: false
    })
    heavyMsgs.push({
      type: 'text',
      id: `ha-${i}`,
      text: `Iteration ${i} finished.`,
      parent: null
    })
    heavyMsgs.push({ type: 'turn-end', id: `he-${i}`, text: 'Done', error: false })
  }
  const rawHistoryBytes = Buffer.byteLength(JSON.stringify(heavyMsgs), 'utf8')
  let compactedHistoryBytes = 0
  let lazyMemoryPeakBytes = 0
  const lazyMetric = await measureMetric({
    name: 'lazy tool output compact + 20 expand/collapse cycles (40 heavy turns)',
    unit: 'ms',
    direction: 'lower-is-better',
    warmup,
    samples,
    run: async () => {
      const store = new ToolOutputStore()
      const t0 = performance.now()
      const compacted = store.compactMessages(heavyMsgs, { scope: 'session:claude:bench' })
      compactedHistoryBytes = Buffer.byteLength(JSON.stringify(compacted), 'utf8')
      const items = buildTranscript(compacted)
      const firstTool = items.find((x) => x.kind === 'tool' && x.output)
      if (!firstTool || firstTool.kind !== 'tool' || !firstTool.output) {
        throw new Error('Expected compacted tool output')
      }
      for (let cycle = 0; cycle < 20; cycle++) {
        const session = createLazyToolOutputSession(firstTool.output, (id, o) => store.read(id, o))
        let st = await session.loadInitial()
        while (st.hasMore) st = await session.loadMore()
        if (st.text.length !== firstTool.output.chars) {
          throw new Error('Tool output fidelity mismatch')
        }
        session.release()
      }
      lazyMemoryPeakBytes = Math.max(lazyMemoryPeakBytes, store.stats().memoryBytes)
      store.dispose()
      return performance.now() - t0
    }
  })

  scenarios.push({
    id: 'agent-lazy-tool-output',
    title: 'Lazy tool output history compaction and expand/collapse cycles (40 heavy turns)',
    params: {
      turns: heavyTurns,
      rawHistoryKB: Math.round((rawHistoryBytes / 1024) * 100) / 100,
      compactedHistoryKB: Math.round((compactedHistoryBytes / 1024) * 100) / 100,
      reductionPct:
        rawHistoryBytes > 0
          ? Math.round(((rawHistoryBytes - compactedHistoryBytes) / rawHistoryBytes) * 1000) / 10
          : 0,
      storeMemoryKB: Math.round((lazyMemoryPeakBytes / 1024) * 100) / 100
    },
    metrics: [
      lazyMetric,
      {
        name: 'initial history IPC payload',
        unit: 'KB',
        direction: 'lower-is-better',
        warm: summarizeSamples([Math.round((compactedHistoryBytes / 1024) * 100) / 100])
      }
    ]
  })

  const report: BenchReport = {
    schemaVersion: 1,
    product: 'hytale',
    suite: 'agent',
    timestamp: new Date().toISOString(),
    hardware: collectHardwareMetadata(repoRoot),
    config: { warmup, samples },
    scenarios
  }

  writeBenchReport(repoRoot, report, opts.out, opts.json)
}
