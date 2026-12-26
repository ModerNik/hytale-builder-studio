// What the Variants screen does: the agent models, starting a round, and each lane's send, stop and permit.
import { useState } from 'react'
import { toast } from 'sonner'
import type { AgentMode, Permit, Provider, Ref } from '@shared/api'
import { lanePrompt, type LETTERS } from '@shared/variants'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { studio } from '@/shared/api/studio'
import { busy, requestAgentPrefs, useAgent } from '@/features/agent-chat/model/agent'
import {
  addError,
  addUser,
  begin,
  stopVariantLane,
  useVariants
} from '@/features/agent-chat/model/variants'
import { refsText } from '@/entities/ref/model/refs'

type Round = {
  brief: string
  part: string
  count: number
  letters: (typeof LETTERS)[number][]
  dirs: string[]
  attached: Ref[]
  fork: boolean
  forkable: string | null
  provider: Provider
  mode: AgentMode
}

/** Starts a round: closes the old lanes, then one agent session per letter. */
export function useStartVariants(
  build: string,
  onStarted: () => void
): {
  starting: boolean
  start: (o: Round) => Promise<void>
} {
  const [starting, setStarting] = useState(false)
  const start = async ({
    brief,
    part,
    count,
    letters,
    dirs,
    attached,
    fork,
    forkable,
    provider,
    mode
  }: Round): Promise<void> => {
    const text = attached.length ? `${brief.trim()}\n\n${refsText(build, attached)}` : brief.trim()
    const prompts = Object.fromEntries(
      letters.map((l, i) => [l, lanePrompt(l, count, build, part, text, dirs[i])])
    )
    const tries = Object.fromEntries(letters.map((l, i) => [l, dirs[i].trim()]))
    setStarting(true)
    let began = false
    try {
      const { model, effort, speed } = await requestAgentPrefs(provider)
      // an agent can start a round while this form is open
      const lanes = Object.values(useVariants.getState().builds[build]?.lanes ?? {})
      if (lanes.some((l) => l.state && busy(l.state)))
        throw new Error('Variants of this build are still running. Wait for them or stop them.')
      await studio.variants.close(build)
      if (useAgent.getState().primary.provider !== provider)
        throw new Error('The provider changed. Start variants again.')
      begin(build, prompts, { part, brief: brief.trim(), forked: fork && !!forkable, tries })
      began = true
      onStarted()
      await studio.variants.start({
        build,
        lanes: letters.map((lane) => ({ lane, text: prompts[lane] })),
        from: fork ? forkable : null,
        model,
        effort,
        speed,
        mode
      })
    } catch (e) {
      if (began) {
        // the lanes that had already started go on; main knows them before their events arrive here
        const started = (await studio.variants.state()).filter(
          (l) => l.build === build && l.data.build
        )
        const { lanes } = useVariants.getState().builds[build]
        for (const l of letters)
          if (lanes[l].lastOutcome !== 'canceled' && !started.some((s) => s.lane === l))
            addError(build, l, e)
      } else toast.error('Couldn’t start variants. ' + errorMessage(e))
    } finally {
      setStarting(false)
    }
  }
  return { starting, start }
}

export const sendToLane = (build: string, lane: string, t: string): void => {
  addUser(build, lane, t)
  studio.variants.send(build, lane, t).catch((e) => addError(build, lane, e))
}

export const stopLane = (build: string, lane: string): void => void stopVariantLane(build, lane)

export const permitLane = (build: string, lane: string, p: Permit): void =>
  void studio.variants.permit(build, lane, p).catch((e) => toast.error(String(e)))
