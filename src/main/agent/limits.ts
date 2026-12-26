// Plan limits as Claude Code and Codex report them, in one shape for the Usage limits dialog.
import type { SDKControlGetUsageResponse } from '@anthropic-ai/claude-agent-sdk'
import type { ProviderUsage, UsageLimit } from '@shared/api'

export interface CodexRateLimit {
  limitId: string | null
  limitName: string | null
  primary: CodexWindow | null
  secondary: CodexWindow | null
  planType: string | null
}
interface CodexWindow {
  usedPercent: number
  windowDurationMins: number | null
  resetsAt: number | null // seconds
}
export interface CodexRateLimits {
  rateLimits: CodexRateLimit
  rateLimitsByLimitId?: Record<string, CodexRateLimit> | null
}

const planName = (plan: string | null | undefined): string | null =>
  plan ? plan[0].toUpperCase() + plan.slice(1).replaceAll('_', ' ') : null

export function claudeLimits(u: SDKControlGetUsageResponse): ProviderUsage {
  const r = u.rate_limits
  // Claude Code answers a read that failed (offline, 429) without an error, only with no limits
  if (u.rate_limits_available && !r) throw new Error('Claude didn’t answer. Try again later.')
  const limits = new Map<string, UsageLimit>()
  const add = (
    name: string,
    w: { utilization: number | null; resets_at: string | null } | null | undefined
  ): void => {
    if (!w || w.utilization === null) return
    limits.set(name, {
      name,
      used: Math.round(w.utilization),
      resetsAt: (w.resets_at && Date.parse(w.resets_at)) || null
    })
  }
  add('5-hour limit', r?.five_hour)
  add('Weekly limit', r?.seven_day)
  add('Weekly limit, Opus', r?.seven_day_opus)
  add('Weekly limit, Sonnet', r?.seven_day_sonnet)
  for (const m of r?.model_scoped ?? []) add(`Weekly limit, ${m.display_name}`, m)
  return { plan: planName(u.subscription_type), limits: [...limits.values()] }
}

const windowName = (mins: number | null): string =>
  !mins
    ? 'Limit'
    : mins === 7 * 1440
      ? 'Weekly limit'
      : mins % 1440 === 0
        ? `${mins / 1440}-day limit`
        : `${Math.max(1, Math.round(mins / 60))}-hour limit`

export function codexLimits(r: CodexRateLimits): ProviderUsage {
  const buckets = Object.values(r.rateLimitsByLimitId ?? {})
  return {
    plan: planName(r.rateLimits.planType),
    limits: (buckets.length ? buckets : [r.rateLimits]).flatMap((b) =>
      [b.primary, b.secondary].flatMap((w) =>
        w
          ? {
              name: windowName(w.windowDurationMins) + (b.limitName ? `, ${b.limitName}` : ''),
              used: Math.round(w.usedPercent),
              resetsAt: w.resetsAt ? w.resetsAt * 1000 : null
            }
          : []
      )
    )
  }
}
