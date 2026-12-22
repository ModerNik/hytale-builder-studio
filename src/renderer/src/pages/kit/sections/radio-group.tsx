import type { ReactElement } from 'react'
import { Field, Fieldset } from '@/shared/ui/primitives/field'
import { RadioCard, RadioGroup, RadioGroupItem } from '@/shared/ui/primitives/radio-group'
import { Badge } from '@/shared/ui/primitives/badge'
import { Button } from '@/shared/ui/primitives/button'
import { forceFocus, RTL_TEXT, Specimen, Specimens } from '../specimen'

export const meta = { group: 'Forms', title: 'Radio group' }

export default function RadioGroupSection(): ReactElement {
  return (
    <div className="flex flex-col gap-6">
      <Specimens>
        <Specimen label="unchecked / checked">
          <RadioGroup defaultValue="b" aria-label="States" className="flex">
            <RadioGroupItem value="a" aria-label="Unchecked" />
            <RadioGroupItem value="b" aria-label="Checked" />
          </RadioGroup>
        </Specimen>
        <Specimen label="focus">
          <RadioGroup aria-label="Focus">
            <RadioGroupItem value="a" aria-label="Focus" className={forceFocus} tabIndex={-1} />
          </RadioGroup>
        </Specimen>
        <Specimen label="invalid">
          <RadioGroup aria-label="Invalid">
            <RadioGroupItem value="a" aria-label="Invalid" aria-invalid />
          </RadioGroup>
        </Specimen>
        <Specimen label="disabled / disabled checked">
          <RadioGroup defaultValue="b" disabled aria-label="Disabled" className="flex">
            <RadioGroupItem value="a" aria-label="Disabled" />
            <RadioGroupItem value="b" aria-label="Disabled checked" />
          </RadioGroup>
        </Specimen>
      </Specimens>
      <div className="grid gap-6 md:grid-cols-2">
        <Fieldset legend="Export format" description="Arrow keys change the choice.">
          <RadioGroup defaultValue="prefab" aria-label="Export format">
            <Field label=".prefab.json" hint="Readable JSON, the default" orientation="horizontal">
              <RadioGroupItem value="prefab" />
            </Field>
            <Field
              label=".lpf"
              hint="Binary, for builds over 300,000 blocks"
              orientation="horizontal"
            >
              <RadioGroupItem value="lpf" />
            </Field>
            <Field label="Both" hint="Write .prefab.json and .lpf" orientation="horizontal">
              <RadioGroupItem value="both" disabled />
            </Field>
          </RadioGroup>
        </Fieldset>
        <Fieldset
          legend="AI assistant"
          description="Card variant: the whole card is the radio. The chosen card shows its check."
          className="md:col-span-2"
        >
          <RadioGroup defaultValue="claude" aria-label="AI assistant" className="gap-2">
            <RadioCard
              value="claude"
              title="Claude Code"
              description="Anthropic's agent, run on this computer"
              badge={<Badge variant="success">Signed in</Badge>}
            >
              <p className="text-sm text-fg-secondary">Signed in through Claude Code</p>
              <Button size="sm" variant="outline" className="self-start">
                Check again
              </Button>
            </RadioCard>
            <RadioCard
              value="codex"
              title="Codex"
              description="OpenAI's agent, signs in with ChatGPT"
              badge={<Badge variant="warning">Sign-in needed</Badge>}
            >
              <Button size="sm" className="self-start">
                Sign in with ChatGPT
              </Button>
            </RadioCard>
            <RadioCard
              value="antigravity"
              title="Antigravity"
              description="Google · Antigravity CLI"
              badge={<Badge variant="outline">Not installed</Badge>}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm">Install Antigravity CLI</Button>
                <Button size="sm" variant="outline">
                  Check again
                </Button>
              </div>
            </RadioCard>
            <RadioCard
              value="ollama"
              title="Ollama"
              description="Local models; no account"
              badge={<Badge variant="outline">Not connected</Badge>}
            />
            <RadioCard
              value="other"
              title="Git for Windows"
              description="Claude Code needs Git Bash"
              badge={<Badge variant="secondary">Installing…</Badge>}
              disabled
            />
          </RadioGroup>
        </Fieldset>
        <div dir="rtl">
          <Fieldset legend={RTL_TEXT}>
            <RadioGroup defaultValue="a" aria-label="RTL" dir="rtl">
              <Field label="א" orientation="horizontal">
                <RadioGroupItem value="a" />
              </Field>
              <Field label="ב" orientation="horizontal">
                <RadioGroupItem value="b" />
              </Field>
            </RadioGroup>
          </Fieldset>
        </div>
      </div>
    </div>
  )
}
