import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'

vi.mock('@/shared/api/studio', () => ({
  queryClient: {},
  studio: {
    availability: { onChanged: () => {} },
    runtime: { onEvent: () => {}, onState: () => {}, state: async () => null },
    agent: {
      state: async () => ({ primary: {}, threads: {} }),
      pending: async () => [],
      onState: () => {},
      onMsg: () => {},
      onAsk: () => {}
    }
  }
}))

import { useAllLimits } from '../model/limits'
import { UsageLimitsList } from './UsageLimitsDialog'

it('keeps the last numbers after a failed read, and calls a missing provider not connected', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(
    ['provider-checks'],
    [
      { provider: 'claude', ok: true, detail: '' },
      { provider: 'codex', ok: false, detail: '' }
    ]
  )
  const fail = (provider: string, message: string): Promise<void> =>
    client.prefetchQuery({
      queryKey: ['agent-limits', provider],
      queryFn: () => Promise.reject(new Error(message))
    })
  client.setQueryData(
    ['agent-limits', 'claude'],
    { plan: 'Max', limits: [{ name: 'Weekly limit', used: 78, resetsAt: null }] },
    { updatedAt: 1 } // stale, so it is read again
  )
  await fail('claude', 'Claude didn’t answer.')
  await fail('codex', 'Install Codex CLI first.')

  const List = (): ReactElement =>
    createElement(UsageLimitsList, { providers: useAllLimits('claude').providers.slice(0, 2) })
  const html = renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(List))
  )
  expect(html).toContain('>22% left<')
  expect(html).toContain('Couldn’t refresh the limits. Claude didn’t answer.')
  expect(html).toContain('Not connected')
  expect(html).not.toContain('Install Codex CLI first.')
})
