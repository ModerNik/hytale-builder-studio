// Turns the transcript's top-level rows into what a reader sees: steps between two replies share one
// row, and a finished turn folds its work away so only the answer stays.
import { formatElapsed } from '@/shared/ui/common/time'
import { isJobTool, type Item } from './transcript'
import { isBookkeeping, shownRenders, stepKind, type Step } from './steps'
import { SUBAGENT, type ProjectedRow, type VirtualRow } from './virtual'

export type ActivityRow =
  /** `footer`: the turn's answer, which carries Copy and the time. */
  | (VirtualRow & { type: 'item'; item: Item; footer?: boolean })
  | (VirtualRow & { type: 'steps'; steps: Step[]; live: boolean; open: boolean })
  | (VirtualRow & { type: 'fold'; label: string; open: boolean })
  | (VirtualRow & { type: 'working'; since: number | undefined })
  | (VirtualRow & { type: 'thinking'; label: string })

export interface ActivityRows {
  rows: ActivityRow[]
  indexByKey: Map<string, number>
  /** Index of the running turn's first row; past the end when no turn runs. */
  activeFrom: number
}

export interface ActivityOptions {
  working: boolean
  compacting?: boolean
  /** A question or a permission waits for the user. */
  asking?: boolean
  /** When the running turn began, when the caller knows better than its first message. */
  startedAt?: number
  /** Keys of the step groups and folds the user opened. */
  open: ReadonlySet<string>
}

const isReply = (i: Item): boolean => i.kind === 'text' && !i.thought
export const isCompaction = (i: Item): boolean =>
  i.kind === 'note' && i.text === 'context compacted'
export const isStop = (i: Item): boolean => i.kind === 'note' && !i.error && i.text === 'Stopped'
const isSwitch = (i: Item): boolean => i.kind === 'note' && i.id.startsWith('switch:')
/** How a provider reports a turn that ended well: Claude with its duration, the others with a status. */
const DONE = /^(?:done in ([\d.]+) s\b.*|completed|end_turn)$/
const isThought = (i: Item): boolean => i.kind === 'text' && !!i.thought
const isDone = (i: Item): boolean => i.kind === 'note' && !i.error && DONE.test(i.text)
const isSteer = (i: Item): boolean => i.kind === 'user' && !!i.steer
const isAnsweredQuestion = (i: Item): boolean =>
  i.kind === 'tool' && stepKind(i) === 'question' && i.result !== undefined

/** A subagent's own items already end with its report, so the call's result only repeats it. */
export const endsWithReply = (items: readonly Item[]): boolean => {
  const last = items.findLast((i) => !isThought(i))
  return !!last && isReply(last)
}

/** Cards and lists that stand on their own instead of joining a run of steps. */
function isStep(i: Item): boolean {
  if (i.kind === 'text') return !!i.thought
  if (i.kind !== 'tool') return false
  if (SUBAGENT.has(i.name) || isJobTool(i) || shownRenders(i).length) return false
  return !['todo', 'plan', 'question'].includes(stepKind(i))
}

/** Runs of consecutive steps, and everything else one by one. */
export function groupSteps(items: readonly Item[]): (Item | Step[])[] {
  const out: (Item | Step[])[] = []
  for (const item of items) {
    const last = out.at(-1)
    if (!isStep(item)) out.push(item)
    else if (Array.isArray(last)) last.push(item as Step)
    else out.push([item as Step])
  }
  return out.map((g) => (Array.isArray(g) && g.length === 1 ? g[0] : g))
}

const latest = (rows: readonly ProjectedRow[]): number =>
  rows.reduce((t, r) => Math.max(t, r.item.timestamp ?? 0), 0)
const elapsed = (ms: number): string => formatElapsed(Math.max(1, Math.round(ms / 1000)))

function turnDuration(body: readonly ProjectedRow[], from: number | undefined): string | null {
  const reported = body.reduce(
    (s, r) =>
      s + (r.item.kind === 'note' && !r.item.error ? Number(DONE.exec(r.item.text)?.[1] ?? 0) : 0),
    0
  )
  if (reported) return elapsed(reported * 1000)
  const end = latest(body)
  return from !== undefined && end > from ? elapsed(end - from) : null
}

/**
 * The notes of each /compact sent after the turn: it adds no message, so they land in the turn before
 * it. A reopened Claude turn has no end, but a compaction in the middle of one never follows a reply.
 */
function compactNotes(turn: readonly ProjectedRow[]): Set<ProjectedRow> {
  const notes = new Set<ProjectedRow>()
  let ended = false
  turn.forEach((r, i) => {
    if (r.item.kind === 'text' || r.item.kind === 'tool') ended = false
    else if (i > 0 && isCompaction(r.item) && isReply(turn[i - 1].item)) ended = true
    if (ended) notes.add(r)
    else {
      const next = turn[i + 1]?.item
      // an error ends the turn too, unless the turn's own end still follows it
      const failed = r.item.kind === 'note' && !!r.item.error && !(next && isDone(next))
      ended = isDone(r.item) || isStop(r.item) || failed
    }
  })
  return notes
}

const textOf = (r: ProjectedRow): string => (r.item.kind === 'text' ? r.item.text.trim() : '')

/**
 * Replies a folded turn shows besides its last: the one before an answered question, a real answer
 * the user steered away from, one that ended its turn before background work started another, and a
 * long answer that only a short sign-off followed. `all` is `body` with its turn-end notes.
 */
function keptReplies(
  all: readonly ProjectedRow[],
  body: readonly ProjectedRow[],
  end: number
): Set<ProjectedRow> {
  const kept = new Set<ProjectedRow>()
  const before = (i: number, rows = body, skip = isThought): ProjectedRow | undefined => {
    const row = rows.slice(0, i).findLast((r) => !skip(r.item))
    return row && isReply(row.item) ? row : undefined
  }
  body.forEach((r, i) => {
    const reply = isAnsweredQuestion(r.item) || isSteer(r.item) ? before(i) : undefined
    if (reply && (!isSteer(r.item) || textOf(reply).length >= 120)) kept.add(reply)
  })
  all.forEach((r, i) => {
    const reply = isDone(r.item) ? before(i, all) : undefined
    if (reply && textOf(reply).length >= 120) kept.add(reply)
  })
  const signOff = end < 0 ? 0 : textOf(body[end]).length
  const answer = end < 0 ? undefined : before(end, body, (i) => isThought(i) || isBookkeeping(i))
  if (answer && signOff <= 260 && textOf(answer).length >= Math.max(180, signOff * 1.5))
    kept.add(answer)
  return kept
}

/** The rows of a finished turn that its fold hides. */
function foldedRows(
  all: readonly ProjectedRow[],
  body: readonly ProjectedRow[]
): Set<ProjectedRow> {
  const end = body.findLastIndex((r) => isReply(r.item))
  const lastCompaction = body.findLast((r) => isCompaction(r.item))
  const kept = keptReplies(all, body, end)
  const hidden = new Set<ProjectedRow>()
  let work = false
  body.forEach((r, i) => {
    const { item } = r
    if (i === end || r === lastCompaction || kept.has(r) || item.kind === 'user') return
    if (item.kind === 'note' && (item.error || isSwitch(item))) return
    if (isAnsweredQuestion(item)) return
    if (item.kind === 'tool' && item.events?.some((e) => e.event === 'wrote')) return
    if (shownRenders(item).length) return
    // work after the answer is news, except thoughts and task ticks
    if (end >= 0 && i > end && item.kind === 'tool' && stepKind(item) !== 'todo') return
    hidden.add(r)
    if (item.kind !== 'note') work = true
  })
  return work ? hidden : new Set()
}

export function activityRows(rows: readonly ProjectedRow[], o: ActivityOptions): ActivityRows {
  const out: ActivityRow[] = []
  let activeFrom = Infinity
  const compacting = o.working && !!o.compacting

  const pushItem = (r: ProjectedRow, footer = false): void => {
    out.push({
      type: 'item',
      key: r.key,
      estimate: r.estimate,
      item: r.item,
      ...(footer && { footer })
    })
  }
  /** Pushes rows with their steps grouped. A group is keyed by the row before it, which outlives a streamed step's id. */
  const pushRows = (
    list: readonly ProjectedRow[],
    before: string,
    opts: { hidden?: Set<ProjectedRow>; answer?: ProjectedRow; live?: boolean }
  ): void => {
    let run: ProjectedRow[] = []
    let previous = before
    let runKey = ''
    const flush = (live: boolean): void => {
      if (run.length === 1 && !live) pushItem(run[0])
      else if (run.length) {
        const open = o.open.has(runKey)
        out.push({
          type: 'steps',
          key: runKey,
          estimate: open ? 34 + Math.min(288, run.length * 24) : 24,
          steps: run.map((r) => r.item as Step),
          live,
          open
        })
      }
      run = []
    }
    for (const r of list) {
      if (!opts.hidden?.has(r)) {
        if (isStep(r.item)) {
          if (!run.length) runKey = `steps:${previous}`
          run.push(r)
        } else {
          flush(false)
          pushItem(r, r === opts.answer)
        }
      }
      previous = r.key
    }
    flush(!!opts.live)
  }

  const starts = rows.flatMap((r, i) =>
    i === 0 || (r.item.kind === 'user' && !r.item.steer) ? [i] : []
  )
  starts.forEach((from, n) => {
    const turn = rows.slice(from, starts[n + 1])
    const last = n === starts.length - 1
    const opener = turn[0].item.kind === 'user' && !isSteer(turn[0].item) ? turn[0] : undefined
    const all = opener ? turn.slice(1) : turn
    const body = all.filter((r) => !isDone(r.item))
    const id = opener?.key ?? 'start'
    const running = last && o.working && !compacting
    if (running) activeFrom = out.length
    if (opener) pushItem(opener)

    if (running) {
      out.push({
        type: 'working',
        key: `working:${id}`,
        estimate: 33,
        since: o.startedAt ?? opener?.item.timestamp
      })
      pushRows(body, id, { live: !o.asking })
      const thinking = waitingLabel(body.at(-1)?.item, o)
      if (thinking) out.push({ type: 'thinking', key: 'thinking', estimate: 24, label: thinking })
      return
    }

    const stopped = all.some((r) => isStop(r.item))
    const answer = body.findLast((r) => isReply(r.item))
    // a stopped turn stays open until the next one, so the user sees where it was cut
    const hidden = stopped && last ? new Set<ProjectedRow>() : foldedRows(all, body)
    const compacted = compactNotes(all)
    const timed = (list: readonly ProjectedRow[]): ProjectedRow[] =>
      list.filter((r) => !compacted.has(r))
    const cuts = [0, ...body.flatMap((r, i) => (isSteer(r.item) ? [i] : [])), body.length]
    for (let c = 0; c < cuts.length - 1; c++) {
      const part = body.slice(cuts[c], cuts[c + 1])
      const steer = part[0] && isSteer(part[0].item) ? part[0] : undefined
      if (steer) pushItem(steer)
      const work = steer ? part.slice(1) : part
      const key = `fold:${steer?.key ?? id}`
      const open = o.open.has(key)
      if (work.some((r) => hidden.has(r))) {
        const time = steer
          ? turnDuration(timed(work), steer.item.timestamp)
          : turnDuration(timed(all), opener?.item.timestamp)
        const verb = steer ? 'Continued' : stopped ? 'You stopped' : 'Worked'
        const label = time
          ? `${verb} ${stopped && !steer ? 'after' : 'for'} ${time}`
          : verb + (stopped && !steer ? ' this response' : '')
        out.push({ type: 'fold', key, estimate: 33, label, open })
      }
      pushRows(work, steer?.key ?? id, { hidden: open ? undefined : hidden, answer })
    }
  })

  // a /compact is no part of the turn before it, so it runs below everything
  if (compacting) {
    activeFrom = out.length
    out.push({ type: 'working', key: 'compacting', estimate: 33, since: o.startedAt })
  }

  const indexByKey = new Map(out.map((r, i) => [r.key, i]))
  return { rows: out, indexByKey, activeFrom }
}

/** The line that ends a running turn when no other row shows that something happens. */
function waitingLabel(last: Item | undefined, o: ActivityOptions): string | null {
  if (o.asking || (last && isStep(last))) return null
  if (last?.kind === 'text' && last.live) return null
  if (last?.kind === 'tool' && last.result === undefined)
    return SUBAGENT.has(last.name) ? 'Waiting for the subagent' : null
  return 'Thinking'
}
