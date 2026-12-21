import { create } from 'zustand'
import { z } from 'zod'
import { ProviderSchema, type Provider, type Settings } from '@shared/api'
import { queryClient } from '@/shared/api/studio'

const xyz = z.tuple([z.number(), z.number(), z.number()])
const part = z.object({
  name: z.string(),
  blocks: z.number(),
  box: z.tuple([xyz, xyz]),
  sources: z.array(z.tuple([z.string(), z.number(), z.string()]))
})
const planSchema = z.object({
  key: z.string(),
  editedText: z.string().nullable(),
  pendingQuote: z.string().nullable(),
  commentDraft: z.string(),
  comments: z.array(z.object({ id: z.string(), quote: z.string(), text: z.string() })),
  note: z.string()
})
export type PlanDraft = z.infer<typeof planSchema>
const saved = z.object({
  id: z.uuid(),
  build: z.string().min(1),
  provider: ProviderSchema,
  session: z.uuid().nullable(),
  text: z.string(),
  selection: z.tuple([
    z.int().nonnegative(),
    z.int().nonnegative(),
    z.enum(['none', 'forward', 'backward'])
  ]),
  files: z.array(z.string()).max(10),
  refIds: z.array(z.string()),
  ask: z.object({ version: z.string(), mtime: z.number(), parts: z.array(part).min(1) }).nullable(),
  plans: z.array(planSchema)
})
type Saved = z.infer<typeof saved>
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
      const parsed = saved.safeParse(row)
      if (!parsed.success) {
        invalid = true
        continue
      }
      const d = parsed.data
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
    const rows = Object.values(useDrafts.getState().byId).filter(hasWork)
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
export function discardDraft(id: string): void {
  if (getDraft(id)) put(id)
  flushDrafts()
}
export function matchingDrafts(build: string, provider: Provider): Draft[] {
  loadDrafts()
  return Object.values(useDrafts.getState().byId).filter(
    (d) => d.build === build && d.provider === provider
  )
}
export function associate(t: Owner, session: string): void {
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

export async function submitDraft(t: Owner, submit: () => Promise<boolean>): Promise<void> {
  const snapshot = getDraft(t.id)
  flushDrafts()
  if (!snapshot || snapshot.uploads.length || !(await submit())) return
  const current = getDraft(t.id)
  if (current?.revision === snapshot.revision) {
    changeDraft(t, { text: '', selection: [0, 0, 'none'], files: [], refIds: [], ask: null })
    flushDrafts()
  }
}
