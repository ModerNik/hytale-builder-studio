// Settings › AI assistant: which provider drafts with you, its connection, and how many variants run at once.
import type { ReactElement } from 'react'
import { CircleCheck, CircleDashed, CircleX, LoaderCircle, TriangleAlert } from 'lucide-react'
import { Button } from '@/shared/ui/primitives/button'
import { Field } from '@/shared/ui/primitives/field'
import { Input } from '@/shared/ui/primitives/input'
import { NumberField } from '@/shared/ui/primitives/number-field'
import { RadioCard, RadioGroup } from '@/shared/ui/primitives/radio-group'
import { StatusBadge } from '@/shared/ui/status/StatusBadge'
import { SettingsPanel, SettingsRow } from '@/entities/settings/ui/Settings'
import { PROVIDER_TEXT } from '@/features/agent-chat/model/providers'
import { type Provider, type ProviderDiagnostic, type Settings } from '@shared/api'
import { PROVIDERS } from '@shared/constants'
import { ErrorNotice, SettingInput } from './bits'
import { clampCap } from '@/entities/settings/model/cap'
import { useSaveSettings } from '@/entities/settings/model/save'
import { useApiKey, useProviderActions, useProviderBusy, useProviderChecks } from '../model/ai'

/** A provider's check as a badge: Ready, API key needed, Sign-in needed, Not connected, Not reachable (Ollama), Checking…. */
export function ProviderBadge({
  provider,
  check,
  checking
}: {
  provider: Provider
  check: ProviderDiagnostic | undefined
  checking: boolean
}): ReactElement {
  if (!check)
    return checking ? (
      <StatusBadge tone="neutral" icon={LoaderCircle}>
        Checking…
      </StatusBadge>
    ) : (
      <StatusBadge tone="neutral" icon={CircleDashed}>
        Not checked
      </StatusBadge>
    )
  if (check.install)
    return (
      <StatusBadge tone="neutral" icon={CircleDashed}>
        {check.install === 'gitBash' ? 'Git Bash needed' : 'Not installed'}
      </StatusBadge>
    )
  if (check.ok)
    return (
      <StatusBadge tone="success" icon={CircleCheck}>
        {provider === 'ollama' || check.detail.includes('API key') ? 'Ready' : 'Signed in'}
      </StatusBadge>
    )
  if (/API key/.test(check.detail))
    return (
      <StatusBadge tone="warning" icon={TriangleAlert}>
        API key needed
      </StatusBadge>
    )
  if (check.signIn)
    return (
      <StatusBadge tone="warning" icon={TriangleAlert}>
        Sign-in needed
      </StatusBadge>
    )
  return provider === 'ollama' && /refused|reach|connect|ECONN|fetch/i.test(check.detail) ? (
    <StatusBadge tone="danger" icon={CircleX}>
      Not reachable
    </StatusBadge>
  ) : (
    <StatusBadge tone="neutral" icon={CircleDashed}>
      Not connected
    </StatusBadge>
  )
}

export function Ai({ settings }: { settings: Settings }): ReactElement {
  const save = useSaveSettings()
  const checks = useProviderChecks()
  const active = useProviderBusy()
  const cap = clampCap(settings.variantCap)
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <RadioGroup
          aria-label="AI assistant"
          data-issue="ai claude"
          value={settings.provider}
          disabled={save.isPending || active}
          onValueChange={(id) => save.mutate({ provider: id as Provider })}
        >
          {PROVIDERS.map((id) => {
            const check = checks.data?.find((p) => p.provider === id)
            return (
              <RadioCard
                key={id}
                value={id}
                title={PROVIDER_TEXT[id].name}
                description={PROVIDER_TEXT[id].meta}
                badge={<ProviderBadge provider={id} check={check} checking={checks.isFetching} />}
              >
                {id === 'ollama' && <OllamaFields settings={settings} />}
                <ProviderDetail
                  settings={settings}
                  provider={id}
                  check={check}
                  checking={checks.isFetching}
                  recheck={() => void checks.refetch()}
                />
              </RadioCard>
            )
          })}
        </RadioGroup>
        <p className="text-sm text-fg-secondary">Switching the assistant reloads the window.</p>
        <ErrorNotice error={save.error ?? checks.error} />
      </div>
      <SettingsPanel>
        <SettingsRow
          title="Variants drafted at once"
          htmlFor="variant-cap"
          detail={`When you ask for options, this many are drafted side by side, 2 to 6. More is faster but uses more of your AI plan.`}
        >
          <NumberField
            id="variant-cap"
            className="w-32"
            min={2}
            max={6}
            value={cap}
            disabled={save.isPending}
            onValueChange={(v) => v != null && save.mutate({ variantCap: clampCap(v) })}
          />
        </SettingsRow>
      </SettingsPanel>
    </div>
  )
}

/** The chosen card's check: what it found, Check again, and how to sign in when it is signed out. */
const tools = {
  claude: 'Claude Code',
  codex: 'Codex CLI',
  antigravity: 'Antigravity CLI',
  gitBash: 'Git for Windows'
}
export function ProviderDetail({
  settings,
  provider,
  check,
  checking,
  recheck,
  before
}: {
  settings: Settings
  provider: Provider
  check?: ProviderDiagnostic
  checking: boolean
  recheck: () => void
  before?: () => Promise<void>
}): ReactElement {
  const { action, cancel } = useProviderActions(before)
  const save = useSaveSettings()
  const busy = action.isPending || save.isPending
  const login = action.isPending && action.variables === 'login'
  const local = settings.claudeAuth === 'cli'
  const install = check?.install
  return (
    <>
      {provider === 'claude' && !install && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">
              {local ? 'Claude Code account' : 'Anthropic API billing'}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                save.mutate({
                  ...(before ? { provider } : {}),
                  claudeAuth: local ? 'apiKey' : 'cli'
                })
              }
            >
              {local ? 'Use API key' : 'Use Claude Code account'}
            </Button>
          </div>
          {!local && <ApiKey recheck={recheck} />}
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span
          role="status"
          className="min-w-0 flex-[1_1_12rem] text-sm break-words text-fg-secondary"
        >
          {login
            ? provider === 'codex'
              ? 'Finish signing in in your browser.'
              : 'Finish signing in in the provider window.'
            : (check?.detail ?? (checking ? 'Checking…' : ''))}
        </span>
        {install && (
          <Button disabled={busy || checking} onClick={() => action.mutate(install)}>
            {action.isPending && action.variables === install
              ? 'Installing…'
              : 'Install ' + tools[install]}
          </Button>
        )}
        {login ? (
          <Button variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            Cancel sign-in
          </Button>
        ) : (
          check?.signIn && (
            <Button disabled={busy || checking} onClick={() => action.mutate('login')}>
              {provider === 'codex'
                ? 'Sign in with ChatGPT'
                : provider === 'claude'
                  ? 'Sign in to Claude Code'
                  : 'Sign in with Google'}
            </Button>
          )
        )}
        {!login && (
          <Button
            variant="outline"
            disabled={busy || checking}
            onClick={() => action.mutate('check')}
          >
            Check again
          </Button>
        )}
      </div>
      <ErrorNotice error={action.error ?? cancel.error ?? save.error} />
    </>
  )
}

/** The key is write-only here: main keeps it encrypted and only says whether one is saved. */
export function ApiKey({ recheck }: { recheck: () => void }): ReactElement {
  const { saved, key, setKey, save } = useApiKey(recheck)
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate(key)
      }}
    >
      <Field
        label={saved.data ? 'Anthropic API key · saved' : 'Anthropic API key'}
        hint="Usage is billed to your Anthropic Console account. Your key is stored encrypted on this PC."
      >
        <span className="flex flex-wrap gap-2">
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-[1_1_14rem] font-mono text-sm"
            value={key}
            placeholder={saved.data ? 'Enter a new key to replace the saved one' : 'sk-ant-…'}
            onChange={(e) => setKey(e.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={!key.trim() || save.isPending}>
            Save key
          </Button>
          {saved.data && (
            <Button
              type="button"
              variant="ghost"
              disabled={save.isPending}
              onClick={() => save.mutate('')}
            >
              Remove
            </Button>
          )}
        </span>
      </Field>
      <ErrorNotice error={save.error ?? saved.error} />
    </form>
  )
}

function OllamaFields({ settings }: { settings: Settings }): ReactElement {
  return (
    <div className="grid gap-3 @md:grid-cols-2">
      <Field id="setting-ollamaEndpoint" label="Server address" hint="Saves when you leave it.">
        <SettingInput
          setting="ollamaEndpoint"
          value={settings.ollamaEndpoint}
          placeholder="http://127.0.0.1:11434"
          onBlurOnly
        />
      </Field>
      <Field id="setting-ollamaModel" label="Model">
        <SettingInput
          setting="ollamaModel"
          value={settings.ollamaModel}
          placeholder="An installed model, e.g. qwen3-coder"
          mono={false}
          onBlurOnly
        />
      </Field>
    </div>
  )
}
