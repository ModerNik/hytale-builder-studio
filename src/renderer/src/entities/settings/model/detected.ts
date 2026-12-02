import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type {
  Detected,
  HytaleInstallation,
  HytaleModPackTarget,
  HytaleWorldTarget
} from '@shared/api'
import { studio } from '@/shared/api/studio'

/** What each empty settings path field resolves to on this machine (null = not found). */
export const useDetected = (): UseQueryResult<Detected> =>
  useQuery({ queryKey: ['detected'], queryFn: () => studio.settings.detected() })

/** Hytale patchlines installed on this machine, with their `Assets.zip` paths. */
export const useHytaleInstallations = (enabled = true): UseQueryResult<HytaleInstallation[]> =>
  useQuery({
    queryKey: ['hytale-installations'],
    queryFn: () => studio.hytale.installations(),
    enabled
  })

/** Local Hytale world save folders discovered in `UserData/Saves` and `data/<patchline>/Saves`. */
export const useHytaleWorlds = (enabled = true): UseQueryResult<HytaleWorldTarget[]> =>
  useQuery({
    queryKey: ['hytale-worlds'],
    queryFn: () => studio.hytale.worlds(),
    enabled
  })

/** Existing custom Asset Pack folders discovered inside Hytale `Mods/` directories. */
export const useHytaleMods = (enabled = true): UseQueryResult<HytaleModPackTarget[]> =>
  useQuery({
    queryKey: ['hytale-mods'],
    queryFn: () => studio.hytale.mods(),
    enabled
  })
