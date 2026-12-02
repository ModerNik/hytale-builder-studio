// Site picker: Hytale world saves to choose from. Only folder listings here; full .region.bin reading is Session 10.
import { readdir } from 'fs/promises'
import { join } from 'path'
import type { HytalePatchline } from '@shared/api'
import { hytaleSavesDirs, isHytaleWorldDir } from '../runtime/detect'

export interface World {
  name: string
  path: string
}

/** Hytale `Saves/` folders worth looking in: custom override, `UserData/Saves`, and `data/<patchline>/Saves`. */
export function savesDirs(
  hytaleHome: string,
  patchline?: HytalePatchline,
  customSaves = ''
): string[] {
  return hytaleSavesDirs(hytaleHome || null, patchline, customSaves)
}

/** Folders containing a Hytale world (`config.json` or `universe/`), by name. */
export async function listWorlds(dirs: string[]): Promise<World[]> {
  const seen = new Set<string>()
  const out: World[] = []
  for (const d of dirs)
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const full = join(d, e.name)
      const key = full.toLowerCase()
      if (e.isDirectory() && !seen.has(key) && isHytaleWorldDir(full)) {
        seen.add(key)
        out.push({ name: e.name, path: full })
      }
    }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}
