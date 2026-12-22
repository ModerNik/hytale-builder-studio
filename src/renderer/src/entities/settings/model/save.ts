// Saving settings as they change, and what the app detects for empty fields.
import { useMutation, useQuery, type UseMutationResult } from '@tanstack/react-query'
import { queryClient, studio } from '@/shared/api/studio'
import { setShortcutOverrides } from '@/shared/lib/commands'
import { reloadWorkspace } from './settings'
import { useDetected } from '@/entities/settings/model/detected'
import type { Settings } from '@shared/api'

/** Settings that only take effect after the window reloads. */
const RELOAD_KEYS = [
  'provider',
  'claudeAuth',
  'codex',
  'gitBash',
  'ollamaEndpoint',
  'ollamaModel'
] as const
const HYTALE_ASSET_KEYS = ['hytaleHome', 'patchline', 'assetsZip', 'pack', 'extraPacks'] as const
const EXPORT_WORLD_KEYS = [
  'saves',
  'prefabs',
  'exportMode',
  'exportWorld',
  'exportModsDir',
  'exportAssetPack'
] as const
const TOOL_KEYS = [
  'python',
  'resources',
  'runtime',
  'runtimeHome',
  'cache',
  'assets',
  'browser',
  'git',
  'claude'
] as const

const sameSetting = (a: unknown, b: unknown): boolean =>
  a === b ||
  (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b))

/** Return only the query keys affected by the settings that changed between `prev` and `next`. */
export function affectedQueryKeys(prev: Settings, next: Settings): readonly (readonly string[])[] {
  const keys = new Map<string, readonly string[]>()
  const add = (...list: (readonly string[])[]): void => {
    for (const k of list) keys.set(k.join('\0'), k)
  }
  if (HYTALE_ASSET_KEYS.some((k) => !sameSetting(prev[k], next[k]))) {
    add(
      ['availability'],
      ['paths'],
      ['detected'],
      ['hytale-installations'],
      ['hytale-worlds'],
      ['hytale-mods'],
      ['hytale-pack'],
      ['blocks'],
      ['blocks-catalog'],
      ['block_colors'],
      ['worlds'],
      ['bridge'],
      ['prefabs']
    )
  }
  if (EXPORT_WORLD_KEYS.some((k) => !sameSetting(prev[k], next[k]))) {
    add(['availability'], ['paths'], ['detected'], ['hytale-worlds'], ['hytale-mods'], ['worlds'])
  }
  if (TOOL_KEYS.some((k) => !sameSetting(prev[k], next[k]))) {
    add(
      ['availability'],
      ['paths'],
      ['detected'],
      ['provider-checks'],
      ['runtime-diagnostics'],
      ['runtime-delivery'],
      ['agent-models']
    )
  }
  if (!sameSetting(prev.linter, next.linter)) {
    add(['lint'])
  }
  return [...keys.values()]
}

// saves run one after another, each on top of the last saved settings
let queue: Promise<unknown> = Promise.resolve()

/** Saves a change on its own: no Save button. */
export function useSaveSettings(): UseMutationResult<
  { prev: Settings; next: Settings },
  Error,
  Partial<Settings>
> {
  return useMutation({
    mutationKey: ['settings', 'save'],
    mutationFn: (patch: Partial<Settings>) => {
      const run = queue.then(async () => {
        const prev =
          queryClient.getQueryData<Settings>(['settings']) ?? (await studio.settings.get())
        const next = await studio.settings.set({ ...prev, ...patch })
        queryClient.setQueryData(['settings'], next)
        setShortcutOverrides(next.shortcuts)
        return { prev, next }
      })
      queue = run.catch(() => undefined)
      return run
    },
    onSuccess: ({ prev, next }) => {
      if (next.workspace !== prev.workspace) reloadWorkspace()
      else if (RELOAD_KEYS.some((key) => next[key] !== prev[key])) window.location.reload()
      else {
        for (const queryKey of affectedQueryKeys(prev, next)) {
          void queryClient.invalidateQueries({ queryKey })
        }
      }
    }
  })
}

export type PathKey = Exclude<
  keyof Settings,
  | 'agentAllow'
  | 'variantCap'
  | 'appearance'
  | 'linter'
  | 'shortcuts'
  | 'version'
  | 'importSource'
  | 'setup'
  | 'provider'
  | 'claudeAuth'
  | 'previousRuntime'
  | 'browser'
  | 'git'
  | 'extraPacks'
  | 'patchline'
  | 'exportMode'
>

/** What the app uses when a field is empty: shown as the gray placeholder. Detected first, else the resolved path. */
export function useLocations(): Partial<Record<PathKey, string>> {
  const paths = useQuery({ queryKey: ['paths'], queryFn: () => studio.settings.checkPaths() })
  const detected = useDetected().data ?? {}
  return Object.fromEntries([
    ...(paths.data ?? []).map((p) => [p.name, p.path]),
    ...Object.entries(detected).filter(([, path]) => path)
  ])
}

/** Settings whose saved path doesn't exist on disk: the field says so before anything fails. */
export function useMissingPaths(): Set<string> {
  const paths = useQuery({ queryKey: ['paths'], queryFn: () => studio.settings.checkPaths() })
  return new Set((paths.data ?? []).filter((p) => !p.ok).map((p) => p.name))
}
