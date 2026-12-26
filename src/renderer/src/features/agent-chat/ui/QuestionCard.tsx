import { useEffect, useId, useState, type ReactElement } from 'react'
import { Check, ChevronRight, MessageCircleQuestion, Send } from 'lucide-react'
import type { AgentQuestion } from '@shared/api'
import { cn } from '@/shared/lib/utils'
import { Tip } from '@/shared/ui/common/Tip'
import { Button } from '@/shared/ui/primitives/button'
import { Checkbox } from '@/shared/ui/primitives/checkbox'
import { Input } from '@/shared/ui/primitives/input'
import { Textarea } from '@/shared/ui/primitives/textarea'
import { Prose } from '@/shared/ui/code/Prose'

export interface QuestionCardProps {
  questions: AgentQuestion[]
  onSubmit: (
    answers: Record<string, string[]>,
    annotations?: Record<string, { preview?: string; notes?: string }>
  ) => void
  onSkip: () => void
  /** The ask's id: answers not sent yet come back when the card does. */
  draftKey?: string
  className?: string
}

const card =
  'min-w-0 rounded-2xl border border-primary-subtle-border bg-surface-raised p-4 wrap-anywhere'
const heading = 'flex items-center gap-2 text-sm font-semibold text-primary-text'
const counter = 'ml-auto text-xs font-medium text-fg-secondary tabular-nums'

export function QuestionSummary({
  answers
}: {
  answers: { question: string; answer: string | null }[]
}): ReactElement {
  const count = answers.filter((a) => a.answer).length
  return (
    <section className={card}>
      <h3 className={heading}>
        <Check aria-hidden className="size-4" />
        {count ? 'Answers sent' : 'Questions skipped'}
        <span className={counter}>
          {count} of {answers.length} answered
        </span>
      </h3>
      <dl className="mt-2 divide-y divide-border-default">
        {answers.map(({ question, answer }, i) => (
          <div key={i} className="py-2 last:pb-0">
            <dt className="text-sm text-fg-secondary">{question}</dt>
            <dd className="font-medium whitespace-pre-wrap text-fg">{answer ?? 'Skipped'}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

type Draft = { picked: string[]; custom: string }
const empty: Draft = { picked: [], custom: '' }
// Unsent answers by ask, for a card that unmounts when the user switches threads. Memory only, without secrets.
const unsent = new Map<string, { step: number; drafts: Record<number, Draft> }>()

function values({ picked, custom }: Draft = empty): string[] {
  return custom.trim() ? [...picked, custom.trim()] : picked
}

export function QuestionCard({
  questions,
  onSubmit,
  onSkip,
  draftKey,
  className
}: QuestionCardProps): ReactElement | null {
  const titleId = useId()
  const [saved] = useState(() => (draftKey ? unsent.get(draftKey) : undefined))
  const [step, setStep] = useState(saved?.step ?? 0)
  const [drafts, setDrafts] = useState<Record<number, Draft>>(saved?.drafts ?? {})
  const [preview, setPreview] = useState<string>()
  useEffect(() => {
    if (!draftKey) return
    const open = Object.entries(drafts).filter(([i]) => !questions[Number(i)]?.secret)
    // a dropped secret has to be typed again, so the card reopens there
    const secret = questions.findIndex((q, i) => q.secret && values(drafts[i]).length)
    unsent.set(draftKey, {
      step: secret < 0 ? step : Math.min(step, secret),
      drafts: Object.fromEntries(open)
    })
  }, [draftKey, step, drafts, questions])
  const current = questions[step]
  if (!current) return null
  const { picked, custom } = drafts[step] ?? empty
  const last = step === questions.length - 1
  const earlier = questions.some((_, i) => i < step && values(drafts[i]).length)
  const activePreview =
    preview ?? current.options.find((o) => picked.includes(o.label) && o.preview)?.preview
  const update = (draft: Draft): void => setDrafts({ ...drafts, [step]: draft })
  const go = (i: number): void => {
    setPreview(undefined)
    setStep(i)
  }
  const advance = (skip: boolean): void => {
    if (!last) {
      if (skip) update(empty)
      go(step + 1)
      return
    }
    const answers = new Map<string, string[]>()
    const annotations = new Map<string, { preview: string }>()
    questions.forEach((q, i) => {
      const vals = values(drafts[i])
      if ((skip && i === step) || !vals.length) return
      answers.set(q.id, vals)
      const selectedPreview = q.options.find((o) => vals.includes(o.label) && o.preview)?.preview
      if (selectedPreview) annotations.set(q.id, { preview: selectedPreview })
    })
    if (draftKey) unsent.delete(draftKey)
    if (!answers.size) onSkip()
    else
      onSubmit(
        Object.fromEntries(answers),
        annotations.size ? Object.fromEntries(annotations) : undefined
      )
  }
  const field = {
    value: custom,
    'aria-label': current.options.length ? 'Custom answer' : current.question,
    placeholder: current.options.length ? 'Or type your own answer…' : 'Type your answer…',
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = e.target.value
      update({ picked: current.multiSelect || !value.trim() ? picked : [], custom: value })
    }
  }

  return (
    <section aria-labelledby={titleId} className={cn(card, className)}>
      <div className={heading}>
        <MessageCircleQuestion aria-hidden className="size-4.5" />
        Questions for you
        {questions.length > 1 && (
          <span className={counter}>
            {step + 1} of {questions.length}
          </span>
        )}
      </div>
      {questions.length > 1 && (
        <nav aria-label="Questions" className="flex gap-1">
          {questions.map((q, i) => {
            const answered = values(drafts[i]).length > 0
            return (
              <Tip key={i} label={q.question}>
                <button
                  type="button"
                  aria-current={i === step ? 'step' : undefined}
                  aria-label={`Question ${i + 1}, ${q.header || q.question}, ${answered ? 'answered' : 'unanswered'}`}
                  onClick={() => go(i)}
                  className="focus-ring group flex h-(--density-control-sm) flex-1 cursor-pointer items-center rounded-md"
                >
                  <span
                    className={cn(
                      'h-1 w-full rounded-full group-hover:bg-primary-text',
                      i === step
                        ? 'bg-primary-solid'
                        : answered
                          ? 'bg-primary-subtle-border'
                          : 'bg-surface-active'
                    )}
                  />
                </button>
              </Tip>
            )
          })}
        </nav>
      )}
      <div
        aria-live="polite"
        aria-atomic="true"
        className={questions.length === 1 ? 'mt-3' : undefined}
      >
        <h3 id={titleId} className="text-base leading-snug font-semibold text-fg">
          {current.question}
        </h3>
        {current.context && <p className="mt-1 text-sm text-fg-secondary">{current.context}</p>}
        {current.multiSelect && (
          <p className="mt-1 text-sm text-fg-secondary">Select one or more options.</p>
        )}
      </div>
      <div key={step} role="group" aria-labelledby={titleId} className="mt-3 flex flex-col gap-1.5">
        {current.options.map((opt) => {
          const checked = picked.includes(opt.label)
          return (
            <label
              key={opt.label}
              onMouseEnter={() => setPreview(opt.preview)}
              onMouseLeave={() => setPreview(undefined)}
              onFocus={() => setPreview(opt.preview)}
              onBlur={() => setPreview(undefined)}
              className={cn(
                'flex min-h-(--density-row) cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2 has-focus-visible:outline-2 has-focus-visible:outline-primary-solid',
                checked
                  ? 'border-primary-solid bg-primary-subtle'
                  : 'border-border-default bg-surface-panel can-hover:bg-surface-hover'
              )}
            >
              {current.multiSelect ? (
                <Checkbox
                  className="mt-0.5"
                  checked={checked}
                  onCheckedChange={(value) =>
                    update({
                      picked: value
                        ? [...picked, opt.label]
                        : picked.filter((label) => label !== opt.label),
                      custom
                    })
                  }
                />
              ) : (
                <input
                  type="radio"
                  name={titleId}
                  checked={checked}
                  onChange={() => update({ picked: [opt.label], custom: '' })}
                  className="mt-1 size-4 shrink-0 cursor-pointer appearance-none rounded-full border border-border-strong bg-surface-sunken checked:border-primary-solid checked:bg-primary-solid checked:p-0.75 checked:bg-clip-content"
                />
              )}
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center justify-between gap-x-2 font-medium text-fg">
                  {opt.label}
                  {current.recommended === opt.label && (
                    <span className="text-xs text-primary-text">Recommended</span>
                  )}
                </span>
                {opt.description && (
                  <span className="block text-sm text-fg-secondary">{opt.description}</span>
                )}
              </span>
            </label>
          )
        })}
        {activePreview && (
          <div className="max-h-40 overflow-auto rounded-md border border-border-subtle bg-surface-sunken p-2">
            <Prose variant="chat">{activePreview}</Prose>
          </div>
        )}
        {!current.options.length && !current.secret ? (
          <Textarea {...field} rows={3} />
        ) : (
          (current.allowOther || !current.options.length) && (
            <Input
              {...field}
              type={current.secret ? 'password' : 'text'}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.nativeEvent.isComposing &&
                  values(drafts[step]).length
                ) {
                  e.preventDefault()
                  advance(false)
                }
              }}
            />
          )
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1 border-t border-border-default pt-3">
        <Button size="sm" variant="ghost" className="px-1 text-sm" onClick={() => advance(true)}>
          {last && earlier ? 'Skip & send' : 'Skip question'}
        </Button>
        <div className="ml-auto flex items-center gap-1">
          {step > 0 && (
            <Button size="sm" variant="ghost" className="px-2 text-sm" onClick={() => go(step - 1)}>
              Back
            </Button>
          )}
          <Button
            size="sm"
            className="text-sm"
            disabled={!values(drafts[step]).length}
            onClick={() => advance(false)}
          >
            {last ? (
              <>
                Send answers <Send aria-hidden />
              </>
            ) : (
              <>
                Next <ChevronRight aria-hidden />
              </>
            )}
          </Button>
        </div>
      </div>
    </section>
  )
}
