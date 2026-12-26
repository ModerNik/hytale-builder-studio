// What one step of a turn (a tool call or a thought) is called, and how a run of steps sums up.
import type { Item } from './transcript'

export type Tool = Extract<Item, { kind: 'tool' }>
export type Step = Tool | Extract<Item, { kind: 'text' }>
export type StepStatus = 'running' | 'done' | 'error' | 'stopped'
export type StepKind =
  | 'thought'
  | 'command'
  | 'edit'
  | 'read'
  | 'files'
  | 'code'
  | 'web'
  | 'todo'
  | 'plan'
  | 'question'
  | 'agent'
  | 'mcp'
  | 'other'

const KINDS: [RegExp, StepKind][] = [
  [/^(Bash|PowerShell|shell)$/, 'command'],
  [/^(Edit|MultiEdit|Write|NotebookEdit|file changes)$/, 'edit'],
  [/^(Read|imageView)$/, 'read'],
  [/^(Glob|LS)$/, 'files'],
  [/^Grep$/, 'code'],
  [/^(WebFetch|WebSearch|webSearch)$/, 'web'],
  [/^TodoWrite$/, 'todo'],
  [/^ExitPlanMode$/, 'plan'],
  [/^(AskUserQuestion|request_user_input|(?:mcp__studio__)?ask_questions)$/, 'question'],
  [/^(Agent|Task|collabAgentToolCall)$/, 'agent'],
  [/^mcp__/, 'mcp']
]
/** This app's own tools: Codex reports them by their bare name, the other agents as `mcp__studio__…`. */
const STUDIO: Record<string, string> = {
  show_in_viewer: 'Showed',
  show: 'Showed',
  show_sheet: 'Showed',
  sheet: 'Showed',
  status: 'Checked what you have open',
  request_review: 'Asked for your review',
  log_round: 'Logged the round in DESIGN.md',
  guide: 'Read the app guide'
}
const studioTool = (name: string): string | undefined =>
  /^(?:mcp__studio__)?(show_in_viewer|show|show_sheet|sheet|status|request_review|log_round|guide)$/.exec(
    name
  )?.[1]

export const toolKind = (name: string): StepKind =>
  KINDS.find(([re]) => re.test(name))?.[1] ?? (studioTool(name) ? 'mcp' : 'other')
export const stepKind = (s: Step): StepKind => (s.kind === 'text' ? 'thought' : toolKind(s.name))

/** Ticking off tasks and telling the app about the work: no work of its own. */
export const isBookkeeping = (i: Item): boolean =>
  i.kind === 'tool' && (stepKind(i) === 'todo' || !!studioTool(i.name))

/** A call without a result runs only while its turn does. */
export const toolStatus = (t: Tool, active: boolean): StepStatus =>
  t.result === undefined ? (active ? 'running' : 'stopped') : t.error ? 'error' : 'done'

const oneLine = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
const words = (s: string): string => sentence(s.replace(/[_-]+/g, ' ').trim())
const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

/** The part inside the build folder, or the last two parts of a full path elsewhere: a row is narrow. */
function shortPath(path: string): string {
  const p = path.replace(/\\/g, '/')
  const inBuild = /(?:^|\/)builds\/[^/]+\/(.+)$/.exec(p)?.[1]
  if (inBuild) return inBuild
  return /^([a-z]:)?\//i.test(p) ? p.split('/').filter(Boolean).slice(-2).join('/') : p
}

type ToolCall = Pick<Tool, 'name' | 'input'>

function toolPaths({ input }: ToolCall): string[] {
  if (Array.isArray(input.changes))
    return input.changes.flatMap((c) => (typeof c?.path === 'string' ? [c.path] : []))
  return [input.paths ?? input.file_path ?? input.notebook_path ?? input.path]
    .flat()
    .filter((p): p is string => typeof p === 'string' && !!p)
}

const IMAGE = /\.(png|jpe?g|webp|gif)$/i
/** The pictures a run of steps opened, once each. */
export const viewedImages = (steps: readonly Step[]): string[] => [
  ...new Set(
    steps.flatMap((s) =>
      s.kind === 'tool' && toolKind(s.name) === 'read' && s.result !== undefined && !s.error
        ? toolPaths(s).filter((p) => IMAGE.test(p))
        : []
    )
  )
]

export const isShowRenders = (name: string): boolean => /^(?:mcp__.+__)?(?:show_)?sheet$/.test(name)

/** The renders a finished show_sheet call put in the chat. Calls saved by older versions have one `path`. */
export const shownRenders = (i: Item): string[] =>
  i.kind === 'tool' && isShowRenders(i.name) && i.result !== undefined && !i.error
    ? [i.input.paths ?? i.input.path]
        .flat()
        .filter((p): p is string => typeof p === 'string' && IMAGE.test(p))
    : []

const mcpParts = (name: string): [server: string, tool: string] => {
  if (studioTool(name)) return ['Hytale Builder Studio', words(name)]
  const m = /^mcp__(.+?)__(.+)$/.exec(name)
  return m ? [words(m[1]), words(m[2])] : ['MCP', name]
}

/** The program a command runs, past a leading `cd … &&` and environment assignments. */
function program(command: string): string {
  const body = command.replace(/^\s*cd\s+("[^"]*"|'[^']*'|[^\s;&]+)\s*(&&|;)\s*/, '')
  // the engine's Python is a variable ("$HYB_PYTHON", $env:HYB_PYTHON): the module or script says more
  const engine = /HYB_PYTHON[}%]?["']?(?:\s+(?:-m\s+)?([\w.][\w./\\-]*))?/.exec(body)
  if (engine) return engine[1]?.split(/[\\/]/).pop() || 'python'
  const first = body.split(/\s+/).find((w) => w && !/^\w+=/.test(w)) ?? ''
  const name = first
    .replace(/^["']|["']$/g, '')
    .split(/[\\/]/)
    .pop()!
    .replace(/\.exe$/i, '')
  return /^[\w.+-]+$/.test(name) ? name : 'command'
}

/** A call's label without its status. `isCode` marks a raw command, shown in the code font. */
export function toolLabel({ name, input }: ToolCall): { text: string; isCode?: boolean } {
  const s = (key: string): string => oneLine(input[key])
  const paths = toolPaths({ name, input })
  const file = paths.length ? shortPath(paths[0]) : ''
  switch (toolKind(name)) {
    case 'command':
      return s('description')
        ? { text: s('description') }
        : { text: s('command') || 'Command', isCode: !!s('command') }
    case 'edit':
      if (paths.length > 1) return { text: `Edited ${count(paths.length, 'file')}` }
      return { text: `${name === 'Write' ? 'Wrote' : 'Edited'} ${file || 'a file'}` }
    case 'read':
      return { text: `Read ${file || 'a file'}` }
    case 'files':
      return {
        text: ['Searched files', s('pattern'), file && `in ${file}`].filter(Boolean).join(' ')
      }
    case 'code':
      return { text: `Searched ${s('pattern') || 'code'}${file ? ` in ${file}` : ''}` }
    case 'web':
      if (s('query')) return { text: `Searched the web for ${s('query')}` }
      return {
        text: s('url') ? `Read ${s('url').replace(/^https?:\/\//, '')}` : 'Searched the web'
      }
    case 'todo':
      return { text: 'Updated tasks' }
    case 'plan':
      return { text: 'Proposed a plan' }
    case 'question':
      return { text: 'Asked you' }
    case 'agent':
      return { text: s('description') || s('prompt') || 'Subagent' }
    case 'mcp': {
      const own = studioTool(name)
      if (!own) return { text: mcpParts(name).join(': ') }
      if (STUDIO[own] === 'Showed')
        return {
          text: `Showed ${paths.length > 1 ? count(paths.length, 'file') : file || 'a file'}`
        }
      return { text: STUDIO[own] + (s('question') && `: ${s('question')}`) }
    }
    default: {
      const about = s('description') || s('query') || s('skill') || file
      return { text: about ? `${words(name)}: ${about}` : words(name) }
    }
  }
}

const PREFIX: Record<StepStatus, string> = {
  running: '',
  done: '',
  error: 'Failed · ',
  stopped: 'Stopped · '
}

export const toolRowLabel = (
  call: ToolCall,
  status: StepStatus
): { text: string; isCode?: boolean } => {
  const label = toolLabel(call)
  return { ...label, text: PREFIX[status] + label.text }
}

/** The call under way, named by its program when the model gave the command no description. */
export function liveLabel(t: Tool): string {
  const label = toolLabel(t)
  if (!label.isCode) return label.text
  return `${t.result === undefined ? 'Running' : 'Ran'} ${program(String(t.input.command))}`
}

/** A thought on one line, without its Markdown marks. */
export const thoughtLine = (text: string): string =>
  oneLine(text.replace(/^#+\s*/gm, '').replace(/[*`]+/g, ''))

const RANK: Partial<Record<StepKind, number>> = { command: 0, edit: 0, mcp: 2, todo: 2, other: 2 }
const times = (n: number): string => (n === 1 ? '' : ` ${n} times`)

function clause(kind: StepKind, tools: Tool[]): string {
  const files = new Set(tools.flatMap((t) => (toolPaths(t).length ? toolPaths(t) : [t.id]))).size
  switch (kind) {
    case 'command':
      return `ran ${count(tools.length, 'command')}`
    case 'edit':
      return `changed ${count(files, 'file')}`
    case 'read':
      return `read ${count(files, 'file')}`
    case 'files':
      return 'searched files'
    case 'code':
      return `searched code${times(tools.length)}`
    case 'web':
      return `searched the web${times(tools.length)}`
    case 'mcp':
      return `used ${[...new Set(tools.map((t) => mcpParts(t.name)[0]))].join(', ')}`
    default:
      return `used ${count(tools.length, 'tool')}`
  }
}

/** "Changed 2 files, ran a command and performed 3 other actions": the two that matter most, in order. */
export function stepsSummary(steps: readonly Step[]): string {
  const tools = steps.filter((s) => s.kind === 'tool')
  if (!tools.length) return steps.length === 1 ? 'Thought' : `Thought (×${steps.length})`
  const byKind = [...Map.groupBy(tools, stepKind)]
  const rank = ([kind]: [StepKind, Tool[]]): number => RANK[kind] ?? 1
  const main = byKind.toSorted((a, b) => rank(a) - rank(b)).slice(0, 2)
  const rest = byKind.filter((g) => !main.includes(g)).reduce((n, [, t]) => n + t.length, 0)
  const parts = byKind.filter((g) => main.includes(g)).map(([kind, t]) => clause(kind, t))
  if (rest) parts.push(`performed ${rest} other ${rest === 1 ? 'action' : 'actions'}`)
  const last = parts.pop()!
  return sentence(parts.length ? `${parts.join(', ')} and ${last}` : last)
}

const lines = (s: unknown): number => (typeof s === 'string' && s ? s.split('\n').length : 0)
export const lineCounts = ({ name, input }: ToolCall): { added: number; removed: number } => ({
  added: lines(name === 'Write' ? input.content : input.new_string),
  removed: name === 'Edit' ? lines(input.old_string) : 0
})

export function questionAnswers(t: Tool): { question: string; answer: string | null }[] {
  if (t.name !== 'AskUserQuestion') {
    try {
      const { answers } = JSON.parse(t.result ?? '')
      if (!Array.isArray(answers)) return []
      return answers.flatMap((a) =>
        typeof a?.question === 'string' && Array.isArray(a.answer)
          ? [
              {
                question: a.question,
                answer: a.answer.filter((v: unknown) => typeof v === 'string').join(', ') || null
              }
            ]
          : []
      )
    } catch {
      return []
    }
  }
  // Claude's native tool writes a list of "question"="answer" pairs in prose.
  const asked = Array.isArray(t.input.questions) ? t.input.questions : []
  // an answer can hold quotes itself, so it ends where Claude Code's own text goes on
  const ends = [
    ...asked.map((q) => `", "${q?.question}"="`),
    '" selected preview:',
    '". You can now continue'
  ]
  return asked.flatMap((q) => {
    if (typeof q?.question !== 'string') return []
    const mark = `"${q.question}"="`
    const at = t.result?.indexOf(mark) ?? -1
    const rest = at < 0 ? '' : t.result!.slice(at + mark.length)
    const stops = ends.map((e) => rest.indexOf(e)).filter((i) => i >= 0)
    const end = stops.length ? Math.min(...stops) : Math.max(0, rest.lastIndexOf('"'))
    return [{ question: q.question, answer: rest.slice(0, end) || null }]
  })
}
