import { create } from 'zustand'
import { toast } from 'sonner'
import type { PartInfo, Settings } from '@shared/api'
import { PROVIDERS, type Provider } from '@shared/constants'
import { queryClient } from '@/shared/api/studio'

export interface PlanDraft {
  key: string
  editedText: string | null
  pendingQuote: string | null
  commentDraft: string
  comments: { id: string; quote: string; text: string }[]
  note: string
}

interface Saved {
  id: string
  build: string
  provider: Provider
  session: string | null
  text: string
  selection: [number, number, 'none' | 'forward' | 'backward']
  files: string[]
  refIds: string[]
  ask: { version: string; mtime: number; parts: PartInfo[] } | null
  plans: PlanDraft[]
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PROVIDER_SET = new Set<string>(PROVIDERS)
const SELECTION_DIRS = new Set(['none', 'forward', 'backward'])

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string')

function isXyz(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every(isFiniteNum)
}

function parsePart(v: unknown): PartInfo | null {
  if (!isRecord(v)) return null
  if (typeof v.name !== 'string' || !isFiniteNum(v.blocks)) return null
  if (!Array.isArray(v.box) || v.box.length !== 2 || !isXyz(v.box[0]) || !isXyz(v.box[1])) {
    return null
  }
  if (!Array.isArray(v.sources)) return null
  const sources: [string, number, string][] = []
  for (const s of v.sources) {
    if (
      !Array.isArray(s) ||
      s.length !== 3 ||
      typeof s[0] !== 'string' ||
      !isFiniteNum(s[1]) ||
      typeof s[2] !== 'string'
    ) {
      return null
    }
    sources.push([s[0], s[1], s[2]])
  }
  return {
    name: v.name,
    blocks: v.blocks,
    box: [
      [v.box[0][0], v.box[0][1], v.box[0][2]],
      [v.box[1][0], v.box[1][1], v.box[1][2]]
    ],
    sources
  }
}

function parsePlanDraft(v: unknown): PlanDraft | null {
  if (!isRecord(v)) return null
  if (
    typeof v.key !== 'string' ||
    (v.editedText !== null && typeof v.editedText !== 'string') ||
    (v.pendingQuote !== null && typeof v.pendingQuote !== 'string') ||
    typeof v.commentDraft !== 'string' ||
    typeof v.note !== 'string' ||
    !Array.isArray(v.comments)
  ) {
    return null
  }
  const comments: { id: string; quote: string; text: string }[] = []
  for (const c of v.comments) {
    if (
      !isRecord(c) ||
      typeof c.id !== 'string' ||
      typeof c.quote !== 'string' ||
      typeof c.text !== 'string'
    ) {
      return null
    }
    comments.push({ id: c.id, quote: c.quote, text: c.text })
  }
  return {
    key: v.key,
    editedText: v.editedText,
    pendingQuote: v.pendingQuote,
    commentDraft: v.commentDraft,
    comments,
    note: v.note
  }
}

/** Pure, zero-dependency validator for persisted composer drafts (keeps zod out of the renderer entry chunk). */
export function parseSavedDraft(v: unknown): Saved | null {
  if (!isRecord(v)) return null
  if (typeof v.id !== 'string' || !UUID_RE.test(v.id)) return null
  if (typeof v.build !== 'string' || v.build.length < 1) return null
  if (typeof v.provider !== 'string' || !PROVIDER_SET.has(v.provider)) return null
  if (v.session !== null && (typeof v.session !== 'string' || !UUID_RE.test(v.session))) return null
  if (typeof v.text !== 'string') return null
  if (
    !Array.isArray(v.selection) ||
    v.selection.length !== 3 ||
    !isNonNegInt(v.selection[0]) ||
    !isNonNegInt(v.selection[1]) ||
    typeof v.selection[2] !== 'string' ||
    !SELECTION_DIRS.has(v.selection[2])
  ) {
    return null
  }
  if (!isStringArray(v.files) || v.files.length > 10) return null
  if (!isStringArray(v.refIds)) return null

  let ask: Saved['ask'] = null
  if (v.ask !== null) {
    if (
      !isRecord(v.ask) ||
      typeof v.ask.version !== 'string' ||
      !isFiniteNum(v.ask.mtime) ||
      !Array.isArray(v.ask.parts) ||
      v.ask.parts.length < 1
    ) {
      return null
    }
    const parts: PartInfo[] = []
    for (const p of v.ask.parts) {
      const parsedPart = parsePart(p)
      if (!parsedPart) return null
      parts.push(parsedPart)
    }
    ask = { version: v.ask.version, mtime: v.ask.mtime, parts }
  }

  if (!Array.isArray(v.plans)) return null
  const plans: PlanDraft[] = []
  for (const p of v.plans) {
    const parsedPlan = parsePlanDraft(p)
    if (!parsedPlan) return null
    plans.push(parsedPlan)
  }

  return {
    id: v.id,
    build: v.build,
    provider: v.provider as Provider,
    session: v.session,
    text: v.text,
    selection: [v.selection[0], v.selection[1], v.selection[2] as 'none' | 'forward' | 'backward'],
    files: [...v.files],
    refIds: [...v.refIds],
    ask,
    plans
  }
}
type Upload = { name: string }
export type Draft = Saved & { uploads: Upload[]; revision: number }
export type Owner = {
  id: string
  build: string
  session: string | null
  state: { provider: Provider }
}
type Drafts = Record<string, Draft>
export const useDrafts = create<{ byId: Drafts; warning?: string }>(() => ({ byId: {} }))
export const getDraft = (id: string): Draft | undefined => useDrafts.getState().byId[id]
export const useDraft = (id?: string): Draft | undefined =>
  useDrafts((s) => (id ? s.byId[id] : undefined))
const hasWork = (d: Saved): boolean =>
  !!(d.text || d.files.length || d.refIds.length || d.ask || d.plans.length)

/** Sent messages the provider has not accepted yet: out of the composer, back in it when the send fails. */
const inFlight = new Map<string, Draft>()
/** A draft, or a message on its way that a failed send would bring back: closing the thread loses it. */
export const hasUnsent = (id: string): boolean => !!getDraft(id) || inFlight.has(id)
/** The thread's draft with its in-flight message put back, ahead of anything typed since. */
const withUnsent = (sent: Draft): Draft => {
  const now = getDraft(sent.id)
  if (!now) return sent
  const text = [sent.text, now.text].filter(Boolean).join('\n\n')
  const shift = text.length - now.text.length
  const [start, end, direction] = now.selection
  return {
    ...now,
    text,
    selection: [start + shift, end + shift, direction],
    files: [...new Set([...sent.files, ...now.files])].slice(0, 10 - now.uploads.length),
    refIds: [...new Set([...sent.refIds, ...now.refIds])],
    ask: now.ask ?? sent.ask
  }
}

let revision = 0
let storageKey: string | undefined
let timer: ReturnType<typeof setTimeout> | undefined
// SetupGate loads settings before mounting screens. Workspace changes reload the renderer.
// Pin the original key so pagehide never writes the previous workspace into the new one.
export function loadDrafts(): void {
  if (storageKey) return
  const workspace = queryClient.getQueryData<Settings>(['settings'])?.workspace
  if (workspace === undefined) return
  storageKey = 'agent-drafts:v1:' + workspace
  const byId: Drafts = {}
  let invalid = false
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (!Array.isArray(rows)) throw Error()
    for (const row of rows) {
      const d = parseSavedDraft(row)
      if (!d) {
        invalid = true
        continue
      }
      if (!hasWork(d)) continue
      const prefix = 'builds/' + d.build + '/attachments/'
      if (
        d.files.some(
          (path) => !path.startsWith(prefix) || !/^[\w-][\w.-]*$/.test(path.slice(prefix.length))
        )
      ) {
        invalid = true
        continue
      }
      const [a, b] = d.selection
      if (a > b || b > d.text.length) d.selection = [d.text.length, d.text.length, 'none']
      byId[d.id] = { ...d, uploads: [], revision: 0 }
    }
    useDrafts.setState({
      byId,
      warning: invalid ? 'Some saved drafts were unreadable.' : undefined
    })
  } catch {
    useDrafts.setState({ warning: 'Could not read saved drafts on this device.' })
  }
}
export function flushDrafts(): void {
  if (!timer || !storageKey) return
  clearTimeout(timer)
  timer = undefined
  try {
    const byId = { ...useDrafts.getState().byId }
    // quitting before the provider accepts a message must not lose it
    for (const [id, sent] of inFlight) byId[id] = withUnsent(sent)
    const rows = Object.values(byId).filter(hasWork)
    if (rows.length)
      localStorage.setItem(
        storageKey,
        JSON.stringify(rows, (k, v) => (k === 'uploads' || k === 'revision' ? undefined : v))
      )
    else localStorage.removeItem(storageKey)
    useDrafts.setState({ warning: undefined })
  } catch {
    useDrafts.setState({ warning: 'Draft changes could not be saved on this device.' })
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener?.('pagehide', flushDrafts)
  window.addEventListener?.('beforeunload', flushDrafts)
  window.addEventListener?.('blur', flushDrafts)
}

function put(id: string, next?: Draft): void {
  const byId = { ...useDrafts.getState().byId }
  delete byId[id]
  if (next && (hasWork(next) || next.uploads.length)) byId[id] = next
  useDrafts.setState({ byId })
  if (storageKey) timer ??= setTimeout(flushDrafts, 250)
}
/** `sentToo` also drops a message still on its way, so a failed send cannot bring it back. */
export function discardDraft(id: string, sentToo = false): void {
  if (sentToo) inFlight.delete(id)
  put(id)
  flushDrafts()
}
export function matchingDrafts(build: string): Draft[] {
  loadDrafts()
  return Object.values(useDrafts.getState().byId).filter((d) => d.build === build)
}
/** Hands the unsent message to `to`: another thread, or the same one on another provider. Plan feedback stays. */
export function reassignDraft(from: string, to: Owner): void {
  const d = getDraft(from)
  if (!d) return
  if (from === to.id) put(from, { ...d, provider: to.state.provider })
  else {
    const { text, selection, files, refIds, ask } = d
    changeDraft(to, { text, selection, files, refIds, ask })
    put(from, { ...d, text: '', selection: [0, 0, 'none'], files: [], refIds: [], ask: null })
  }
  flushDrafts()
}
export function associate(t: Owner, session: string): void {
  const sent = inFlight.get(t.id)
  if (sent) inFlight.set(t.id, { ...sent, session })
  const current = getDraft(t.id)
  if (current && current.session !== session) {
    put(t.id, { ...current, session })
    flushDrafts()
  }
}
export function changeDraft(
  t: Owner,
  patch: Partial<
    Pick<Draft, 'text' | 'selection' | 'files' | 'refIds' | 'ask' | 'plans' | 'uploads'>
  >
): void {
  loadDrafts()
  const current = getDraft(t.id)
  const base: Draft = current ?? {
    id: t.id,
    build: t.build,
    provider: t.state.provider,
    session: t.session,
    text: '',
    selection: [0, 0, 'none'],
    files: [],
    refIds: [],
    ask: null,
    plans: [],
    uploads: [],
    revision: 0
  }
  // Selection changes and plan feedback are independent of the submitted message.
  const changed = (['text', 'files', 'refIds', 'ask', 'uploads'] as const).some(
    (k) => k in patch && patch[k] !== base[k]
  )
  if (
    !changed &&
    !patch.plans &&
    (!patch.selection || patch.selection.every((n, i) => n === base.selection[i]))
  )
    return
  put(t.id, { ...base, ...patch, revision: changed ? ++revision : base.revision })
}

export function toggleRef(t: Owner, id: string): void {
  const ids = getDraft(t.id)?.refIds ?? []
  changeDraft(t, { refIds: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] })
}

export function beginUploads(t: Owner, names: string[]): Upload[] {
  const d = getDraft(t.id)
  const pending = d?.uploads ?? []
  const batch = names
    .slice(0, 10 - (d?.files.length ?? 0) - pending.length)
    .map((name) => ({ name }))
  if (batch.length) changeDraft(t, { uploads: [...pending, ...batch] })
  return batch
}
export function finishUpload(t: Owner, token: Upload, path?: string): void {
  const d = getDraft(t.id)
  if (!d?.uploads.includes(token)) return
  changeDraft(t, {
    uploads: d.uploads.filter((x) => x !== token),
    files: path ? [...d.files, path] : d.files
  })
  flushDrafts()
}

export function updatePlan(t: Owner, key: string, value?: PlanDraft): void {
  const plans = (getDraft(t.id)?.plans ?? []).filter((p) => p.key !== key)
  if (
    value &&
    (value.editedText !== null || value.pendingQuote || value.comments.length || value.note)
  )
    plans.push(value)
  changeDraft(t, { plans })
}

/** Empties the composer at once; a message that is not accepted comes back to it. */
export async function submitDraft(t: Owner, submit: () => Promise<boolean>): Promise<void> {
  const snapshot = getDraft(t.id)
  if (!snapshot || snapshot.uploads.length || inFlight.has(t.id)) return
  inFlight.set(t.id, { ...snapshot, plans: [] })
  changeDraft(t, { text: '', selection: [0, 0, 'none'], files: [], refIds: [], ask: null })
  flushDrafts()
  const accepted = await submit()
  const sent = inFlight.get(t.id)
  if (!sent) return // the thread was closed
  inFlight.delete(t.id)
  const now = getDraft(t.id)
  if (accepted) put(t.id, now)
  else {
    const merged = withUnsent(sent)
    const lost = new Set([...sent.files, ...(now?.files ?? [])]).size - merged.files.length
    if (lost > 0)
      toast.warning(
        `Up to 10 files per message: ${lost} ${lost === 1 ? 'file was' : 'files were'} left out.`
      )
    put(t.id, { ...merged, revision: ++revision })
  }
  flushDrafts()
}
