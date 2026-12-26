// No zod: the renderer imports this at boot.
import type { Ref } from './api'

export const refPath = (build: string, r: Ref): string => `builds/${build}/refs/${r.file}`

/** A block for the end of a prompt: image paths for the agent to Read, links, notes; '' for none. */
export function refsText(build: string, refs: Ref[]): string {
  if (!refs.length) return ''
  const line = (r: Ref): string => {
    const note = r.note ? `: ${r.note}` : ''
    if (r.kind === 'image') return `- image ${refPath(build, r)}${note}`
    if (r.kind === 'link') return `- link ${r.url}${note}`
    return `- note: ${r.note}`
  }
  return `References from the board (builds/${build}/refs/index.json; Read the images):\n${refs.map(line).join('\n')}`
}
