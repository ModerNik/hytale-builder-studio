import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { Provider, ProviderDiagnostic, ProviderUsage, UsageLimit } from '@shared/api'
import { PROVIDERS } from '@shared/constants'
import { queryClient, studio } from '@/shared/api/studio'
import { useAvailability } from '@/entities/availability/model/availability'
import { useProviderChecks } from './composer'

const limitsQuery = (
  provider: Provider
): {
  queryKey: readonly ['agent-limits', Provider]
  queryFn: () => Promise<ProviderUsage>
  staleTime: number
} => ({
  queryKey: ['agent-limits', provider],
  queryFn: () => studio.agent.limits(provider),
  staleTime: 60_000
})

/** Whether any provider is connected. The full check starts every CLI, so it runs only when the main one is not. */
export function useProviderConnected(enabled: boolean): boolean {
  const main = useAvailability().data?.features.ai.ok
  const checks = useProviderChecks(enabled && main === false).data
  return !!main || !!checks?.some((c) => c.ok)
}

export const useProviderLimits = (
  provider: Provider,
  enabled: boolean
): UseQueryResult<ProviderUsage> => useQuery({ ...limitsQuery(provider), enabled })

export type ProviderLimits = {
  provider: Provider
  check?: ProviderDiagnostic // absent while the check runs
  usage?: ProviderUsage
  error: Error | null
}
/** Every provider's limits, `first` on top; a provider that is not connected is not asked. */
export function useAllLimits(first: Provider): { providers: ProviderLimits[]; updated?: number } {
  const checks = useProviderChecks()
  const order = [first, ...PROVIDERS.filter((p) => p !== first)]
  const checkOf = (p: Provider): ProviderDiagnostic | undefined =>
    checks.data?.find((c) => c.provider === p)
  const lists = useQueries({
    queries: order.map((p) => ({ ...limitsQuery(p), enabled: !!checkOf(p)?.ok }))
  })
  const times = lists.flatMap((l) => (l.data ? [l.dataUpdatedAt] : []))
  return {
    providers: order.map((provider, i) => ({
      provider,
      check: checkOf(provider),
      usage: lists[i].data,
      error: lists[i].error ?? checks.error
    })),
    updated: times.length ? Math.min(...times) : undefined
  }
}

export const refreshLimits = async (): Promise<void> => {
  await queryClient.invalidateQueries({ queryKey: ['provider-checks'] })
  await queryClient.invalidateQueries({ queryKey: ['agent-limits'] })
}

/** The limit closest to running out. */
export const topLimit = (limits: UsageLimit[] = []): UsageLimit | undefined =>
  limits.toSorted((a, b) => b.used - a.used)[0]

/** Amber from 75%, red from 90%: the same steps for context and plan limits. */
export const usageTone = (percent: number): 'accent' | 'warning' | 'danger' =>
  percent >= 90 ? 'danger' : percent >= 75 ? 'warning' : 'accent'

export function formatReset(at: number, now: number): string {
  const minutes = Math.ceil((at - now) / 60_000)
  if (minutes <= 0) return 'Resets now'
  if (minutes < 24 * 60) {
    const hours = Math.floor(minutes / 60)
    return `Resets in ${hours ? `${hours}h ` : ''}${minutes % 60}m`
  }
  // from six days on a weekday alone could mean today
  const day: Intl.DateTimeFormatOptions =
    minutes < 6 * 24 * 60 ? { weekday: 'long' } : { month: 'short', day: 'numeric' }
  return `Resets ${new Intl.DateTimeFormat(undefined, { ...day, hour: '2-digit', minute: '2-digit' }).format(at)}`
}
