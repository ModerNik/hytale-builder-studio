// The Agent panel's composer: the kit Composer bound to the active thread. Files come by paste, drop or the clip
// (saved under the build's attachments/); board refs and the Parts tab's selected parts go along as context; the
// permission mode, model and effort, and the skill picker after / ($ for Codex).
import { useBuild } from '@/entities/build/model/builds'
import {
  beginUploads,
  changeDraft,
  discardDraft,
  finishUpload,
  flushDrafts,
  getDraft,
  submitDraft,
  toggleRef,
  useDraft,
  useDrafts
} from '../model/drafts'
import { useEffect, type ReactElement, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Boxes, Compass, FilePen, Images, Shield, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/primitives/button'
import { Checkbox } from '@/shared/ui/primitives/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/primitives/popover'
import { Composer, type Option } from '@/features/agent-chat/ui/Composer'
import {
  availableChatCommands,
  chatCommandUnavailableReason,
  composerPlaceholder,
  skillSigils,
  type ChatCommand,
  type ChatCommandResult
} from '@/features/agent-chat/model/commands'
import { ContextChip, type Attachment } from '@/features/agent-chat/ui/Messages'
import { buildUrl } from '@/shared/lib/urls'
import { useAvailability } from '@/entities/availability/model/availability'
import { errorMessage } from '@/shared/ui/feedback/errors'
import {
  busy,
  dismissSuggestion,
  interrupt,
  resolveAgentPrefs,
  send,
  setMode,
  setPick,
  switchProvider,
  toggleFavorite,
  unstarted,
  useAgent,
  useAgentPrefs,
  useThread,
  type ModelPick
} from '@/features/agent-chat/model/agent'
import { partsContext } from '@/entities/parts/model/parts'
import { refPath, refsText, useRefs } from '@/entities/ref/model/refs'
import {
  attachFile,
  useDraftFiles,
  configureModel,
  useAgentCommands,
  useAgentModels,
  useProviderModels
} from '@/features/agent-chat/model/composer'
import { PROVIDER_TEXT } from '@/features/agent-chat/model/providers'
import { ModelPicker } from '@/features/agent-chat/ui/ModelPicker'
import { useSaveSettings } from '@/entities/settings/model/save'
import type { AgentMode, Provider, Ref } from '@shared/api'

const MAX_FILES = 10 // AgentSendSchema's cap
const MODES: Record<AgentMode, Option> = {
  default: {
    value: 'default',
    label: 'Manual',
    description: 'Asks before each edit and command',
    icon: <Shield aria-hidden className="size-3.5" />
  },
  acceptEdits: {
    value: 'acceptEdits',
    label: 'Accept edits',
    description: 'Runs every edit and command without asking',
    icon: <FilePen aria-hidden className="size-3.5" />
  },
  auto: {
    value: 'auto',
    label: 'Auto',
    description: 'Asks only before it adds an image from outside the workspace',
    icon: <Zap aria-hidden className="size-3.5 text-warning-text" />
  },
  plan: {
    value: 'plan',
    label: 'Plan',
    description: 'Plans first and asks before it edits',
    icon: <Compass aria-hidden className="size-3.5 text-primary-text" />
  }
}
// a pasted screenshot is called image.png: give it a findable name
const fileName = (f: File): string =>
  f.name && f.name !== 'image.png'
    ? f.name
    : `pasted-${Date.now()}.${f.type.split('/')[1] || 'png'}`

export function AgentComposer({
  onCommand,
  inputRef,
  meter,
  modelOpen,
  setModelOpen
}: {
  onCommand(name: ChatCommand, args: string): ChatCommandResult
  inputRef: React.RefObject<HTMLTextAreaElement | null>
  meter?: ReactNode
  modelOpen: boolean
  setModelOpen(open: boolean): void
}): ReactElement {
  const navigate = useNavigate()
  const availability = useAvailability().data
  const id = useThread((t) => t.id)
  const build = useThread((t) => t.build)
  const session = useThread((t) => t.session)
  const sending = useThread((t) => t.sending)
  const provider = useThread((t) => t.state.provider)
  const thread = { id, build, session, state: { provider } }
  const draft = useDraft(id)
  const warning = useDrafts((s) => s.warning)
  const { files = [], uploads = [], refIds = [], ask } = draft ?? {}
  useEffect(() => flushDrafts, [])
  const buildQuery = useBuild(build)
  const version = buildQuery.data?.versions.find((v) => v.path === ask?.version)
  const checks = useDraftFiles(id, files)
  const mode = useThread((t) => t.mode)
  const running = useThread((t) => busy(t.state))
  const steerable = useThread((t) => t.state.status === 'running')
  const live = useThread((t) => t.state.status !== 'off')
  const suggestion = useThread((t) => (t.asks.length ? null : t.suggestion))
  const capabilities = useThread((t) => t.state.capabilities)
  const picks = useAgentPrefs((s) => s.picks)
  const favorites = useAgentPrefs((s) => s.favorites)
  const primary = useAgent((s) => s.primary.provider)
  const started = useThread((t) => !unstarted(t))
  const providers = useProviderModels(modelOpen)
  const saveSettings = useSaveSettings()
  const models = useAgentModels(provider)
  const resolved = resolveAgentPrefs(provider, picks[provider], models.data)
  const board = useRefs(build)
  // what the board has now, so a ref deleted or re-noted there goes as it is
  const refs = (board.data ?? []).filter((r) => refIds.includes(r.id))
  const commands = useAgentCommands(provider, id, live)

  const attach = async (list: File[]): Promise<void> => {
    const tokens = beginUploads(thread, list.map(fileName))
    if (tokens.length < list.length) toast.error(`Up to ${MAX_FILES} files per message.`)
    for (const [index, token] of tokens.entries()) {
      if (!getDraft(id)?.uploads.includes(token)) continue
      await attachFile(build, token.name, list[index]).then(
        (path) => finishUpload(thread, token, path),
        (e) => {
          finishUpload(thread, token)
          toast.error('Couldn’t attach ' + token.name + '. ' + errorMessage(e))
        }
      )
    }
  }
  const go = (text: string): void => {
    if (getDraft(id)?.revision !== draft?.revision) return
    if (!draft?.text) changeDraft(thread, { text, selection: [text.length, text.length, 'none'] })
    const context = [
      refs.length && build ? refsText(build, refs) : '',
      ask ? partsContext(ask.version, ask.parts) : ''
    ]
    void submitDraft(thread, () =>
      send([text, ...context].filter(Boolean).join('\n\n'), { attachments: files, thread: id })
    )
  }
  const pick = (to: Provider, p: Partial<ModelPick>): void => {
    if (!switchProvider(to)) {
      toast.info(
        sending
          ? 'Wait for the message to be sent.'
          : 'Wait for the attachments to finish uploading.'
      )
      return
    }
    setPick(to, p)
    // new threads and the setup checks follow the provider used last
    if (to !== primary) saveSettings.mutate({ provider: to })
    if (!live || to !== provider) return
    const { model, effort, speed } = resolveAgentPrefs(
      to,
      useAgentPrefs.getState().picks[to],
      models.data
    )
    if (model) configureModel(id, { model, effort, speed })
  }
  const openSettings = (): void => void navigate({ to: '/settings', search: { section: 'ai' } })
  const attachments: Attachment[] = [
    ...files.map((path) => ({ path, url: buildUrl(path) })),
    ...uploads.map(({ name }) => ({ path: name, uploading: true }))
  ]
  const missingRefs = refIds.length > refs.length || refs.some((r) => r.missing)
  const draftReason = sending
    ? 'Sending…'
    : files.length && checks.isFetching
      ? 'Checking attachments…'
      : files.length && checks.data?.length
        ? 'Remove missing attachments: ' + checks.data.join(', ')
        : refIds.length && board.isPending
          ? 'Checking references…'
          : missingRefs
            ? 'Remove unavailable references or select them again.'
            : ask && buildQuery.isPending
              ? 'Checking selected parts…'
              : ask && version?.mtime !== ask.mtime
                ? 'The selected version changed or is missing. Remove the parts and select them again.'
                : undefined
  // the check covers the provider in Settings; another one's trouble shows in its picker entry
  const needsSetup = provider === primary && !!availability && !availability.features.ai.ok
  const loadingModels = !resolved.model && models.isPending
  const setupReason = needsSetup
    ? `${PROVIDER_TEXT[provider].name} needs setup.`
    : resolved.model || loadingModels
      ? undefined
      : models.error
        ? `Couldn’t load models. ${errorMessage(models.error)}`
        : 'No models are available.'
  const disabledReason =
    draftReason ?? setupReason ?? (loadingModels ? 'Loading models…' : undefined)
  // every reason that ends by itself reads "…ing…"; the others need the user
  const waiting = disabledReason !== setupReason && !!disabledReason?.endsWith('…')

  return (
    <Composer
      onSend={go}
      onStop={() => void interrupt()}
      running={running}
      steerable={steerable}
      disabledReason={disabledReason}
      waiting={waiting}
      disabledAction={
        !draftReason && setupReason
          ? {
              label: needsSetup ? 'Set up' : 'Provider settings',
              onClick: openSettings
            }
          : undefined
      }
      meter={meter}
      draftWarning={warning}
      onDiscard={draft ? () => discardDraft(id) : undefined}
      draft={{
        inputRef,
        text: draft?.text ?? '',
        selection: draft?.selection ?? [0, 0, 'none'],
        change: (text, start, end, direction) =>
          changeDraft(thread, { text, selection: [start, end, direction] })
      }}
      sigils={skillSigils(capabilities)}
      commands={commands.data ?? []}
      chatCommands={availableChatCommands(capabilities)}
      onCommand={(name, args) => {
        if (name === 'skills') {
          const unavailable = chatCommandUnavailableReason('skills', capabilities)
          if (unavailable) {
            toast.info(unavailable)
            return
          }
          if (commands.data?.some((c) => c.skill !== false)) return 'skills'
          if (commands.error) toast.error(errorMessage(commands.error))
          else
            toast.info(
              commands.isPending
                ? 'Skills are loading. Try again shortly.'
                : 'No skills are available.'
            )
          return
        }
        return onCommand(name, args)
      }}
      attachments={attachments}
      onAttach={capabilities.attachments ? (fs) => void attach(fs) : undefined}
      onRemoveAttachment={(p) => changeDraft(thread, { files: files.filter((f) => f !== p) })}
      maxFiles={MAX_FILES}
      picks={
        board.data && {
          label: 'References from the board',
          items: board.data.map((r) => ({
            id: r.id,
            label: r.note || r.url || r.title || r.id,
            image: r.kind === 'image' ? buildUrl(refPath(build, r)) : undefined,
            checked: refIds.includes(r.id)
          })),
          onToggle: (rid) => toggleRef(thread, rid)
        }
      }
      context={
        (ask || refIds.length > 0) && (
          <>
            {ask && (
              <ContextChip
                icon={Boxes}
                title={partsContext(ask.version, ask.parts)}
                removeLabel="Remove the selected parts"
                onRemove={() => changeDraft(thread, { ask: null })}
              >
                {ask.parts.length === 1
                  ? ask.parts[0].name === '-'
                    ? 'Untagged blocks'
                    : ask.parts[0].name
                  : `${ask.parts.length} parts`}{' '}
                of {ask.version.split('/').pop()}
              </ContextChip>
            )}
            {refIds.length > 0 && (
              <ContextChip
                icon={Images}
                title={refs.map((r) => r.note || r.url || r.title).join('\n')}
                removeLabel="Remove the references"
                onRemove={() => changeDraft(thread, { refIds: [] })}
              >
                {missingRefs
                  ? 'Unavailable references'
                  : refs.length === 1
                    ? '1 reference'
                    : `${refs.length} references`}
              </ContextChip>
            )}
          </>
        )
      }
      modes={capabilities.modes.map((m) => MODES[m])}
      mode={mode}
      onModeChange={(m) => void setMode(m as AgentMode)}
      modelPicker={
        <ModelPicker
          provider={provider}
          current={resolved}
          providers={providers}
          favorites={favorites}
          onPick={pick}
          onFavorite={toggleFavorite}
          onSetUp={openSettings}
          started={started}
          open={modelOpen}
          onOpenChange={setModelOpen}
        />
      }
      suggestion={suggestion}
      onDismissSuggestion={dismissSuggestion}
      placeholder={composerPlaceholder(capabilities)}
    />
  )
}

/**
 * References from the build's board to send with the next message (the composer and the Brief dialog):
 * a button with how many are picked, opening a checklist. Hidden while the board is empty.
 */
export function RefsPicker({
  build,
  picked,
  onChange
}: {
  build: string
  picked: Ref[]
  onChange: (refs: Ref[]) => void
}): ReactElement | null {
  const refs = useRefs(build)
  // a ref deleted or re-noted on the board: send what the board has now
  useEffect(() => {
    if (!refs.data) return
    const now = picked.flatMap((p) => refs.data.filter((r) => r.id === p.id))
    if (now.length !== picked.length || now.some((r, i) => r !== picked[i])) onChange(now)
  }, [refs.data]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!refs.data?.length) return null
  const has = (r: Ref): boolean => picked.some((p) => p.id === r.id)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className="h-(--density-control-sm)">
          <Images aria-hidden />
          {picked.length
            ? `${picked.length} of ${refs.data.length} references`
            : 'Attach references'}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-1">
        <p className="px-2 py-1.5 text-sm text-fg-secondary">
          References from the board go with the next message.
        </p>
        <ul className="max-h-64 overflow-y-auto">
          {refs.data.map((r) => (
            <li key={r.id}>
              <label className="flex min-h-(--density-row) cursor-pointer items-center gap-2 rounded-md px-2 py-1 hover:bg-surface-hover">
                <Checkbox
                  checked={has(r)}
                  onCheckedChange={() =>
                    onChange(has(r) ? picked.filter((p) => p.id !== r.id) : [...picked, r])
                  }
                />
                {r.kind === 'image' ? (
                  <img
                    src={buildUrl(refPath(build, r))}
                    alt=""
                    className="size-8 shrink-0 rounded-sm object-cover"
                  />
                ) : (
                  <span className="w-8 shrink-0 text-center text-xs text-fg-muted">
                    {r.kind === 'link' ? 'link' : 'note'}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate">{r.note || r.url || r.title}</span>
              </label>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
