import { describe, expect, it } from 'vitest'
import type { AgentState, Job, PermissionAsk } from '@shared/api'
import { CAPABILITIES } from '@shared/constants'
import { totalPendingApprovals } from '@/features/agent-chat/model/approvals'
import type { RuntimeActivityState } from '@/entities/availability/model/runtime'
import {
  collectActivities,
  filterActivities,
  formatBytes,
  runtimeProgress,
  type ActivitySourcesInput
} from './activity'

const IDLE_RUNTIME: RuntimeActivityState = {
  state: { busy: false, stage: 'idle' },
  runId: 0,
  action: null,
  status: 'idle',
  startedAt: null,
  endedAt: null,
  error: null,
  canceledByUser: false
}

const baseAgentState = (overrides: Partial<AgentState> = {}): AgentState => ({
  provider: 'claude',
  capabilities: CAPABILITIES.claude,
  usage: null,
  build: 'harbor',
  sessionId: 'sess-1',
  status: 'idle',
  background: false,
  mode: 'default',
  model: 'sonnet',
  effort: 'medium',
  speed: null,
  context: null,
  cost: 0,
  auth: null,
  error: null,
  ...overrides
})

const makeAsk = (id: string, build: string, title: string): PermissionAsk => ({
  id,
  build,
  tool: 'Bash',
  input: {},
  title,
  reason: null,
  guard: null,
  rule: null,
  agent: null
})

const emptyInput = (): ActivitySourcesInput => ({
  jobs: [],
  threads: {},
  variants: {},
  renderExports: [],
  reviews: {},
  runtime: IDLE_RUNTIME,
  builds: [
    { name: 'harbor', displayName: 'Harbor Lighthouse' },
    { name: 'citadel', displayName: 'Frost Citadel' }
  ],
  currentBuild: 'harbor'
})

describe('collectActivities', () => {
  it('aggregates all seven sources with exact approval badge parity, progress, cancellation, and build navigation', () => {
    const input = emptyInput()
    input.jobs = [
      {
        id: 10,
        spec: { build: 'harbor', part: 'proto' },
        state: 'running',
        started: 1_000,
        stage: 'lint',
        events: [],
        log: []
      },
      {
        id: 9,
        spec: { build: 'citadel', part: 'check' },
        state: 'failed',
        started: 500,
        ended: 900,
        code: 1,
        events: [],
        log: ['Loading script', 'ValueError: invalid height parameter']
      }
    ]
    input.threads = {
      't-ask': {
        id: 't-ask',
        build: 'harbor',
        title: 'Roof lantern pass',
        runStartedAt: 1_100,
        items: [],
        asks: [
          makeAsk('ask-1', 'harbor', 'Run build.py proto'),
          makeAsk('ask-2', 'harbor', 'Write file')
        ],
        state: baseAgentState({ status: 'running', build: 'harbor' })
      },
      't-run': {
        id: 't-run',
        build: 'citadel',
        title: null,
        runStartedAt: 1_200,
        items: [
          { kind: 'user', id: 'u1', text: 'Add buttresses to the west wall' },
          { kind: 'tool', id: 'tool1', name: 'Edit', input: {}, parent: null }
        ],
        asks: [],
        state: baseAgentState({ status: 'running', build: 'citadel' })
      },
      't-idle': {
        id: 't-idle',
        build: 'harbor',
        title: 'Untouched thread',
        items: [],
        asks: [],
        state: baseAgentState({ status: 'off', build: 'harbor' })
      }
    }
    input.variants = {
      harbor: {
        round: {
          part: 'roof',
          brief: 'Try steeper gables',
          tries: { A: 'Copper dome', B: 'Slate spire' }
        },
        lanes: {
          A: {
            items: [],
            asks: [makeAsk('v-ask-1', 'harbor', 'Run roof_A.py')],
            state: baseAgentState({ status: 'running', build: 'harbor' }),
            startedAt: 1_050
          },
          B: {
            items: [],
            asks: [],
            state: baseAgentState({ status: 'running', build: 'harbor' }),
            startedAt: 1_150
          }
        }
      }
    }
    input.renderExports = [
      {
        id: 'exp-1',
        build: 'citadel',
        versionPath: 'out/v1.prefab.json',
        kind: 'batch',
        label: 'Batch export (4 images)',
        state: 'running',
        stage: 'Encoding 2/4 (iso_ne)…',
        completed: 2,
        total: 4,
        startedAt: 1_300,
        cancelable: true
      }
    ]
    input.reviews = {
      harbor: {
        requestId: 'rev-1',
        requestedAt: 1_400,
        question: 'Pick roof silhouette'
      }
    }
    input.runtime = {
      state: {
        busy: true,
        action: 'browser',
        stage: 'downloading',
        received: 50 * 1024 * 1024,
        total: 100 * 1024 * 1024
      },
      runId: 3,
      action: 'browser',
      status: 'running',
      startedAt: 1_250,
      endedAt: null,
      error: null,
      canceledByUser: false
    }

    const summary = collectActivities(input)

    // Exact parity with the existing approval badge calculation: 2 thread asks + 1 variant ask + 1 review = 4
    const expectedApprovals = totalPendingApprovals({
      activeThreadId: 't-ask',
      threads: input.threads,
      variants: input.variants,
      reviews: input.reviews
    })
    expect(summary.approvalCount).toBe(4)
    expect(summary.approvalCount).toBe(expectedApprovals)

    expect(summary.items).toHaveLength(9)
    expect(summary.runningCount).toBe(5)
    expect(summary.failedCount).toBe(1)

    // Needs-you items sort first
    expect(summary.items.slice(0, 3).every((i) => i.status === 'awaiting-approval')).toBe(true)

    const jobRun = summary.items.find((i) => i.id === 'job:10')!
    expect(jobRun.progress?.fraction).toBeCloseTo(0.3, 2)
    expect(jobRun.progress?.label).toContain('Checking blocks')
    expect(jobRun.canCancel).toBe(true)
    expect(jobRun.target).toEqual({ kind: 'workspace', build: 'harbor', openActivity: true })

    const jobFail = summary.items.find((i) => i.id === 'job:9')!
    expect(jobFail.error).toContain('ValueError: invalid height parameter')
    expect(jobFail.canRetry).toBe(true)
    expect(jobFail.canCancel).toBe(false)
    expect(jobFail.buildLabel).toBe('Frost Citadel')

    const renderExp = summary.items.find((i) => i.id === 'render:exp-1')!
    expect(renderExp.progress?.fraction).toBe(0.5)
    expect(renderExp.canCancel).toBe(true)

    const runtimeItem = summary.items.find((i) => i.id === 'runtime:3')!
    expect(runtimeItem.title).toBe('Install preview browser')
    expect(runtimeItem.progress?.fraction).toBe(0.5)
    expect(runtimeItem.progress?.label).toContain('50.0 MB / 100.0 MB')
    expect(runtimeItem.canCancel).toBe(true)
    expect(runtimeItem.target).toEqual({ kind: 'settings', section: 'tools' })

    const reviewItem = summary.items.find((i) => i.id === 'review:harbor:rev-1')!
    expect(reviewItem.canCancel).toBe(true)
    expect(reviewItem.cancelLabel).toBe('Decline')
    expect(reviewItem.target).toEqual({ kind: 'review', build: 'harbor' })
  })

  it('filters by active and issues, and dismisses only terminal entries without hiding running work', () => {
    const input = emptyInput()
    input.jobs = [
      {
        id: 1,
        spec: { build: 'harbor', part: 'proto' },
        state: 'running',
        started: 2_000,
        events: [],
        log: []
      } as Job,
      {
        id: 2,
        spec: { build: 'harbor', part: 'dump', path: 'out/v1.prefab.json', axis: 'y', index: 4 },
        state: 'done',
        started: 1_000,
        ended: 1_500,
        events: [],
        log: []
      } as Job,
      {
        id: 3,
        spec: { build: 'citadel', part: 'proto' },
        state: 'failed',
        started: 800,
        ended: 900,
        code: 1,
        events: [],
        log: ['Boom']
      } as Job
    ]
    input.dismissed = { 'job:1': true, 'job:2': true }

    const summary = collectActivities(input)
    expect(summary.items.map((i) => i.id)).toEqual(['job:1', 'job:3'])
    expect(summary.runningCount).toBe(1)
    expect(summary.failedCount).toBe(1)
    expect(summary.hasDismissible).toBe(true)

    expect(filterActivities(summary.items, 'active').map((i) => i.id)).toEqual(['job:1'])
    expect(filterActivities(summary.items, 'issues').map((i) => i.id)).toEqual(['job:3'])
  })

  it('surfaces canceled and failed agent turns and runtime failures with actionable retry', () => {
    const input = emptyInput()
    input.threads = {
      't-canceled': {
        id: 't-canceled',
        build: 'harbor',
        title: 'Canceled pass',
        runStartedAt: 100,
        runEndedAt: 200,
        lastOutcome: 'canceled',
        items: [],
        asks: [],
        state: baseAgentState({ status: 'idle', build: 'harbor' })
      }
    }
    input.runtime = {
      state: { busy: false, action: 'git', stage: 'idle', error: 'Checksum mismatch' },
      runId: 2,
      action: 'git',
      status: 'failed',
      startedAt: 300,
      endedAt: 400,
      error: 'Checksum mismatch',
      canceledByUser: false
    }

    const summary = collectActivities(input)
    const runtime = summary.items.find((i) => i.id === 'runtime:2')!
    expect(runtime.status).toBe('failed')
    expect(runtime.canRetry).toBe(true)
    expect(runtime.error).toBe('Checksum mismatch')

    const thread = summary.items.find((i) => i.id === 'agent:t-canceled:200')!
    expect(thread.status).toBe('canceled')
    expect(thread.dismissible).toBe(true)
  })

  it('formats bytes and runtime progress safely', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(runtimeProgress({ busy: false, stage: 'idle' })).toBeUndefined()
    expect(runtimeProgress({ busy: true, stage: 'extracting' })).toEqual({
      label: 'Extracting…'
    })
  })
})
