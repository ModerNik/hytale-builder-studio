// The blocks, fluids and hitboxes of a build's Hytale patchline, from the cached pack catalog.
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { BlockCatalog } from '@shared/api'
import { studio } from '@/shared/api/studio'

export const useBlockCatalog = (patchline: string): UseQueryResult<BlockCatalog | null> =>
  useQuery({
    queryKey: ['blocks-catalog', patchline],
    queryFn: () => studio.blocks.catalog(patchline),
    staleTime: Infinity
  })
