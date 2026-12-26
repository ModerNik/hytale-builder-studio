import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'

const views = vi.hoisted(() => vi.fn<(path: string) => Promise<string[]>>())
vi.mock('@/shared/api/studio', () => ({ studio: { render: { views } }, queryClient: {} }))
// these listen to the app as they load
vi.mock('@/entities/settings/model/settings', () => ({}))
vi.mock('@/entities/build/model/builds', () => ({}))
vi.mock('@/entities/block-edit/model/store', () => ({}))

import { sheetViewsQuery } from './useRenderExport'

it('reads the views of a sheet again when it is opened again', async () => {
  const item = { build: 'keep', path: 'builds/keep/out/proto_3d/sheet.png' }
  views.mockResolvedValueOnce(['iso_se.png']).mockResolvedValueOnce(['top.png'])
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const observer = new QueryObserver(client, sheetViewsQuery(item, true))
  const stop = observer.subscribe(() => undefined)
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(['iso_se.png']))
  observer.setOptions(sheetViewsQuery(item, false))
  observer.setOptions(sheetViewsQuery({ ...item }, true))
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(['top.png']))
  stop()
})
