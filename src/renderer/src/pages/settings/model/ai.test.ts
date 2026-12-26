import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ invalidate: vi.fn(), login: vi.fn() }))
vi.mock('@/shared/api/studio', () => ({
  queryClient: { invalidateQueries: mock.invalidate },
  studio: { agent: { login: mock.login } }
}))

import { useProviderActions } from './ai'

it('reads the usage limits again after a sign-in', async () => {
  let actions!: ReturnType<typeof useProviderActions>
  const Probe = (): null => {
    actions = useProviderActions()
    return null
  }
  renderToStaticMarkup(
    createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe))
  )
  await actions.action.mutateAsync('login')
  expect(mock.login).toHaveBeenCalledOnce()
  expect(mock.invalidate).toHaveBeenCalledWith({ queryKey: ['agent-limits'] })
})
