// Site picker: Hytale worlds to choose from (folder listings only; world-reader.ts reads the chunks).
import { existsSync } from 'fs'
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

/** Every world with saved chunks (`<save>/universe/worlds/<world>/chunks`), named `<save> / <world>`. */
export async function listWorlds(dirs: string[]): Promise<World[]> {
  const seen = new Set<string>()
  const out: World[] = []
  for (const d of dirs)
    for (const save of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (!save.isDirectory() || !isHytaleWorldDir(join(d, save.name))) continue
      const worlds = join(d, save.name, 'universe', 'worlds')
      for (const w of await readdir(worlds, { withFileTypes: true }).catch(() => [])) {
        const full = join(worlds, w.name)
        const key = full.toLowerCase()
        if (w.isDirectory() && !seen.has(key) && existsSync(join(full, 'chunks'))) {
          seen.add(key)
          out.push({ name: `${save.name} / ${w.name}`, path: full })
        }
      }
    }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}
