// Site picker: Hytale worlds to choose from (folder listings only; world-reader.ts reads the chunks).
import { existsSync, realpathSync } from 'fs'
import { readdir } from 'fs/promises'
import { basename, dirname, join } from 'path'
import type { HytalePatchline } from '@shared/api'
import { hytaleSavesDirs, isHytaleWorldDir } from '../runtime/detect'

export interface World {
  name: string
  path: string
}

/** Short label for the Saves directory a world came from, used only when two worlds share a name. */
function savesSourceLabel(savesDir: string): string {
  const norm = savesDir.replace(/\\/g, '/').replace(/\/+$/, '')
  const lower = norm.toLowerCase()
  const dataMatch = /\/data\/([^/]+)\/saves$/.exec(lower)
  if (dataMatch) return dataMatch[1]
  if (lower.endsWith('/userdata/saves')) return 'UserData'
  const parent = basename(dirname(norm))
  return parent || basename(norm)
}

function canonicalKey(p: string): string {
  try {
    return realpathSync(p).toLowerCase()
  } catch {
    return p.toLowerCase()
  }
}

/** Hytale `Saves/` folders worth looking in: custom override, `UserData/Saves`, and `data/<patchline>/Saves`. */
export function savesDirs(
  hytaleHome: string,
  patchline?: HytalePatchline,
  customSaves = ''
): string[] {
  return hytaleSavesDirs(hytaleHome || null, patchline, customSaves)
}

/** Every world with saved chunks (`<save>/universe/worlds/<world>/chunks`), named `<save> / <world>`.
 * Deduplicates canonical paths and disambiguates colliding names across Saves folders by source tag. */
export async function listWorlds(dirs: string[]): Promise<World[]> {
  const seen = new Set<string>()
  const entries: { baseName: string; source: string; path: string }[] = []
  for (const d of dirs)
    for (const save of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (!save.isDirectory() || !isHytaleWorldDir(join(d, save.name))) continue
      const worlds = join(d, save.name, 'universe', 'worlds')
      for (const w of await readdir(worlds, { withFileTypes: true }).catch(() => [])) {
        const full = join(worlds, w.name)
        const key = canonicalKey(full)
        if (w.isDirectory() && !seen.has(key) && existsSync(join(full, 'chunks'))) {
          seen.add(key)
          entries.push({
            baseName: `${save.name} / ${w.name}`,
            source: savesSourceLabel(d),
            path: full
          })
        }
      }
    }
  const counts = new Map<string, number>()
  for (const e of entries) counts.set(e.baseName, (counts.get(e.baseName) ?? 0) + 1)
  return entries
    .map((e) => ({
      name: (counts.get(e.baseName) ?? 0) > 1 ? `${e.baseName} (${e.source})` : e.baseName,
      path: e.path
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}
