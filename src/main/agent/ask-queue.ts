import { randomUUID } from 'crypto'
import type { AgentQuestion, PermissionAsk, Permit } from '@shared/api'

export const questionInstruction = (tool: string, fallback?: string): string =>
  `\nWhen you need a decision, preference or missing detail from the user, call ${tool} in this chat. ` +
  'Do not write a list of questions in a message or silently assume the answers. Check the available context first. ' +
  'Group related questions in one call. Give concise choices and a recommendation when useful, or omit options for free text such as a link. ' +
  'Wait for answers before doing work that depends on them. Respect skipped questions and do not ask them again. ' +
  'Keep formal render reviews separate from chat questions. ' +
  (fallback ? `If the quiz tool is unavailable, use ${fallback}. ` : '') +
  '\n'

export function questionResult(
  questions: AgentQuestion[],
  replies: Record<string, string[]>
): {
  answers: { question: string; answer: string[] }[]
} {
  return {
    answers: questions.map((q) => ({
      question: q.question,
      answer: q.secret && replies[q.id]?.length ? ['••••'] : (replies[q.id] ?? [])
    }))
  }
}

export class AskQueue {
  private asks = new Map<string, { ask: PermissionAsk; done: (p: Permit) => void }>()

  constructor(private emit: (payload: PermissionAsk | { done: string }) => void) {}

  async quiz(
    build: string,
    questions: AgentQuestion[],
    signal: AbortSignal
  ): Promise<Record<string, string[]>> {
    const reply = await this.ask(
      {
        id: randomUUID(),
        build,
        tool: 'ask_questions',
        kind: 'question',
        questions,
        input: { questions },
        title: null,
        reason: null,
        guard: null,
        rule: null,
        agent: null
      },
      signal
    )
    signal.throwIfAborted()
    return reply.decision === 'allow' ? Object.fromEntries(trimAnswers(reply.answers)) : {}
  }

  ask(ask: PermissionAsk, signal: AbortSignal): Promise<Permit> {
    if (signal.aborted) return Promise.resolve({ id: ask.id, decision: 'deny' })
    return new Promise<Permit>((resolve) => {
      const abort = (): void => done({ id: ask.id, decision: 'deny' })
      const done = (p: Permit): void => {
        if (!this.asks.delete(ask.id)) return
        signal.removeEventListener('abort', abort)
        this.emit({ done: ask.id })
        resolve(p)
      }
      this.asks.set(ask.id, { ask, done })
      signal.addEventListener('abort', abort, { once: true })
      this.emit(ask)
    })
  }

  pending(): PermissionAsk[] {
    return [...this.asks.values()].map((a) => a.ask)
  }

  permit(p: Permit): void {
    this.asks.get(p.id)?.done(p)
  }

  denyAll(): void {
    for (const [id, { done }] of [...this.asks]) done({ id, decision: 'deny' })
  }
}

export const targetInstruction = (build: string, version?: string): string =>
  `\nThis conversation belongs to builds/${build}. Agents may be working on other builds in this workspace right now, and the user may have another one open: work only on builds/${build} unless the user names another build, whatever status says is open. Never run Git commands that touch the whole workspace (stash, reset, checkout, clean, add -A); limit them to builds/${build}.\n` +
  `Your replies show Markdown images. Put renders in the reply, next to the words about them: ![Roof from the southeast](builds/${build}/out/<run>/iso_se.png), path from the workspace root, a short caption in the brackets. Use the single view files. Pictures on consecutive lines form one group, best view first. To compare options, give each option a heading and its own pictures, with the option's name in every caption. Never show the user sheet.png or views tiled into one image (render.compare): those are for your own checks. Keep show_sheet for renders the user needs before your reply, and do not repeat those in the reply.\n` +
  (version
    ? `This build targets Hytale (${version} patchline). Use its block catalog, rotations and prefab formats.\n`
    : '')

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'

export function parseQuestions(
  input: Record<string, unknown>,
  provider: 'claude' | 'codex'
): AgentQuestion[] {
  if (!Array.isArray(input.questions)) return []
  return input.questions
    .filter(isRecord)
    .map((q): AgentQuestion => {
      const question = String(q.question ?? '')
      const options = Array.isArray(q.options)
        ? q.options.filter(isRecord).map((o) => ({
            label: String(o.label ?? ''),
            description: String(o.description ?? ''),
            ...(provider === 'claude' && typeof o.preview === 'string' && o.preview
              ? { preview: o.preview }
              : {})
          }))
        : []
      return provider === 'claude'
        ? {
            id: question,
            header: String(q.header ?? ''),
            question,
            options,
            multiSelect: Boolean(q.multiSelect),
            allowOther: true
          }
        : {
            id: String(q.id ?? ''),
            header: String(q.header ?? ''),
            question,
            options,
            multiSelect: false,
            allowOther: Boolean(q.isOther) || options.length === 0,
            secret: Boolean(q.isSecret)
          }
    })
    .filter((q) => q.id.length > 0 && q.question.length > 0)
}

export function trimAnswers(answers: Record<string, string[]> | undefined): [string, string[]][] {
  return Object.entries(answers ?? {})
    .map(([k, v]): [string, string[]] => [k, v.map((s) => s.trim()).filter(Boolean)])
    .filter(([, v]) => v.length > 0)
}
