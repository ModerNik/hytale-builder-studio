import { readFileSync } from 'fs'
import { join } from 'path'
import type { Settings } from '@shared/api'
import { resolveActiveExportDir } from '../app/locations'

/** Load app-owned instructions without copying or overwriting workspace instructions. */
export function agentResources(s: Settings): { instructions: string; critic: string } {
  const read = (path: string): string =>
    readFileSync(join(s.resources, path), 'utf8').replace(/\bdocs\/[\w./-]+/g, (path) =>
      join(s.resources, path).replace(/\\/g, '/')
    )
  const locations = `Hytale Builder Studio locations (absolute):
Workspace/cwd: ${s.workspace}
Installed resources (read only): ${s.resources}
Managed runtime (read only): ${s.runtime}
Application cache: ${s.cache}
Asset library: ${s.assets}
Python command in Bash: "${s.python.replace(/\\/g, '/')}"
Environment: HYB_WORKSPACE, HYB_RESOURCES, HYB_RUNTIME, HYB_CACHE, HYB_ASSETS, HYB_PYTHON, HYB_PACK.
Run Python from the workspace with the resolved interpreter; imports are provided by the runtime.
Use Python module commands, e.g. "$HYB_PYTHON" -m tools.new_build <name>.
Finals destination: ${resolveActiveExportDir(s) || 'not configured; set HYB_PREFABS before finalizing'}.
Workspace instructions still apply. Bundled workflow docs belong to the resource directory.
Hand edits: builds/<name>/data/edits.json holds blocks the user placed, changed or erased in the Editor. Every draft applies it last, over build.py and imports. Never edit or delete it and never work around it in build.py; ask the user to change those blocks.
`
  return {
    instructions:
      locations + '\n' + read('CLAUDE.md') + '\n' + read('.claude/skills/hy-build/SKILL.md'),
    critic:
      locations +
      '\n' +
      read('.claude/agents/render-critic.md').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
  }
}
