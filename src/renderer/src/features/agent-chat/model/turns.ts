import { formatElapsed } from '@/shared/ui/common/time'
import type { Item } from './transcript'

/**
 * A finished turn's note as its footer label; undefined for every other item. Claude reports how
 * long it worked, Codex and Antigravity a bare status (an empty label).
 */
export function turnFooterLabel(item: Item | undefined): string | undefined {
  if (item?.kind !== 'note' || item.error) return undefined
  const seconds = /^done in ([\d.]+) s\b/.exec(item.text)?.[1]
  if (seconds) return `Worked for ${formatElapsed(Math.max(1, Math.round(Number(seconds))))}`
  return item.text === 'completed' || item.text === 'end_turn' ? '' : undefined
}

/** The last reply before the user speaks again: it carries the turn's Copy and time itself. */
export function endsTurn(next: Item | undefined, working: boolean): boolean {
  if (!next) return !working
  return (
    (next.kind === 'user' && !next.steer) ||
    (next.kind === 'note' && turnFooterLabel(next) === undefined)
  )
}
