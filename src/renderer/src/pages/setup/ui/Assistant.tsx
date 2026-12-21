import type { ReactElement } from 'react'
import { Button } from '@/shared/ui/primitives/button'
import { Field } from '@/shared/ui/primitives/field'
import { Input } from '@/shared/ui/primitives/input'
import { RadioCard, RadioGroup } from '@/shared/ui/primitives/radio-group'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
import { type Provider } from '@shared/api'
import { PROVIDERS } from '@shared/constants'
import { PROVIDER_TEXT } from '@/features/agent-chat/model/providers'
import { ProviderDetail, ProviderBadge } from '@/pages/settings/ui/Ai'
import { StepHeader, type StepProps } from './parts'
import { useProviderBusy, useProviderChecks } from '@/pages/settings/model/ai'

export function Assistant({ form, patch, act, save }: StepProps): ReactElement {
  const checks = useProviderChecks()
  const active = useProviderBusy()
  return (
    <div className="flex flex-col gap-6">
      <StepHeader eyebrow="Step 5 of 6 · Optional" title="Pick an AI assistant">
        The assistant drafts and revises builds with you. You can switch at any time.
      </StepHeader>
      <RadioGroup
        aria-label="AI assistant"
        value={form.provider}
        disabled={active}
        onValueChange={(id) => patch({ provider: id as Provider })}
      >
        {PROVIDERS.map((id) => {
          const check = checks.data?.find((c) => c.provider === id)
          return (
            <RadioCard
              key={id}
              value={id}
              title={PROVIDER_TEXT[id].name}
              description={id === 'ollama' ? 'Runs on your PC' : PROVIDER_TEXT[id].meta}
              badge={<ProviderBadge provider={id} check={check} checking={checks.isFetching} />}
            >
              {(id !== 'ollama' || check?.install) && (
                <ProviderDetail
                  settings={form}
                  provider={id}
                  check={check}
                  checking={checks.isFetching}
                  before={save}
                  recheck={() => void checks.refetch()}
                />
              )}
              {id === 'ollama' && (
                <>
                  <p className="text-sm text-fg-secondary">
                    Hytale Builder Studio connects to an Ollama server you already run. It doesn’t
                    install Ollama or models.
                  </p>
                  <div className="flex flex-wrap items-end gap-2">
                    <Field label="Ollama server address" className="flex-[2_1_14rem]">
                      <Input
                        placeholder="http://127.0.0.1:11434"
                        spellCheck={false}
                        value={form.ollamaEndpoint}
                        onChange={(e) => patch({ ollamaEndpoint: e.target.value })}
                        className="font-mono text-sm"
                      />
                    </Field>
                    <Field label="Installed model name" className="flex-[1_1_10rem]">
                      <Input
                        placeholder="e.g. qwen3:14b"
                        spellCheck={false}
                        value={form.ollamaModel}
                        onChange={(e) => patch({ ollamaModel: e.target.value })}
                        className="font-mono text-sm"
                      />
                    </Field>
                    <Button
                      variant="outline"
                      disabled={checks.isFetching}
                      onClick={() =>
                        act(async () => {
                          await save()
                          await checks.refetch()
                        })
                      }
                    >
                      Test connection
                    </Button>
                  </div>
                  {check && !check.ok && (
                    <InlineNotice tone="danger" className="text-sm">
                      {check.detail}
                    </InlineNotice>
                  )}
                </>
              )}
            </RadioCard>
          )
        })}
      </RadioGroup>
      {checks.error && <InlineNotice tone="danger">{String(checks.error)}</InlineNotice>}
      <p className="text-sm text-fg-secondary">
        Claude, Codex and Antigravity send your prompts to their online services. Ollama stays on
        your PC.
      </p>
    </div>
  )
}
