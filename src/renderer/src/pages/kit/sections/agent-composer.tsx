import { useState, type ReactElement } from 'react'
import { Boxes, Compass, FilePen, Images, Shield, Zap } from 'lucide-react'
import { Composer, ContextRing, type Option } from '@/features/agent-chat/ui/Composer'
import { McpPopoverContent } from '@/features/agent-chat/ui/AgentMcp'
import { ModelPicker } from '@/features/agent-chat/ui/ModelPicker'
import { ProviderIcon } from '@/features/agent-chat/ui/ProviderIcon'
import { resolveAgentPrefs, type ModelPick } from '@/features/agent-chat/model/agent'
import type { ProviderModels } from '@/features/agent-chat/model/composer'
import { PROVIDER_TEXT } from '@/features/agent-chat/model/providers'
import { ContextChip, type Attachment } from '@/features/agent-chat/ui/Messages'
import { UsageLimitsList } from '@/features/agent-chat/ui/UsageLimitsDialog'
import type { ProviderLimits } from '@/features/agent-chat/model/limits'
import { ThreadListItem } from '@/features/agent-chat/ui/ThreadListItem'
import { THREAD_STATUSES, type ThreadStatus } from '@/features/agent-chat/model/thread-list'
import { ContextDialog, RewindDialog } from '@/features/agent-chat/ui/CommandDialogs'
import { Button } from '@/shared/ui/primitives/button'
import { DropdownMenuItem } from '@/shared/ui/primitives/dropdown-menu'
import type { Provider } from '@shared/api'
import { PROVIDERS } from '@shared/constants'
import hero from '../../../../../../.github/assets/hero.png?url'
import { Cell, Grid, Narrow, Sub, Touch } from '../composites-demo'

export const meta = { group: 'Agent', title: 'Composer and threads' }

const MODES: Option[] = [
  {
    value: 'default',
    label: 'Manual',
    description: 'Asks before each edit and command',
    icon: <Shield aria-hidden className="size-3.5" />
  },
  {
    value: 'acceptEdits',
    label: 'Accept edits',
    description: 'Runs edits and commands without asking',
    icon: <FilePen aria-hidden className="size-3.5" />
  },
  {
    value: 'auto',
    label: 'Auto',
    description: 'Asks only before it adds an image from outside the workspace',
    icon: <Zap aria-hidden className="size-3.5 text-warning-text" />
  },
  {
    value: 'plan',
    label: 'Plan',
    description: 'Plans first and asks before it edits',
    icon: <Compass aria-hidden className="size-3.5 text-primary-text" />
  }
]
const FAST = [{ value: 'fast', name: 'Fast', description: 'Quicker replies, higher usage rate' }]
const PROVIDER_MODELS: ProviderModels[] = [
  {
    provider: 'claude',
    check: { provider: 'claude', ok: true, detail: '' },
    models: [
      {
        value: 'opus',
        name: 'Opus',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        speeds: FAST
      },
      { value: 'sonnet', name: 'Sonnet', efforts: ['low', 'medium', 'high'] },
      { value: 'haiku', name: 'Haiku', efforts: [] }
    ],
    error: null
  },
  {
    provider: 'codex',
    check: { provider: 'codex', ok: true, detail: '' },
    models: [
      { value: 'gpt-5.4', name: 'GPT-5.4', efforts: ['low', 'medium', 'high'], speeds: FAST },
      { value: 'gpt-5.4-mini', name: 'GPT-5.4 mini', efforts: ['low', 'medium'] }
    ],
    error: null
  },
  {
    provider: 'antigravity',
    check: {
      provider: 'antigravity',
      ok: false,
      signIn: true,
      detail: 'Sign in through Antigravity CLI with your Google account.'
    },
    error: null
  },
  {
    provider: 'ollama',
    check: { provider: 'ollama', ok: true, detail: '' },
    models: [{ value: 'qwen3-coder', name: 'Qwen3 Coder' }],
    error: null
  }
]
const COMMANDS = [
  { name: 'compact', description: 'Summarize the conversation to free context' },
  { name: 'build-review', description: 'Render a sheet and judge it against the brief' },
  { name: 'review', hint: '[question]', description: 'Open Review and wait for the review' },
  { name: 'log-round', description: 'Append a Round gist to DESIGN.md' }
]

function ModelPickerDemo({ start, started }: { start: Provider; started?: boolean }): ReactElement {
  const [open, setOpen] = useState(false)
  const [provider, setProvider] = useState(start)
  const [picks, setPicks] = useState<Partial<Record<Provider, Partial<ModelPick>>>>({
    claude: { model: 'opus', effort: 'high', speed: 'fast' }
  })
  const [favorites, setFavorites] = useState(['codex:gpt-5.4'])
  return (
    <ModelPicker
      provider={provider}
      current={resolveAgentPrefs(
        provider,
        picks[provider],
        PROVIDER_MODELS.find((p) => p.provider === provider)?.models
      )}
      providers={PROVIDER_MODELS}
      favorites={favorites}
      onPick={(to, pick) => {
        setProvider(to)
        setPicks((p) => ({ ...p, [to]: { ...p[to], ...pick } }))
      }}
      onFavorite={(key) =>
        setFavorites((f) => (f.includes(key) ? f.filter((k) => k !== key) : [...f, key]))
      }
      onSetUp={() => setOpen(false)}
      started={started}
      open={open}
      onOpenChange={setOpen}
    />
  )
}

function LiveComposer({
  running: startRunning = false,
  steerable = false,
  narrow = false,
  initialSuggestion = null
}: {
  running?: boolean
  steerable?: boolean
  narrow?: boolean
  initialSuggestion?: string | null
}): ReactElement {
  const [mode, setMode] = useState(narrow ? 'acceptEdits' : 'default')
  const [running, setRunning] = useState(startRunning)
  const [sent, setSent] = useState('')
  const [suggestion, setSuggestion] = useState<string | null>(initialSuggestion)
  const [files, setFiles] = useState<Attachment[]>([
    { path: 'builds/stone_watchtower/attachments/pasted-1730662800.png', url: hero },
    { path: 'builds/stone_watchtower/attachments/gatehouse_notes.md' }
  ])
  const [parts, setParts] = useState(true)
  const [refs, setRefs] = useState<string[]>(['r1'])
  return (
    <div className="flex flex-col gap-2">
      <Composer
        onSend={(t) => {
          setSent(t)
          setRunning(true)
        }}
        onStop={() => setRunning(false)}
        running={running}
        steerable={steerable}
        commands={COMMANDS}
        onCommand={(name) => {
          setSent('/' + name)
          return name === 'skills' ? name : undefined
        }}
        attachments={files}
        onAttach={(fs) => setFiles((f) => [...f, ...fs.map((x) => ({ path: x.name }))])}
        onRemoveAttachment={(p) => setFiles((f) => f.filter((x) => x.path !== p))}
        picks={{
          label: 'References from the board',
          items: REFS.map((r) => ({ ...r, checked: refs.includes(r.id) })),
          onToggle: (id) =>
            setRefs((rs) => (rs.includes(id) ? rs.filter((r) => r !== id) : [...rs, id]))
        }}
        context={
          <>
            {refs.length > 0 && (
              <ContextChip
                icon={Images}
                removeLabel="Remove the references"
                onRemove={() => setRefs([])}
              >
                {refs.length === 1 ? '1 reference' : `${refs.length} references`}
              </ContextChip>
            )}
            {parts && (
              <ContextChip
                icon={Boxes}
                title={
                  'keep/roof of stone_watchtower_v3.prefab.json\nbox (0, 19, 0)–(15, 27, 15), build.py:88'
                }
                removeLabel="Remove the selected parts"
                onRemove={() => setParts(false)}
              >
                keep/roof of stone_watchtower_v3.prefab.json
              </ContextChip>
            )}
          </>
        }
        modes={MODES}
        mode={mode}
        onModeChange={setMode}
        modelPicker={<ModelPickerDemo start={narrow ? 'codex' : 'claude'} />}
        suggestion={suggestion}
        onDismissSuggestion={() => setSuggestion(null)}
        meter={<ContextRing context={{ tokens: 62_000, max: 200_000 }} onClick={() => undefined} />}
      />
      {sent && <p className="text-sm text-fg-muted">Sent (demo): “{sent}”</p>}
    </div>
  )
}

function CommandDialogsDemo(): ReactElement {
  const [dialog, setDialog] = useState<'rewind' | 'context' | null>(null)
  const [point, setPoint] = useState('roof')
  const close = (): void => setDialog(null)
  const preview =
    point === 'tower'
      ? {
          files: [],
          unavailable: 'File checkpoint is unavailable: Another turn was running on this build.'
        }
      : point === 'stone'
        ? {
            files: [],
            unavailable:
              'File checkpoint is unavailable: a later turn could not be checkpointed (Another turn was running on this build.)'
          }
        : { files: ['build.py', 'DESIGN.md'], unavailable: null }
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" onClick={() => setDialog('rewind')}>
        Open rewind
      </Button>
      <Button size="sm" variant="outline" onClick={() => setDialog('context')}>
        Open context
      </Button>
      {dialog === 'rewind' && (
        <RewindDialog
          points={[
            {
              id: 'roof',
              text: 'Raise the gatehouse roof by two blocks.',
              checkpoint: { status: 'available', changedFiles: 2 }
            },
            {
              id: 'tower',
              text: 'Add lanterns along the wall walk.',
              checkpoint: {
                status: 'unavailable',
                reason: 'Another turn was running on this build.'
              }
            },
            {
              id: 'stone',
              text: 'Try a darker stone palette.',
              checkpoint: { status: 'available', changedFiles: 1 }
            }
          ]}
          point={point}
          onPoint={setPoint}
          preview={preview}
          loading={false}
          running={false}
          onClose={close}
          onRewind={close}
        />
      )}
      {dialog === 'context' && (
        <ContextDialog
          context={{
            tokens: 48_400,
            max: 200_000,
            categories: [{ name: 'Messages', tokens: 36_000 }]
          }}
          onCompact={close}
          onClose={close}
        />
      )}
    </div>
  )
}

const HOUR = 3_600_000
const LIMITS: ProviderLimits[] = [
  {
    provider: 'claude',
    check: { provider: 'claude', ok: true, detail: '' },
    usage: {
      plan: 'Max',
      limits: [
        { name: '5-hour limit', used: 46, resetsAt: Date.now() + 2.2 * HOUR },
        { name: 'Weekly limit', used: 78, resetsAt: Date.now() + 70 * HOUR },
        { name: 'Weekly limit, Opus', used: 93, resetsAt: Date.now() + 70 * HOUR }
      ]
    },
    error: null
  },
  {
    provider: 'codex',
    check: { provider: 'codex', ok: true, detail: '' },
    error: new Error('Provider connection closed')
  },
  {
    provider: 'antigravity',
    check: { provider: 'antigravity', ok: false, detail: '' },
    error: null
  },
  {
    provider: 'ollama',
    check: { provider: 'ollama', ok: true, detail: '' },
    usage: { plan: null, limits: [] },
    error: null
  }
]

const REFS = [
  { id: 'r1', label: 'Gatehouse with a portcullis', image: hero },
  { id: 'r2', label: 'Darkwood roof, steep eaves', image: hero },
  { id: 'r3', label: 'https://example.com/keep-reference' }
]

function McpPopoverDemo(): ReactElement {
  const [servers, setServers] = useState([
    { name: 'studio', status: 'connected', scope: 'sdk', error: null },
    { name: 'context7', status: 'connected', scope: 'project', error: null },
    { name: 'filesystem', status: 'disabled', scope: 'project', error: null }
  ])
  return (
    <div className="max-w-96 rounded-lg border border-border-default bg-surface-overlay p-3 shadow-lg">
      <McpPopoverContent
        buildName="stone_watchtower"
        workspace="C:\\Users\\builder\\hytale-workspace"
        live
        canToggle
        servers={servers}
        onToggle={(name, on) =>
          setServers((prev) =>
            prev.map((s) => (s.name === name ? { ...s, status: on ? 'connected' : 'disabled' } : s))
          )
        }
        onOpenSettings={() => undefined}
      />
    </div>
  )
}

export default function AgentComposer(): ReactElement {
  return (
    <div>
      <Sub
        title="Composer"
        note="One card holds the message, its context and every control. Type / for commands. Enter runs the selected command or inserts a provider skill. Tab completes an entry, Escape closes, and Shift Tab cycles the permission mode."
      >
        <Grid min="24rem">
          <Cell
            label="Interactive: attachments, a reference and a parts chip"
            surface="none"
            className="overflow-hidden"
          >
            <Narrow width={24}>
              <LiveComposer />
            </Narrow>
          </Cell>
          <Cell label="Recovered draft with missing context" surface="none">
            <Composer
              initialText="Check the east wall"
              onSend={() => undefined}
              onStop={() => undefined}
              onDiscard={() => undefined}
              disabledReason="Remove the missing attachment: east.png"
              draftWarning="Draft changes could not be saved on this device."
              attachments={[{ path: 'builds/castle/attachments/east.png' }]}
              onRemoveAttachment={() => undefined}
            />
          </Cell>
          <Cell label="Running: Stop instead of Send" surface="none" className="overflow-hidden">
            <LiveComposer running />
          </Cell>
          <Cell
            label="Running, steerable: Steer joins Stop once there is text"
            surface="none"
            className="overflow-hidden"
          >
            <LiveComposer running steerable />
          </Cell>
          <Cell
            label="Ghost-text suggestion (Tab edits, Enter sends, Esc dismisses)"
            surface="none"
            className="overflow-hidden"
          >
            <Narrow width={24}>
              <LiveComposer initialSuggestion="Run build.py proto and show the render sheet" />
            </Narrow>
          </Cell>
          <Cell
            label="Needs setup (disabled), Ollama: no effort"
            surface="none"
            className="overflow-hidden"
          >
            <Composer
              onSend={() => undefined}
              onStop={() => undefined}
              modelPicker={<ModelPickerDemo start="ollama" />}
              sigils={['$', '/']}
              disabledReason="Ollama needs setup."
              disabledAction={{ label: 'Set up', onClick: () => undefined }}
              modes={MODES.slice(0, 3)}
              mode="auto"
              onModeChange={() => undefined}
              attachments={[
                { path: 'builds/stone_watchtower/attachments/site_photo.jpg', uploading: true }
              ]}
              onAttach={() => undefined}
            />
          </Cell>
          <Cell label="Minimum Chat dock, touch density" surface="none">
            <Narrow width={22}>
              <Touch>
                <LiveComposer narrow />
              </Touch>
            </Narrow>
          </Cell>
        </Grid>
      </Sub>
      <Sub
        title="Model picker"
        note="Provider rail with favorites, models with search, reasoning levels and speed. Antigravity is not set up here; Haiku and Ollama have no levels."
      >
        <Grid min="16rem">
          <Cell label="Fast, new thread">
            <ModelPickerDemo start="claude" />
          </Cell>
          <Cell label="Started thread: another provider continues it">
            <ModelPickerDemo start="codex" started />
          </Cell>
          <Cell label="No levels or speeds">
            <ModelPickerDemo start="ollama" />
          </Cell>
          <Cell label="Provider marks">
            <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {PROVIDERS.map((p) => (
                <span key={p} className="flex items-center gap-1.5 text-sm">
                  <ProviderIcon provider={p} /> {PROVIDER_TEXT[p].name}
                </span>
              ))}
            </span>
          </Cell>
        </Grid>
      </Sub>
      <Sub
        title="Usage limits"
        note="The body of the Usage limits dialog: every provider, the chat's own first. The ring sits beside Send and shows a dash until the provider reports its context."
      >
        <Grid min="24rem">
          <Cell label="Limits, an error, not connected, no limits">
            <UsageLimitsList providers={LIMITS} />
          </Cell>
          <Cell label="Could not be refreshed: the last numbers stay">
            <UsageLimitsList
              providers={[
                { ...LIMITS[0], error: new Error('Claude didn’t answer. Try again later.') }
              ]}
            />
          </Cell>
          <Cell label="Loading">
            <UsageLimitsList
              providers={[
                { provider: 'claude', check: LIMITS[0].check, error: null },
                { provider: 'codex', error: null }
              ]}
            />
          </Cell>
          <Cell label="Context ring: nothing reported, 31%, 78%, 93%">
            <span className="@container flex w-96 gap-2">
              {[null, 62_000, 156_000, 186_000].map((tokens) => (
                <ContextRing
                  key={tokens}
                  context={tokens === null ? null : { tokens, max: 200_000 }}
                  onClick={() => undefined}
                />
              ))}
            </span>
          </Cell>
        </Grid>
      </Sub>
      <Sub
        title="MCP quick-connect popover"
        note="Single-view popover with build-aware copyable chat prompt, client setup commands, and live embedded server toggles."
      >
        <Cell label="Connected thread with custom servers" surface="none">
          <McpPopoverDemo />
        </Cell>
      </Sub>
      <Sub
        title="Chat command dialogs"
        note="Rewind shows the affected build files before restoration. Context uses aligned token counts."
      >
        <CommandDialogsDemo />
      </Sub>
      <Sub
        title="ThreadListItem"
        note="A thread in the list: a status, or the time of its last activity. The check settles an idle thread and shows with More on hover and focus; a busy one keeps its status in view."
      >
        <Grid min="24rem">
          <Cell label="Threads">
            <ThreadRowsDemo />
          </Cell>
          <Cell label="Touch density">
            <Touch>
              <ThreadRowsDemo />
            </Touch>
          </Cell>
        </Grid>
      </Sub>
    </div>
  )
}

const THREAD_TITLES: Record<ThreadStatus, string> = {
  approval: 'Fix the floating blocks',
  input: 'Which gate style fits the wall?',
  working: 'Taller keep, darker roof',
  waiting: 'Render all four sides',
  failed: 'Loading crane',
  done: 'Interior stairs and floors with a very long title that has to truncate'
}

function ThreadRowsDemo(): ReactElement {
  const [now] = useState(() => Date.now())
  const noop = (): void => undefined
  const menu = <DropdownMenuItem>Rename</DropdownMenuItem>
  return (
    <div className="flex flex-col">
      {THREAD_STATUSES.map((status) => (
        <ThreadListItem
          key={status}
          title={THREAD_TITLES[status]}
          provider="claude"
          status={status}
          active={status === 'working'}
          menu={menu}
          onSelect={noop}
          onSettle={status === 'failed' || status === 'done' ? noop : undefined}
        />
      ))}
      <ThreadListItem
        title="Palette with more sandstone"
        provider="codex"
        at={now - 2 * 3_600_000}
        menu={menu}
        onSelect={noop}
        onSettle={noop}
      />
      <ThreadListItem
        title="First draft of the tower"
        provider="antigravity"
        at={now - 20 * 86_400_000}
        settled
        menu={menu}
        onSelect={noop}
        onUnsettle={noop}
      />
    </div>
  )
}
