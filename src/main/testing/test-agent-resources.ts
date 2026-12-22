import { mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { SettingsSchema, type Provider, type Settings } from '@shared/api'
import { ProviderAgent } from '../agent/provider-agent'
import { VariantService } from '../agent/variants'
import { createManualClock, type ManualReplayClock } from '../agent/replay-clock'
import type { ReplayConfig, ReplaySpec } from '../agent/replay-proxy'
import { buildSyntheticPrefabJson } from '../agent/replay-agent'
import { ReviewService } from '../services/review-service'
import { ReviewQueue } from '../workspace/review'

/** Unit tests use a minimal resource contract, without a private engine distribution. */
export function fixtureResources(root: string): string {
  const resources = join(root, 'resources')
  for (const [file, text] of Object.entries({
    'CLAUDE.md': 'Fixture workflow: docs/pipeline.md',
    '.claude/skills/hy-build/SKILL.md': 'Fixture build checklist.',
    '.claude/agents/render-critic.md': '---\nname: fixture\n---\nverdict: ready to show | fix first'
  })) {
    const target = join(resources, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text)
  }
  return resources
}

/** Creates an isolated synthetic Hytale workspace with build folders and optional valid `.prefab.json` artifacts. */
export function fixtureWorkspace(
  root: string,
  builds: readonly string[] = ['tower'],
  opts?: { withPrefab?: boolean }
): string {
  const workspace = join(root, 'workspace')
  for (const name of builds) {
    const dir = join(workspace, 'builds', ...name.split('/'))
    mkdirSync(join(dir, 'out'), { recursive: true })
    writeFileSync(join(dir, 'build.py'), `# Fixture build ${name}\nVERSION = "initial"\n`)
    writeFileSync(
      join(dir, 'DESIGN.md'),
      `# ${name}\n\n## Status\n- Current version: initial draft\n`
    )
    if (opts?.withPrefab) {
      writeFileSync(join(dir, 'out', 'initial.prefab.json'), buildSyntheticPrefabJson('v1'))
    }
  }
  return workspace
}

export interface ReplayHarness {
  root: string
  workspace: string
  resources: string
  settings: Settings
  clock: ManualReplayClock
  agent: ProviderAgent
  variants: VariantService
  reviews: ReviewQueue
  reviewService: ReviewService
  events: { channel: string; payload: unknown }[]
  variantEvents: { channel: string; payload: unknown }[]
  rules: { build: string; rule: string }[]
  dispose(): void
}

/**
 * Builds an isolated, deterministic replay harness backed by the real `ProviderAgent`,
 * `VariantService`, `AgentCheckpoints`, `ToolOutputStore`, and `ManualReplayClock`.
 */
export function createReplayHarness(
  root: string,
  options?: {
    provider?: Provider
    spec?: ReplaySpec
    builds?: readonly string[]
    withPrefab?: boolean
    variantCap?: number
    persist?: boolean
    seed?: number
    replayConfig?: Partial<ReplayConfig>
  }
): ReplayHarness {
  const resources = fixtureResources(root)
  const workspace = fixtureWorkspace(root, options?.builds ?? ['tower'], {
    withPrefab: options?.withPrefab
  })
  const provider = options?.provider ?? 'claude'
  const clock = createManualClock()
  const settings: Settings = SettingsSchema.parse({
    workspace,
    resources,
    cache: join(root, 'cache'),
    python: '',
    pack: '',
    claude: '',
    provider,
    variantCap: options?.variantCap ?? 3
  })
  const events: { channel: string; payload: unknown }[] = []
  const variantEvents: { channel: string; payload: unknown }[] = []
  const rules: { build: string; rule: string }[] = []
  const reviews = new ReviewQueue(() => {})
  const reviewService = new ReviewService({
    workspace: () => workspace,
    queue: reviews
  })
  const replay: ReplayConfig = {
    spec: options?.spec ?? 'default',
    clock,
    persist: options?.persist ?? false,
    seed: options?.seed ?? 16,
    ...options?.replayConfig
  }
  const agent = new ProviderAgent(
    {
      settings: () => settings,
      apiKey: () => null,
      emit: (channel, payload) => {
        events.push({ channel, payload })
      },
      addRule: (build, rule) => {
        rules.push({ build, rule })
        const cur = settings.agentAllow[build] ?? []
        if (!cur.includes(rule)) {
          settings.agentAllow = { ...settings.agentAllow, [build]: [...cur, rule] }
        }
      },
      tools: {
        show: async () => {},
        sheet: async () => {},
        status: () => ({ tab: 'workspace', reviews: reviewService.pendingReviews() }),
        versions: (build) => reviewService.listVersions(build),
        ask: (req, signal) => reviewService.askReview(req, signal),
        requestReview: (req, signal) => reviewService.requestReview(req, signal),
        logRound: async (build, markdown) => {
          await reviewService.logRound({ build, markdown })
        }
      }
    },
    join(root, 'providers'),
    async () => {},
    { allowReplay: true, replay }
  )
  const variants = new VariantService(
    (lane, emit) => agent.lane(lane, emit),
    () => agent.selected,
    (channel, payload) => {
      variantEvents.push({ channel, payload })
    },
    () => settings.variantCap
  )
  return {
    root,
    workspace,
    resources,
    settings,
    clock,
    agent,
    variants,
    reviews,
    reviewService,
    events,
    variantEvents,
    rules,
    dispose: () => {
      variants.reset()
      agent.dispose()
    }
  }
}
