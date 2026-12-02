import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { cellBlockId } from '@shared/hytale-edits'
import { splitStateBlockId } from '@shared/hytale-math'
import { DEFAULT_HYTALE_PATCHLINE } from '@shared/hytale'
import { resourceUrl } from '@/shared/lib/urls'

/** The block's mean texture colour, from the cached Hytale pack (falling back to the resource dir). */
export function useBlockColors(
  patchline: string = DEFAULT_HYTALE_PATCHLINE
): UseQueryResult<Record<string, number[]>> {
  return useQuery({
    queryKey: ['block_colors', patchline],
    queryFn: async () => {
      for (const url of [
        `hypack://colors/${encodeURIComponent(patchline)}.json`,
        resourceUrl('lib/hyb/data/block_colors.json')
      ]) {
        try {
          const r = await fetch(url)
          if (!r.ok) continue
          const data = (await r.json()) as { colors?: Record<string, number[]> }
          if (data?.colors) return data.colors
        } catch {
          // try fallback
        }
      }
      return {}
    },
    staleTime: 60_000
  })
}

/** A lookup of a block's CSS colour for the kit's Swatch and BlockChip; accepts Hytale IDs or encoded cell states. */
export function useBlockColor(patchline?: string): (id: string) => string | null {
  const colors = useBlockColors(patchline).data
  return (id) => blockColor(colors, id)
}

/** A block's CSS colour from the measured colours, or null when it has none. */
export function blockColor(
  colors: Record<string, number[]> | undefined,
  id: string
): string | null {
  if (!colors || !id) return null
  const raw = cellBlockId(id).replace(/^minecraft:/, '').split('[')[0]
  const c =
    colors[raw] ??
    colors[splitStateBlockId(raw).baseId] ??
    colors[`minecraft:${raw}`]
  return c ? `rgb(${c.map((v) => Math.round(v * 255)).join(',')})` : null
}
