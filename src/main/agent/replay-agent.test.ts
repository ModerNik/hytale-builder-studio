import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SettingsSchema,
  type AgentMsg,
  type AgentState,
  type LaneEvent,
  type PermissionAsk,
  type ThreadEvent
} from '@shared/api'
import { extractBuildEvents } from '@shared/events'
import {
  buildTranscript,
  isBuildRun,
  jobSummary,
  reduceLive,
  type Item
} from '../../renderer/src/features/agent-chat/model/transcript'
import { readPrefab } from '../../renderer/src/entities/viewer/lib/render/prefab'
import { createReplayHarness, fixtureWorkspace } from '../testing/test-agent-resources'
import { ProviderAgent } from './provider-agent'
import { createManualClock, createTimedClock } from './replay-clock'
import { LONG_HISTORY_SESSION_ID, loadReplayFixtureFromPath } from './replay-fixtures'
import { resolveReplayEnv } from './replay-proxy'
import { ReplayFixtureSchema, sanitizeReplayFixture, sanitizeReplayText } from './replay-schema'

const tempRoots: string[] = []
function makeRoot(prefix = 'studio-hy-replay-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function threadMsgs(events: { channel: string; payload: unknown }[], thread: string): AgentMsg[] {
  return events
    .filter((e) => e.channel === 'agent:msg')
    .map((e) => e.payload as ThreadEvent<AgentMsg>)
    .filter((p) => p.thread === thread)
    .map((p) => p.data)
}

function threadStates(
  events: { channel: string; payload: unknown }[],
  thread: string
): AgentState[] {
  return events
    .filter((e) => e.channel === 'agent:state')
    .map((e) => e.payload as ThreadEvent<AgentState>)
    .filter((p) => p.thread === thread)
    .map((p) => p.data)
}

function threadAsks(
  events: { channel: string; payload: unknown }[],
  thread: string
): (PermissionAsk | { done: string })[] {
  return events
    .filter((e) => e.channel === 'agent:ask')
    .map((e) => e.payload as ThreadEvent<PermissionAsk | { done: string }>)
    .filter((p) => p.thread === thread)
    .map((p) => p.data)
}

describe('development-only gating and sanitization', () => {
  it('never activates replay when allowReplay is false (packaged mode), even if env vars are set', () => {
    const env = {
      BS_PROVIDER_REPLAY: 'streamed-build',
      BS_PROVIDER_REPLAY_SPEED: '0',
      BS_PROVIDER_REPLAY_SEED: '42'
    }
    expect(resolveReplayEnv(env, false)).toBeNull()
    expect(resolveReplayEnv(env, true)).toEqual({
      spec: 'streamed-build',
      timeScale: 0,
      seed: 42
    })
    expect(resolveReplayEnv({ BS_PROVIDER_REPLAY: 'off' }, true)).toBeNull()
    expect(resolveReplayEnv({ BS_PROVIDER_REPLAY: '1' }, true)).toMatchObject({
      spec: 'default'
    })

    const root = makeRoot('studio-hy-replay-gate-')
    const ws = fixtureWorkspace(root)
    const settings = SettingsSchema.parse({
      workspace: ws,
      python: '',
      claude: '',
      provider: 'claude'
    })
    const prevEnv = process.env['BS_PROVIDER_REPLAY']
    process.env['BS_PROVIDER_REPLAY'] = 'streamed-build'
    try {
      const packaged = new ProviderAgent(
        {
          settings: () => settings,
          apiKey: () => null,
          emit: () => {},
          addRule: () => {},
          tools: {} as never
        },
        join(root, 'providers'),
        async () => {},
        { allowReplay: false }
      )
      expect(packaged.isReplay).toBe(false)
      packaged.dispose()

      const dev = new ProviderAgent(
        {
          settings: () => settings,
          apiKey: () => null,
          emit: () => {},
          addRule: () => {},
          tools: {} as never
        },
        join(root, 'providers-dev'),
        async () => {},
        { allowReplay: true }
      )
      expect(dev.isReplay).toBe(true)
      dev.dispose()
    } finally {
      if (prevEnv === undefined) delete process.env['BS_PROVIDER_REPLAY']
      else process.env['BS_PROVIDER_REPLAY'] = prevEnv
    }
  })

  it('passes offline diagnostics and login without any live account or API key', async () => {
    const root = makeRoot()
    const h = createReplayHarness(root, { provider: 'claude', spec: 'streamed-build' })
    try {
      const diagnostics = await h.agent.diagnose()
      expect(diagnostics.every((d) => d.ok && /Replay fixture active/i.test(d.detail))).toBe(true)
      await expect(h.agent.login()).resolves.toBeUndefined()
      await expect(h.agent.cancelLogin()).resolves.toBeUndefined()
      const models = await h.agent.models()
      expect(models.length).toBeGreaterThanOrEqual(2)
    } finally {
      h.dispose()
    }
  })

  it('redacts secrets, bearer tokens, and host home paths when sanitizing fixtures', () => {
    const raw =
      'key=sk-ant-api03-abcdef1234567890 openai=sk-proj-xyz9876543210000 ' +
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig ' +
      'path=C:\\Users\\Alice\\projects\\castle /Users/bob/secret /home/charlie/work'
    const cleaned = sanitizeReplayText(raw)
    expect(cleaned).not.toContain('sk-ant-')
    expect(cleaned).not.toContain('sk-proj-')
    expect(cleaned).not.toContain('eyJhbGci')
    expect(cleaned).not.toContain('Alice')
    expect(cleaned).not.toContain('bob')
    expect(cleaned).not.toContain('charlie')
    expect(cleaned).toContain('<REDACTED_ANTHROPIC_KEY>')
    expect(cleaned).toContain('<REDACTED_API_KEY>')
    expect(cleaned).toContain('Bearer <REDACTED_TOKEN>')
    expect(cleaned).toContain('<HOME>')

    const fixture = ReplayFixtureSchema.parse({
      version: 1,
      name: 'custom-dirty',
      turns: [
        {
          steps: [
            { kind: 'text', text: raw },
            { kind: 'turn-end', text: 'done' }
          ]
        }
      ]
    })
    const sanitized = sanitizeReplayFixture(fixture)
    expect(sanitized.turns[0].steps[0]).toMatchObject({
      kind: 'text',
      text: expect.not.stringContaining('sk-ant-')
    })
  })
})

describe('replay scenarios', () => {
  it('replays a streamed build with deterministic timing, valid .prefab.json artifacts, @hyb events, and real checkpoints/rewind', async () => {
    const root = makeRoot()
    const h = createReplayHarness(root, { spec: 'streamed-build' })
    const thread = '00000000-0000-4000-8000-000000000011'
    try {
      const turn1 = await h.agent.send(thread, {
        provider: 'claude',
        build: 'tower',
        text: 'Build draft v1',
        resume: null,
        model: 'sonnet',
        effort: 'medium'
      })
      expect(turn1).toBeTruthy()
      expect(h.agent.state().threads[thread].status).toBe('running')

      // Advance partway through streaming deltas
      await h.clock.advance(20)
      const partialDeltas = threadMsgs(h.events, thread).filter((m) => m.type === 'text' && m.delta)
      expect(partialDeltas.length).toBeGreaterThanOrEqual(2)
      expect(h.agent.state().threads[thread].status).toBe('running')

      // Finish turn 1 (wait for async checkpoint flush to complete)
      await h.clock.advanceAll()
      await vi.waitFor(() => expect(h.agent.state().threads[thread].status).toBe('idle'))
      const sessionId = h.agent.state().threads[thread].sessionId!
      expect(sessionId).toBeTruthy()

      const v1Path = join(h.workspace, 'builds', 'tower', 'out', 'draft_v1.prefab.json')
      expect(existsSync(v1Path)).toBe(true)
      const parsedPrefab = await readPrefab(new Uint8Array(readFileSync(v1Path)))
      expect(parsedPrefab.size).toEqual([2, 2, 2])
      expect(parsedPrefab.palette).toContain('Rock_Stone_Brick')

      // Verify renderer transcript reducer & JobCard @hyb event extraction
      let items: Item[] = []
      for (const m of threadMsgs(h.events, thread)) items = reduceLive(items, m)
      const buildTool = items.find((i) => i.kind === 'tool' && isBuildRun(i.input))
      expect(buildTool?.kind).toBe('tool')
      if (buildTool?.kind === 'tool') {
        const summary = jobSummary(buildTool.events ?? [])
        expect(summary.wrote?.path).toBe('builds/tower/out/draft_v1.prefab.json')
        expect(summary.done?.seconds).toBe(0.42)
        expect(buildTool.events?.find((e) => e.event === 'blocks')).toMatchObject({ total: 960 })
      }

      // Run follow-up turn 2 (updates build.py to draft_v2) and verify real AgentCheckpoints rewind
      const turn2 = await h.agent.send(thread, {
        provider: 'claude',
        build: 'tower',
        text: 'Add crenellated parapet',
        resume: { provider: 'claude', id: sessionId },
        model: 'sonnet',
        effort: 'medium'
      })
      await h.clock.advanceAll()
      await vi.waitFor(() => expect(h.agent.state().threads[thread].status).toBe('idle'))
      expect(readFileSync(join(h.workspace, 'builds/tower/build.py'), 'utf8')).toContain('draft_v2')

      const ref = { provider: 'claude' as const, id: sessionId }
      const preview = await h.agent.rewindPreview(ref, 'tower', turn2!)
      expect(preview.unavailable).toBeNull()
      expect(preview.files).toContain('build.py')

      const rewound = await h.agent.rewind(ref, 'tower', turn2!, preview.files, () => {})
      expect(rewound).not.toBeNull()
      expect(readFileSync(join(h.workspace, 'builds/tower/build.py'), 'utf8')).toContain('draft_v1')
    } finally {
      h.dispose()
    }
  })

  it('replays long histories with cursor pagination, lazy tool output compaction, fork/rename/remove, and restart persistence', async () => {
    const root = makeRoot()
    const h = createReplayHarness(root, { spec: 'long-history', persist: true })
    try {
      const sessions = await h.agent.sessions('tower')
      expect(sessions).toHaveLength(1)
      expect(sessions[0].id).toBe(LONG_HISTORY_SESSION_ID)
      const ref = { provider: 'claude' as const, id: LONG_HISTORY_SESSION_ID }

      const page1 = await h.agent.historyPage(ref, { limit: 40 })
      expect(page1.hasMore).toBe(true)
      expect(page1.cursor).toBeTruthy()
      const page2 = await h.agent.historyPage(ref, { cursor: page1.cursor, limit: 40 })
      expect(page2.messages.length).toBeGreaterThan(0)

      // Full history includes compacted large tool outputs readable lazily via ToolOutputStore
      const full = await h.agent.history(ref)
      const compacted = full.find((m) => m.type === 'tool-result' && m.output?.truncated)
      expect(compacted?.type).toBe('tool-result')
      if (compacted?.type === 'tool-result' && compacted.output) {
        const chunk = await h.agent.readToolOutput(compacted.output.id, { offset: 0, limit: 256 })
        expect(chunk.text.length).toBeGreaterThan(0)
        expect(chunk.hasMore).toBe(true)
        const fullText = await h.agent.readFullToolOutput(compacted.output.id)
        expect(fullText.length).toBe(compacted.output.chars)
        expect(fullText).toContain('[trace r')
      }

      // Transcript builder handles nested subagent messages cleanly
      const transcript = buildTranscript(full)
      expect(transcript.some((i) => i.kind === 'tool' && i.name === 'Agent')).toBe(true)

      // Fork, rename, and persist across restart
      const points = await h.agent.rewindPoints(ref, 'tower')
      expect(points).toHaveLength(60)
      const forked = await h.agent.fork(ref, 'tower', points[4].id)
      expect((await h.agent.rewindPoints(forked, 'tower')).length).toBe(5)
      await h.agent.rename(forked, 'Branch after pass 5')
      h.dispose()

      // Restart with a fresh ProviderAgent pointing at the same home directory
      const restarted = createReplayHarness(root, { spec: 'long-history', persist: true })
      try {
        const afterRestart = await restarted.agent.sessions('tower')
        expect(
          afterRestart.some((s) => s.id === forked.id && s.title === 'Branch after pass 5')
        ).toBe(true)
        await restarted.agent.remove(forked)
        expect((await restarted.agent.sessions('tower')).some((s) => s.id === forked.id)).toBe(
          false
        )
      } finally {
        restarted.dispose()
      }
    } finally {
      h.dispose()
    }
  })

  it('replays approvals (always rule persistence, guarded action, AskUserQuestion, and interrupt cancellation)', async () => {
    const root = makeRoot()
    const h = createReplayHarness(root, { spec: 'approvals' })
    const thread = '00000000-0000-4000-8000-000000000022'
    try {
      await h.agent.send(thread, {
        provider: 'claude',
        build: 'tower',
        text: 'Run build and ask preferences',
        resume: null,
        model: 'sonnet',
        effort: null,
        mode: 'default'
      })
      await h.clock.advance(40)

      // 1. Regular Bash approval with suggested Always rule
      let pending = h.agent.pending()
      expect(pending).toHaveLength(1)
      expect(pending[0].ask.kind).toBe('permission')
      expect(pending[0].ask.guard).toBeNull()
      expect(pending[0].ask.rule).toBeTruthy()
      h.agent.permit(thread, { id: pending[0].ask.id, decision: 'always' })

      await h.clock.advance(120)
      expect(h.rules).toHaveLength(1)
      // 2. Guarded git push: must have guard != null and rule == null
      pending = h.agent.pending()
      expect(pending).toHaveLength(1)
      expect(pending[0].ask.guard).toBe('git push')
      expect(pending[0].ask.rule).toBeNull()
      h.agent.permit(thread, { id: pending[0].ask.id, decision: 'deny' })

      await h.clock.advance(120)
      // 3. AskUserQuestion
      pending = h.agent.pending()
      expect(pending).toHaveLength(1)
      expect(pending[0].ask.kind).toBe('question')
      h.agent.permit(thread, {
        id: pending[0].ask.id,
        decision: 'allow',
        answers: { 'Which roof profile should we use?': ['Steep gable'] }
      })

      await h.clock.advanceAll()
      await vi.waitFor(() => expect(h.agent.state().threads[thread].status).toBe('idle'))
      const msgs = threadMsgs(h.events, thread)
      expect(
        msgs.some((m) => m.type === 'tool-result' && m.error && m.text.includes('denied'))
      ).toBe(true)
      expect(msgs.some((m) => m.type === 'tool-result' && m.text.includes('Steep gable'))).toBe(
        true
      )

      // Second run: the Bash step auto-allows via stored Always rule, jumping straight to guarded git push!
      const sessionId = h.agent.state().threads[thread].sessionId!
      await h.agent.send(thread, {
        provider: 'claude',
        build: 'tower',
        text: 'Run again with Always rule active',
        resume: { provider: 'claude', id: sessionId },
        model: 'sonnet',
        effort: null,
        mode: 'default'
      })
      await h.clock.advance(120)
      pending = h.agent.pending()
      expect(pending).toHaveLength(1)
      expect(pending[0].ask.guard).toBe('git push')

      // Interrupt while approval is pending -> clears ask queue and returns to idle
      await h.agent.interrupt(thread)
      expect(h.agent.pending()).toHaveLength(0)
      expect(h.agent.state().threads[thread].status).toBe('idle')
      expect(threadAsks(h.events, thread).some((a) => 'done' in a)).toBe(true)
    } finally {
      h.dispose()
    }
  })

  it('replays multi-round plan revision feedback and edited plan approval with mode switch', async () => {
    const root = makeRoot()
    const h = createReplayHarness(root, { spec: 'plan-revision' })
    const thread = '00000000-0000-4000-8000-000000000033'
    try {
      await h.agent.send(thread, {
        provider: 'claude',
        build: 'tower',
        text: 'Plan a medieval gatehouse',
        resume: null,
        model: 'sonnet',
        effort: null,
        mode: 'plan'
      })
      await h.clock.advance(40)

      // Initial ExitPlanMode ask
      const firstAsk = h.agent.pending()[0]?.ask
      expect(firstAsk?.kind).toBe('plan')
      expect(String(firstAsk?.input.plan)).toContain('# Plan for tower')

      // Deny with revision feedback
      h.agent.permit(thread, {
        id: firstAsk!.id,
        decision: 'deny',
        feedback: 'Add a portcullis arch and brazier alcoves'
      })
      await h.clock.advance(40)

      // Revised plan incorporates the feedback
      const secondAsk = h.agent.pending()[0]?.ask
      expect(secondAsk?.kind).toBe('plan')
      expect(String(secondAsk?.input.plan)).toContain('Add a portcullis arch and brazier alcoves')

      // Approve with editedPlan and switch to acceptEdits mode
      h.agent.permit(thread, {
        id: secondAsk!.id,
        decision: 'allow',
        mode: 'acceptEdits',
        editedPlan: '# Approved Custom Plan\n1. Portcullis + twin towers.'
      })
      await h.clock.advanceAll()
      await vi.waitFor(() => expect(h.agent.state().threads[thread].status).toBe('idle'))
      expect(h.agent.state().threads[thread].mode).toBe('acceptEdits')
      const msgs = threadMsgs(h.events, thread)
      expect(msgs.some((m) => m.type === 'tool-result' && m.text.includes('user edits'))).toBe(true)
      expect(existsSync(join(h.workspace, 'builds/tower/out/draft_plan.prefab.json'))).toBe(true)
    } finally {
      h.dispose()
    }
  })

  it('replays Python build failure traceback and second-turn recovery', async () => {
    const root = makeRoot()
    const h = createReplayHarness(root, { spec: 'python-failure' })
    const thread = '00000000-0000-4000-8000-000000000044'
    try {
      await h.agent.send(thread, {
        provider: 'claude',
        build: 'tower',
        text: 'Generate roof draft',
        resume: null,
        model: 'sonnet',
        effort: null
      })
      await h.clock.advanceAll()
      await vi.waitFor(() => expect(h.agent.state().threads[thread].status).toBe('idle'))

      const turn1Msgs = threadMsgs(h.events, thread)
      const failedResult = turn1Msgs.find((m) => m.type === 'tool-result' && m.error)
      expect(failedResult?.type).toBe('tool-result')
      if (failedResult?.type === 'tool-result') {
        expect(failedResult.text).toContain('Traceback (most recent call last):')
        expect(failedResult.text).toContain('Unknown Hytale block id')
        const events = failedResult.events ?? extractBuildEvents(failedResult.text)
        expect(events.some((e) => e.event === 'stage')).toBe(true)
      }
      expect(turn1Msgs.some((m) => m.type === 'turn-end' && m.error)).toBe(true)

      // Follow-up turn fixes the error and produces draft_fixed.prefab.json
      const sessionId = h.agent.state().threads[thread].sessionId!
      await h.agent.send(thread, {
        provider: 'claude',
        build: 'tower',
        text: 'Fix the typo and rebuild',
        resume: { provider: 'claude', id: sessionId },
        model: 'sonnet',
        effort: null
      })
      await h.clock.advanceAll()
      await vi.waitFor(() => expect(h.agent.state().threads[thread].status).toBe('idle'))
      expect(existsSync(join(h.workspace, 'builds/tower/out/draft_fixed.prefab.json'))).toBe(true)
    } finally {
      h.dispose()
    }
  })

  it('replays concurrent variant lanes with staggered timing, lane-guard enforcement, and isolated lane interruption', async () => {
    const root = makeRoot()
    const h = createReplayHarness(root, { spec: 'concurrent-variants', variantCap: 3 })
    try {
      await h.variants.start({
        build: 'tower',
        from: null,
        model: 'sonnet',
        effort: null,
        mode: 'auto',
        lanes: [
          { lane: 'A', text: 'Tall stone spire' },
          { lane: 'B', text: 'Wide timber belfry' },
          { lane: 'C', text: 'Octagonal lantern keep' }
        ]
      })

      expect(h.variants.state().A.status).toBe('running')
      expect(h.variants.state().B.status).toBe('running')
      expect(h.variants.state().C.status).toBe('running')

      // Advance partially so lane B is still running, then interrupt ONLY lane B
      await h.clock.advance(45)
      expect(h.variants.state().B.status).toBe('running')
      await h.variants.interrupt('B')
      expect(h.variants.state().B.status).toBe('idle')

      // Finish lanes A and C cleanly
      await h.clock.advanceAll()
      expect(h.variants.state().A.status).toBe('idle')
      expect(h.variants.state().C.status).toBe('idle')
      expect(existsSync(join(h.workspace, 'builds/tower/out/variant_A.prefab.json'))).toBe(true)
      expect(existsSync(join(h.workspace, 'builds/tower/out/variant_C.prefab.json'))).toBe(true)

      const laneAMsgs = h.variantEvents
        .filter((e) => e.channel === 'variant:msg')
        .map((e) => e.payload as LaneEvent<AgentMsg>)
        .filter((p) => p.lane === 'A')
        .map((p) => p.data)
      expect(
        laneAMsgs.some((m) => {
          if (m.type !== 'tool-result') return false
          const events = m.events ?? extractBuildEvents(m.text)
          return events.some(
            (ev) => ev.event === 'wrote' && ev.path.endsWith('variant_A.prefab.json')
          )
        })
      ).toBe(true)

      // Verify laneGuard blocks cross-lane writes via follow-up send on lane A
      await h.variants.send('A', '@replay:lane-violation')
      await h.clock.advanceAll()
      const violationMsgs = h.variantEvents
        .filter((e) => e.channel === 'variant:msg')
        .map((e) => e.payload as LaneEvent<AgentMsg>)
        .filter((p) => p.lane === 'A')
        .map((p) => p.data)
      expect(
        violationMsgs.some(
          (m) =>
            m.type === 'tool-result' && m.error && m.text.includes('variant A writes only its own')
        )
      ).toBe(true)
    } finally {
      h.dispose()
    }
  })

  it('replays mid-stream transport disconnects cleanly and allows resuming the session', async () => {
    const root = makeRoot()
    const h = createReplayHarness(root, { spec: 'disconnect' })
    const thread = '00000000-0000-4000-8000-000000000055'
    try {
      await h.agent.send(thread, {
        provider: 'claude',
        build: 'tower',
        text: 'Start a build that disconnects',
        resume: null,
        model: 'sonnet',
        effort: null
      })
      const sessionId = h.agent.state().threads[thread].sessionId!
      await h.clock.advanceAll()

      const states = threadStates(h.events, thread)
      expect(states.at(-1)?.status).toBe('off')
      expect(states.at(-1)?.error).toContain('simulated replay disconnect')

      // Partial history before disconnect is preserved and resumable
      const ref = { provider: 'claude' as const, id: sessionId }
      const historyBefore = await h.agent.history(ref)
      expect(historyBefore.some((m) => m.type === 'tool' && m.name === 'Bash')).toBe(true)

      // Resuming recovers cleanly and produces draft_resumed.prefab.json
      await h.agent.send(thread, {
        provider: 'claude',
        build: 'tower',
        text: 'Resume after disconnect',
        resume: ref,
        model: 'sonnet',
        effort: null
      })
      await h.clock.advanceAll()
      await vi.waitFor(() => expect(h.agent.state().threads[thread].status).toBe('idle'))
      expect(existsSync(join(h.workspace, 'builds/tower/out/draft_resumed.prefab.json'))).toBe(true)
    } finally {
      h.dispose()
    }
  })

  it('preserves selected provider capability boundaries and supports custom JSON fixture loading', async () => {
    const root = makeRoot()
    const customDir = join(root, 'fixtures')
    mkdirSync(customDir, { recursive: true })
    const customFile = join(customDir, 'custom.json')
    writeFileSync(
      customFile,
      JSON.stringify({
        version: 1,
        name: 'custom-json',
        defaultDelayMs: 5,
        turns: [
          {
            steps: [
              { kind: 'text', text: 'Custom response with sk-ant-secret1234567890' },
              { kind: 'turn-end', text: 'done' }
            ]
          }
        ]
      })
    )
    const loaded = loadReplayFixtureFromPath(customFile)
    expect(loaded.name).toBe('custom-json')
    expect(loaded.turns[0].steps[0]).toMatchObject({
      kind: 'text',
      text: expect.stringContaining('<REDACTED_ANTHROPIC_KEY>')
    })

    // Antigravity replay enforces Antigravity's capability limits (no variants, no rewind)
    const agy = createReplayHarness(root, {
      provider: 'antigravity',
      spec: customFile
    })
    try {
      expect(agy.agent.capabilities.variants).toBe(false)
      expect(agy.agent.capabilities.rewind).toBe(false)
      await expect(
        agy.variants.start({
          build: 'tower',
          from: null,
          model: null,
          effort: null,
          lanes: [{ lane: 'A', text: 'nope' }]
        })
      ).rejects.toThrow(/isolate parallel variant edits/)

      const thread = '00000000-0000-4000-8000-000000000066'
      await agy.agent.send(thread, {
        provider: 'antigravity',
        build: 'tower',
        text: 'Hello custom fixture',
        resume: null,
        model: null,
        effort: null
      })
      await agy.clock.advanceAll()
      const msgs = threadMsgs(agy.events, thread)
      expect(
        msgs.some((m) => m.type === 'text' && m.text.includes('<REDACTED_ANTHROPIC_KEY>'))
      ).toBe(true)
    } finally {
      agy.dispose()
    }
  })

  it('supports catalog prompt routing and instant timed clock mode', async () => {
    const root = makeRoot()
    const timedClock = createTimedClock({ timeScale: 0 })
    const h = createReplayHarness(root, {
      spec: 'default',
      replayConfig: { clock: timedClock }
    })
    const thread = '00000000-0000-4000-8000-000000000077'
    try {
      await h.agent.send(thread, {
        provider: 'claude',
        build: 'tower',
        text: '@replay:python-failure trigger traceback',
        resume: null,
        model: 'sonnet',
        effort: null
      })
      await vi.waitFor(() => expect(h.agent.state().threads[thread].status).toBe('idle'))
      expect(
        threadMsgs(h.events, thread).some(
          (m) => m.type === 'tool-result' && m.error && m.text.includes('ValueError')
        )
      ).toBe(true)
    } finally {
      h.dispose()
    }
  })

  it('manual clock aborts pending sleeps deterministically', async () => {
    const clock = createManualClock()
    const ac = new AbortController()
    const p = clock.sleep(100, ac.signal)
    expect(clock.pendingCount()).toBe(1)
    ac.abort()
    await expect(p).rejects.toThrow(/aborted/i)
    expect(clock.pendingCount()).toBe(0)
  })
})
