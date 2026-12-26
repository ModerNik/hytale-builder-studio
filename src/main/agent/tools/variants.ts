import { existsSync } from 'fs'
import { setTimeout as sleep } from 'timers/promises'
import { z } from 'zod'
import type { VariantAct, VariantStart } from '@shared/api'
import { refsText } from '@shared/refs'
import { LETTERS, laneFiles, lanePrompt } from '@shared/variants'
import { toolPath } from '../../workspace/paths'
import { buildDir } from '../../workspace/projects'
import { listRefs } from '../../workspace/refs'
import { defineTool, text, type BuildDeps, type StudioTool } from '../studio-tool'
import type { LaneReport } from '../variants'

const act = (b: BuildDeps, a: VariantAct): void => b.broadcast('variant:act', a)
const working = (l: LaneReport): boolean => l.state === 'running' || l.state === 'waiting'
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function laneOf(b: BuildDeps, build: string, variant: string): LaneReport {
  const lane = b.variants.round(build).find((l) => l.lane === variant)
  if (!lane) throw new Error(`no variant ${variant} of ${build}`)
  return lane
}

export const variantTools: StudioTool[] = [
  defineTool({
    name: 'start_variants',
    mcpName: 'start_variants',
    description:
      'Draft several variants of a build in parallel, when the user asks for variants: one agent session per direction, ' +
      'named A, B, C… Each copies builds/<build>/<script>.py to <script>_<letter>.py and builds out/<script>_<letter>.prefab.json. ' +
      'They do not see this conversation, so brief must hold everything they need: the goal, the constraints, what to keep. ' +
      'directions: what each variant tries, one entry per variant. script: the drawing without .py, build by default. ' +
      'refs: ids from the reference board to attach. Returns at once; then call variant_status with wait. ' +
      'Refused while variants of this build still run.',
    shape: {
      build: z.string(),
      brief: z.string().trim().min(1),
      directions: z.array(z.string().trim().min(1)).min(2).max(LETTERS.length),
      script: z
        .string()
        .regex(/^[\w-]+$/)
        .optional(),
      refs: z.array(z.string()).optional()
    },
    requiresApproval: true,
    async run(d, { build, brief, directions, script = 'build', refs = [] }, _signal, caller) {
      const b = d.build
      await b.ready('variants')
      b.runtimeIdle()
      const { workspace } = b.settings()
      buildDir(workspace, build)
      const source = `builds/${build}/${script}.py`
      if (!existsSync(toolPath(workspace, source))) throw new Error(`no such script: ${source}`)
      const board = refs.length ? listRefs(toolPath(workspace, `builds/${build}/refs`)) : []
      const attached = refs.map((id) => {
        const ref = board.find((r) => r.id === id)
        if (!ref) throw new Error(`no ref ${id}`)
        return ref
      })
      if (b.variants.busy(build))
        throw new Error(
          `variants of ${build} are still running: wait with variant_status or end them with stop_variants`
        )

      const full = attached.length ? `${brief}\n\n${refsText(build, attached)}` : brief
      const lanes = directions.map((direction, i) => ({
        lane: LETTERS[i],
        text: lanePrompt(LETTERS[i], directions.length, build, script, full, direction)
      }))
      const provider = b.variants.provider()
      const round: VariantStart = {
        build,
        lanes,
        from: null, // the calling conversation is mid-turn
        ...(caller?.provider === provider
          ? {
              model: caller.model,
              effort: caller.effort,
              speed: caller.speed,
              mode: caller.mode
            }
          : { model: provider === 'claude' ? 'sonnet' : null, effort: null, mode: 'default' })
      }
      b.variants.check(round) // before the last round's transcripts go
      b.variants.closeAll(build)
      act(b, {
        build,
        act: 'start',
        prompts: Object.fromEntries(lanes.map((l) => [l.lane, l.text])),
        round: {
          part: script,
          brief,
          forked: false,
          tries: Object.fromEntries(lanes.map((l, i) => [l.lane, directions[i]]))
        }
      })
      try {
        await b.variants.start(round)
      } catch (e) {
        const started = b.variants.round(build).filter((l) => l.state !== 'failed')
        for (const { lane } of lanes)
          if (!started.some((l) => l.lane === lane))
            act(b, { build, act: 'error', lane, error: message(e) })
        throw new Error(
          `${message(e)} (variants that had already started go on: see variant_status)`,
          { cause: e }
        )
      }
      return text(
        `started ${lanes.map((l, i) => `${l.lane}: ${directions[i]}`).join('; ')}\n` +
          'The user can watch them and answer their permission cards on the Variants screen. ' +
          'Call variant_status with wait: true to get the results.'
      )
    }
  }),
  defineTool({
    name: 'variant_status',
    mcpName: 'variant_status',
    description:
      'The variants of a build: state (running, waiting for the user’s permission, done, failed, stopped), the newest ' +
      'prefab named for each one (it can be from an earlier round until the variant builds), and its last reply. ' +
      'wait: true returns only when none runs any more. To let the user compare the files, pass them to request_review.',
    shape: { build: z.string(), wait: z.boolean().optional() },
    async run(d, { build, wait }, signal) {
      const b = d.build
      await b.ready('browse')
      buildDir(b.settings().workspace, build)
      while (wait && b.variants.busy(build)) await sleep(1000, undefined, { signal })
      const lanes = b.variants.round(build)
      if (!lanes.length) return text(`no variants of ${build} were started`)
      const versions = (await b.versions(build)).map((path) => ({ path }))
      return text(
        lanes.map(({ lane, state, error, said }) => ({
          variant: lane,
          state: state === 'waiting' ? 'waiting for the user’s permission' : state,
          error,
          file: laneFiles(versions, [lane])[0] ?? null,
          reply: said ?? null
        }))
      )
    }
  }),
  defineTool({
    name: 'message_variant',
    mcpName: 'message_variant',
    description:
      'Send a follow-up to one variant, which goes on in its own session. Only when it is not running: wait for it or ' +
      'stop it first. Then call variant_status with wait.',
    shape: { build: z.string(), variant: z.enum(LETTERS), text: z.string().trim().min(1) },
    requiresApproval: true,
    async run(d, { build, variant, text: said }) {
      const b = d.build
      const { provider } = laneOf(b, build, variant)
      await b.ready('variants', { ...b.settings(), provider })
      b.runtimeIdle()
      // the screen's composer sends only between turns too: a second turn/start can end a working Codex session
      if (working(laneOf(b, build, variant)))
        throw new Error(
          `variant ${variant} is still running: wait with variant_status or end it with stop_variants`
        )
      act(b, { build, act: 'send', lane: variant, text: said })
      try {
        await b.variants.send(build, variant, said)
      } catch (e) {
        act(b, { build, act: 'error', lane: variant, error: message(e) })
        throw e
      }
      return text(`sent to variant ${variant}`)
    }
  }),
  defineTool({
    name: 'stop_variants',
    mcpName: 'stop_variants',
    description:
      'Stop one running variant of a build, or all of them without variant. Their files stay, and message_variant can ' +
      'continue a stopped one.',
    shape: { build: z.string(), variant: z.enum(LETTERS).optional() },
    async run(d, { build, variant }) {
      const b = d.build
      await b.ready('browse')
      const lanes = (variant ? [laneOf(b, build, variant)] : b.variants.round(build))
        .filter(working)
        .map((l) => l.lane)
      if (!lanes.length) return text('nothing to stop: not running')
      await Promise.all(
        lanes.map((lane) => {
          act(b, { build, act: 'stop', lane })
          return b.variants.interrupt(build, lane)
        })
      )
      return text(`stopping ${lanes.join(', ')}`)
    }
  })
]
