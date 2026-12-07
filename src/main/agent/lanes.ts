// What a parallel variant lane may touch (main/variants.ts). Kept apart from agent.ts so both can import it.
import { basename, relative, resolve, sep } from 'path'
import { fromPosixDrive, gitSubcommands } from './permissions'

const WRITERS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']
const GIT_WRITE = new Set([
  'commit',
  'checkout',
  'switch',
  'reset',
  'restore',
  'stash',
  'add',
  'rm',
  'mv',
  'merge',
  'rebase',
  'cherry-pick',
  'push',
  'pull',
  'clean',
  'apply'
])
const PYTHON_BUILD_RE =
  /(?:python[\w.]*["']?|["']?(?:\$(?:\{?(?:env:)?HYB_PYTHON\}?)|%HYB_PYTHON%)["']?)\s+[^|;&]*builds\/[\w./-]+\.py/i

/** Why lane `lane` may not make this call, or null when it may. */
export function laneGuard(
  lane: string,
  build: string,
  tool: string,
  input: Record<string, unknown>,
  repo: string
): string | null {
  const own = `builds/${build}/`
  if (WRITERS.includes(tool)) {
    const p = String(input.file_path ?? input.notebook_path ?? '')
    const rel = relative(resolve(repo), resolve(repo, fromPosixDrive(p)))
      .split(sep)
      .join('/')
    const stem = basename(rel).replace(/\.[^.]*$/, '')
    return rel.startsWith(own) && stem.endsWith(`_${lane}`)
      ? null
      : `variant ${lane} writes only its own files, ${own}<name>_${lane}.<ext>`
  }
  if (tool === 'Bash') {
    const cmd = String(input.command ?? '').replace(/\\/g, '/')
    if (gitSubcommands(cmd).some((s) => GIT_WRITE.has(s))) return `variant ${lane} leaves git alone`
    // a build run writes out/<name>.*: every name must be this lane's
    if (PYTHON_BUILD_RE.test(cmd)) {
      const names = [...cmd.matchAll(/--name[= ]+["']?([\w.-]+)/g)].map((m) => m[1])
      if (!names.length || names.some((n) => !n.endsWith(`_${lane}`)))
        return `variant ${lane} runs builds with --name <name>_${lane}`
    }
  }
  return null
}
