import { useState, type ReactElement } from 'react'
import {
  CommandPreview,
  PermissionCard,
  PlanCard,
  QuestionCard,
  QuestionSummary,
  type PermitDecision
} from '@/features/agent-chat/ui/Cards'
import {
  ShownRenders,
  StepGroup,
  ThinkingRow,
  ThoughtRow,
  TurnFold,
  WorkingLine
} from '@/features/agent-chat/ui/ActivityRow'
import { AssistantMessage, MessageBubble, SystemNote } from '@/features/agent-chat/ui/Messages'
import type { Step } from '@/features/agent-chat/model/steps'
import { ThreadStarters } from '@/features/agent-chat/ui/ThreadStarters'
import { JobCard, SubagentRow, ToolCallRow, ToolResult } from '@/features/agent-chat/ui/ToolCallRow'
import { Transcript } from '@/features/agent-chat/ui/Transcript'
import { DiffView } from '@/shared/ui/code/DiffView'
import { Button } from '@/shared/ui/primitives/button'
import type { AgentQuestion, PermissionAsk, ToolOutputChunk, ToolOutputRef } from '@shared/api'
import type { Item } from '@/features/agent-chat/model/transcript'
import hero from '../../../../../../.github/assets/hero.png?url'
import { Cell, Grid, Narrow, Sub } from '../composites-demo'

export const meta = { group: 'Agent', title: 'Transcript items' }

const PLAN_V1 = `1. Raise the keep's walls from 18 to 22 blocks and add a cobble wall ring
2. Replace the softwood roof with darkwood and stairs on the eaves
3. Run \`build.py proto\` and send the sheet for review`

const PLAN = `1. Raise the keep's walls from 18 to 24 blocks with basalt quoins
2. Replace the softwood roof with steep darkwood gables and dormers
3. Run \`build.py proto\` and send the sheet for review`

const REPLY_WITH_RENDERS = `Two roofs to choose from:

### A: Gable

![A: Gable, from the southeast](builds/stone_watchtower/out/a_3d/iso_se.png)
![A: Gable, eye level](builds/stone_watchtower/out/a_3d/eye_s.png)
![A: Gable, from above](builds/stone_watchtower/out/a_3d/top.png)

### B: Spire

![B: Spire, from the southeast](builds/stone_watchtower/out/b_3d/iso_se.png)
![B: Spire, eye level (deleted)](builds/stone_watchtower/out/gone_eye_s.png)

| Roof | Height | View |
| --- | --- | --- |
| A | 8 | ![A: Gable, front](builds/stone_watchtower/out/a_3d/elev_s.png) |
| B | 14 | ![B: Spire, front (deleted)](builds/stone_watchtower/out/gone.png) |

Which one should I build?`

const QUIZ: AgentQuestion[] = [
  {
    id: 'palette',
    header: 'Palette',
    question: 'Which stone palette should the watchtower walls use?',
    context: 'Dark walls will make the lanterns stand out from the river.',
    recommended: 'Weathered Basalt',
    multiSelect: false,
    allowOther: true,
    options: [
      {
        label: 'Weathered Basalt',
        description: 'Dark volcanic stone base with cobbled accents and mossy trim',
        preview: '```text\n[Rock_Basalt_Brick] [Rock_Basalt_Cobble] [Rock_Stone_Brick_Mossy]\n```'
      },
      {
        label: 'Classic Stone Brick',
        description: 'Lighter medieval stone with weathered brick variation',
        preview: '```text\n[Rock_Stone_Brick] [Rock_Stone_Cobble] [Rock_Shale]\n```'
      }
    ]
  },
  {
    id: 'details',
    header: 'Details',
    question: 'Which exterior details should be included?',
    multiSelect: true,
    allowOther: true,
    options: [
      { label: 'Machicolations', description: 'Overhanging battlements along the parapet' },
      { label: 'Banner pennants', description: 'Hanging wool flags on the upper windows' },
      { label: 'Torch sconces', description: 'Iron wall brackets with warm lanterns' }
    ]
  },
  {
    id: 'reference',
    header: 'Reference',
    question: 'Do you have a reference for the roof?',
    context: 'Paste a link or describe the silhouette.',
    multiSelect: false,
    allowOther: true,
    options: []
  }
]

const NOW = Date.now()
const LAZY_LOG = Array.from(
  { length: 420 },
  (_, i) =>
    `[${String(i + 1).padStart(4, '0')}] placing layer y=${i % 48} · Rock_Stone_Brick=${180 + (i % 24)} · Wood_Hardwood_Roof=${42 + (i % 8)}`
).join('\n')
const LAZY_REF: ToolOutputRef = {
  id: 'kit-demo-output',
  bytes: LAZY_LOG.length,
  chars: LAZY_LOG.length,
  lines: 420,
  truncated: true
}
const loadKitOutput = async (
  _id: string,
  opts?: { offset?: number; limit?: number }
): Promise<ToolOutputChunk> => {
  const offset = opts?.offset ?? 0
  const limit = opts?.limit ?? 16_384
  const text = LAZY_LOG.slice(offset, offset + limit)
  return {
    text,
    offset,
    totalChars: LAZY_LOG.length,
    totalBytes: LAZY_LOG.length,
    totalLines: 420,
    hasMore: offset + text.length < LAZY_LOG.length
  }
}
const ITEMS: Item[] = [
  {
    kind: 'user',
    id: 'u0',
    text: 'How tall is the keep?',
    timestamp: NOW - 9 * 60_000
  },
  {
    kind: 'text',
    id: 'h0',
    parent: null,
    thought: true,
    text: 'The walls are set in build.py.',
    timestamp: NOW - 9 * 60_000
  },
  {
    kind: 'tool',
    id: 'r0',
    parent: null,
    name: 'Read',
    input: { file_path: 'builds/stone_watchtower/build.py' },
    result: 'c.box((0, 0, 0), (15, 18, 15), b.Rock_Stone_Brick)',
    timestamp: NOW - 9 * 60_000
  },
  {
    kind: 'text',
    id: 't0',
    parent: null,
    text: 'The keep is 18 blocks tall, and its roof adds 6.',
    timestamp: NOW - 8 * 60_000
  },
  { kind: 'note', id: 'n0', text: 'done in 12.4 s · 2 turns' },
  {
    kind: 'user',
    id: 'u',
    text: 'Make the keep taller and give it a darker roof.',
    timestamp: NOW - 5 * 60_000
  },
  {
    kind: 'text',
    id: 't',
    parent: null,
    text: 'I will raise the keep and swap the roof.',
    timestamp: NOW - 4 * 60_000
  },
  {
    kind: 'tool',
    id: 'e',
    parent: null,
    name: 'Edit',
    input: {
      file_path: 'builds/stone_watchtower/build.py',
      old_string: 'c.cone((7, 19, 7), radius=9, height=6, block=b.Wood_Softwood_Planks)',
      new_string: 'c.cone((7, 23, 7), radius=9, height=8, block=b.Wood_Darkwood_Planks)'
    },
    result: 'The file was updated.'
  }
]
const step = (id: string, name: string, input: Record<string, unknown>, more = {}): Step => ({
  kind: 'tool',
  id,
  name,
  input,
  parent: null,
  result: '',
  timestamp: NOW - 3 * 60_000,
  ...more
})
const DONE_STEPS: Step[] = [
  step('s1', 'Bash', {
    command: '"$HYB_PYTHON" builds/stone_watchtower/measure.py keep',
    description: 'Measure the keep walls'
  }),
  step('s2', 'Bash', { command: 'git diff --stat' }),
  {
    kind: 'text',
    id: 's3',
    parent: null,
    thought: true,
    timestamp: NOW - 2 * 60_000,
    text: 'The roof already ends at y=23, so raising the walls by four blocks moves the eaves as well.'
  },
  step('s4', 'mcp__studio__show_in_viewer', { path: 'builds/stone_watchtower/out/v4.prefab.json' })
]
const LIVE_STEPS: Step[] = [
  ...DONE_STEPS.slice(0, 3),
  step('s5', 'Bash', { command: '"$HYB_PYTHON" -m tools.catalog --doc' }, { result: undefined })
]
const FAILED_STEPS: Step[] = [
  step('s6', 'Read', { file_path: 'builds/stone_watchtower/DESIGN.md' }),
  step('s7', 'Bash', { command: 'python roof.py' }, { error: true })
]
const kitStep = (s: Step): ReactElement =>
  s.kind === 'text' ? (
    <ThoughtRow key={s.id} text={s.text} timestamp={s.timestamp}>
      {s.text}
    </ThoughtRow>
  ) : (
    <ToolCallRow
      key={s.id}
      name={s.name}
      input={s.input}
      status={s.result === undefined ? 'running' : 'done'}
      timestamp={s.timestamp}
    >
      <ToolResult text={s.result ?? ''} />
    </ToolCallRow>
  )
const ASKS: PermissionAsk[] = [
  {
    id: 'a',
    build: 'stone_watchtower',
    tool: 'Bash',
    input: { command: 'python builds/stone_watchtower/build.py check' },
    title: 'Run the build check',
    reason: null,
    guard: null,
    rule: 'Bash(python builds/stone_watchtower/build.py check)',
    agent: null
  }
]

export default function AgentTranscript(): ReactElement {
  const [openSteps, setOpenSteps] = useState({ live: false, done: true, fold: true })
  const [decided, setDecided] = useState<PermitDecision | null>(null)
  const [plan, setPlan] = useState<string>('open')
  const [quizResult, setQuizResult] = useState<Record<string, string[]> | null>(null)
  const [msgText, setMsgText] = useState(
    'Make the keep taller and give it a darker roof. The gatehouse stays as it is.'
  )
  const [msgEditing, setMsgEditing] = useState(false)
  const [msgAction, setMsgAction] = useState<string | null>(null)
  const [started] = useState(() => Date.now() - 47_000)
  const [kitDiffComputed, setKitDiffComputed] = useState(false)
  const [pagedStart, setPagedStart] = useState(20)
  const longItems: Item[] = []
  for (let i = pagedStart; i < 60; i++) {
    longItems.push({ kind: 'user', id: `demo-u-${i}`, text: `Turn ${i + 1}: refine wall trim.` })
    if (i % 4 === 0) {
      longItems.push({
        kind: 'tool',
        id: `demo-e-${i}`,
        name: 'Edit',
        input: {
          file_path: 'builds/stone_watchtower/build.py',
          old_string: `height = ${16 + i}\n`,
          new_string: `height = ${18 + i}\n`
        },
        parent: null,
        result: 'ok'
      })
    }
    longItems.push({
      kind: 'text',
      id: `demo-a-${i}`,
      parent: null,
      text: `Updated watchtower section ${i + 1} with darker eaves and stone quoins.`
    })
  }
  return (
    <div>
      <Sub
        title="Messages"
        note="The user's message (with hover/focus Copy, Edit, Fork and Rewind actions and inline editing), the assistant's reply in chat prose, and system notes from the app."
      >
        <Grid min="22rem">
          <Cell
            label={
              msgAction
                ? `A short exchange · ${msgAction} (demo)`
                : 'A short exchange (hover or focus the bubble for actions)'
            }
            className="flex flex-col gap-3"
          >
            <SystemNote>New session · stone_watchtower</SystemNote>
            <MessageBubble
              timestamp={NOW - 5 * 60_000}
              attachments={[
                { path: 'builds/stone_watchtower/attachments/pasted-1730662800.png', url: hero },
                { path: 'builds/stone_watchtower/refs/gatehouse_notes.md' }
              ]}
              onEdit={() => setMsgEditing(true)}
              onFork={() => setMsgAction('forked after this turn')}
              onRewind={() => setMsgAction('opened Rewind dialog for this turn')}
              editing={
                msgEditing
                  ? {
                      preview: {
                        files: [
                          'builds/stone_watchtower/build.py',
                          'builds/stone_watchtower/DESIGN.md'
                        ],
                        unavailable: null
                      },
                      onSubmit: (next, undoFiles) => {
                        setMsgText(next)
                        setMsgEditing(false)
                        setMsgAction(
                          undoFiles ? 'edited and undid 2 build files' : 'edited conversation only'
                        )
                      },
                      onCancel: () => setMsgEditing(false)
                    }
                  : undefined
              }
            >
              {msgText}
            </MessageBubble>
            <AssistantMessage timestamp={NOW - 4 * 60_000}>
              {
                'I raised the keep to **22 blocks** and swapped the roof to `Wood_Darkwood_Planks` with stairs on the eaves. Lint reports 2 blocks without support; want me to fix those next?'
              }
            </AssistantMessage>
            <AssistantMessage
              timestamp={NOW - 3 * 60_000}
              fileUrl={(path) => (path.includes('gone') ? 'data:image/png,' : `${hero}#${path}`)}
            >
              {REPLY_WITH_RENDERS}
            </AssistantMessage>
            <AssistantMessage footer={false}>
              A reply between tool calls has no footer; hover it for Copy.
            </AssistantMessage>
            <SystemNote kind="compacted">Context compacted</SystemNote>
            <SystemNote kind="stopped">You stopped this response</SystemNote>
            <SystemNote kind="error">The session ended: claude exited with code 1</SystemNote>
          </Cell>
          <Cell label="Inline edit with build-file undo preview" className="flex flex-col gap-3">
            <MessageBubble
              editing={{
                autoFocus: false,
                preview: {
                  files: ['builds/stone_watchtower/build.py', 'builds/stone_watchtower/roof.py'],
                  unavailable: null
                },
                onSubmit: () => undefined,
                onCancel: () => undefined
              }}
            >
              Swap the roof from softwood to darkwood and raise the keep by 4 blocks.
            </MessageBubble>
            <MessageBubble
              actionsDisabled
              onEdit={() => undefined}
              onFork={() => undefined}
              onRewind={() => undefined}
            >
              Turn running — Copy stays active while Edit, Fork and Rewind disable.
            </MessageBubble>
          </Cell>
          <Cell label="Steer: waiting, read, not read" className="flex flex-col gap-3">
            <MessageBubble steer="waiting">Use basalt for the stairs instead.</MessageBubble>
            <MessageBubble steer="read">Keep the north wall as it is.</MessageBubble>
            <MessageBubble steer="dropped">Add a second window.</MessageBubble>
          </Cell>
          <Cell label="Narrow, long words" className="flex flex-col gap-3">
            <Narrow width={18.75}>
              <div className="flex flex-col gap-3">
                <MessageBubble>
                  Check
                  builds/stone_watchtower_with_north_gatehouse_and_river_bridge/out/v12.prefab.json
                </MessageBubble>
                <AssistantMessage streaming>
                  {
                    'Reading `builds/stone_watchtower_with_north_gatehouse_and_river_bridge/build.py`…'
                  }
                </AssistantMessage>
              </div>
            </Narrow>
          </Cell>
        </Grid>
      </Sub>
      <Sub
        title="ThreadStarters"
        note="An empty thread: the brief first, then prompts that fill the composer."
      >
        <Grid min="22rem">
          <Cell label="Empty thread">
            <ThreadStarters
              name="Stone Watchtower"
              onBrief={() => undefined}
              onStarter={() => undefined}
            />
          </Cell>
          <Cell label="Disabled while a turn runs">
            <ThreadStarters
              name="Stone Watchtower"
              disabled
              onBrief={() => undefined}
              onStarter={() => undefined}
            />
          </Cell>
        </Grid>
      </Sub>
      <Sub
        title="ToolCallRow"
        note="One quiet row per call: icon, label, +/− lines, and the time on hover. A running call shimmers, a failed one says so. Click opens what it was given and what came back."
      >
        <Cell label="A turn's tool calls">
          <div className="flex flex-col">
            <ToolCallRow
              name="Read"
              input={{ file_path: 'builds/stone_watchtower/DESIGN.md' }}
              status="done"
            >
              <ToolResult text={'# Stone watchtower\n\n## Status\n- Round: 3, picked v3'} />
            </ToolCallRow>
            <ToolCallRow name="Grep" input={{ pattern: 'c.op\\("keep' }} status="done" />
            <ToolCallRow
              name="Edit"
              input={{
                file_path: 'builds/stone_watchtower/build.py',
                old_string: 'c.box((0, 0, 0), (15, 18, 15), b.Rock_Stone_Brick, hollow=True)',
                new_string:
                  'c.box((0, 0, 0), (15, 22, 15), b.Rock_Stone_Brick, hollow=True)\nc.ring(y=22, radius=8, block=b.Rock_Stone_Cobble_Wall)'
              }}
              status="done"
              defaultOpen
            >
              <DiffView
                label="build.py"
                before={'c.box((0, 0, 0), (15, 18, 15), b.Rock_Stone_Brick, hollow=True)\n'}
                after={
                  'c.box((0, 0, 0), (15, 22, 15), b.Rock_Stone_Brick, hollow=True)\nc.ring(y=22, radius=8, block=b.Rock_Stone_Cobble_Wall)\n'
                }
                collapse={false}
              />
            </ToolCallRow>
            <ToolCallRow
              name="mcp__studio__show_in_viewer"
              input={{ path: 'builds/stone_watchtower/out/stone_watchtower_v4.prefab.json' }}
              status="running"
            />
            <ToolCallRow
              name="WebFetch"
              input={{ url: 'https://hytale.fandom.com/wiki/Lantern' }}
              status="error"
            >
              <ToolResult
                error
                text="Web access is off for this provider (sandbox: network disabled)."
              />
            </ToolCallRow>
            <ToolCallRow
              name="Bash"
              input={{ command: 'python builds/stone_watchtower/build.py full --verbose' }}
              status="done"
            >
              <ToolResult
                text=""
                output={LAZY_REF}
                exportName="build-py.log"
                onLoadOutput={loadKitOutput}
                onCopyOutput={() => navigator.clipboard.writeText(LAZY_LOG)}
                onExportOutput={async () => 'build-py.log'}
              />
            </ToolCallRow>
          </div>
        </Cell>
      </Sub>
      <Sub
        title="JobCard and SubagentRow"
        note="A build.py run as one card: version links, time, lint and block diff on the first line, 3D / Compare / Review / Sheet below, the command and its output behind the chevron; a subagent is one row that opens to its own steps."
      >
        <Grid min="22rem">
          <Cell label="Finished draft with visual diff and actions">
            <JobCard
              command="python builds/stone_watchtower/build.py proto --name v4"
              status="done"
              seconds={14}
              lintProblems={3}
              artifact={{
                beforeName: 'stone_watchtower_v3',
                beforeStatus: 'current',
                afterName: 'stone_watchtower_v4',
                afterStatus: 'current',
                onOpenBefore: () => undefined,
                onOpenAfter: () => undefined
              }}
              diff={{ status: 'ready', added: 142, removed: 38, changed: 24 }}
              onShow={() => undefined}
              onCompare={() => undefined}
              onReview={() => undefined}
              onSheet={() => undefined}
              onRewind={() => undefined}
            >
              <ToolResult text={'@hyb stage generate\n@hyb stage lint\n@hyb done 14.2 s'} />
            </JobCard>
          </Cell>
          <Cell label="On-demand diff (large prefab), overwritten, and missing">
            <div className="flex flex-col gap-2">
              <JobCard
                command="python builds/stone_watchtower/build.py full --name final_v2"
                status="done"
                seconds={28}
                lintProblems={0}
                artifact={{
                  beforeName: 'final_v1',
                  beforeStatus: 'current',
                  afterName: 'final_v2',
                  afterStatus: 'current',
                  onOpenBefore: () => undefined,
                  onOpenAfter: () => undefined
                }}
                diff={
                  kitDiffComputed
                    ? { status: 'ready', added: 812, removed: 120, changed: 94 }
                    : { status: 'idle', onCompute: () => setKitDiffComputed(true) }
                }
                onShow={() => undefined}
                onCompare={() => undefined}
                onReview={() => undefined}
              />
              <JobCard
                command="python builds/stone_watchtower/build.py proto"
                status="done"
                seconds={9}
                lintProblems={0}
                artifact={{
                  afterName: 'proto',
                  afterStatus: 'overwritten',
                  onOpenAfter: () => undefined
                }}
                diff={{ status: 'unavailable', reason: 'Replaced by a newer run' }}
                onShow={() => undefined}
                onRewind={() => undefined}
              />
              <JobCard
                command="python builds/stone_watchtower/build.py proto --name v1"
                status="done"
                seconds={11}
                artifact={{
                  afterName: 'stone_watchtower_v1',
                  afterStatus: 'missing'
                }}
                diff={{ status: 'unavailable', reason: 'File removed from out/' }}
                onRewind={() => undefined}
              />
            </div>
          </Cell>
          <Cell label="Running, and stopped without output">
            <div className="flex flex-col gap-2">
              <JobCard command="python builds/stone_watchtower/build.py check" status="running" />
              <JobCard
                command="python builds/stone_watchtower/build.py proto"
                status="error"
                stoppedAt="Checking blocks"
                lintProblems={0}
                onRewind={() => undefined}
              />
            </div>
          </Cell>
          <Cell label="Subagent with nested steps">
            <SubagentRow
              timestamp={started}
              type="render-critic"
              description="Judge v4 against the brief"
              status="running"
            >
              <ToolCallRow
                name="Read"
                input={{
                  file_path: 'builds/stone_watchtower/out/stone_watchtower_v4_3d/sheet.png'
                }}
                status="done"
              />
              <ToolCallRow
                name="Grep"
                input={{ pattern: 'roof', path: 'builds/stone_watchtower/build.py' }}
                status="running"
              />
            </SubagentRow>
          </Cell>
        </Grid>
      </Sub>
      <Sub
        title="ShownRenders"
        note="The renders the assistant shows, each named by its view. A click opens them full size in the Lightbox; nothing opens by itself."
      >
        <Grid min="24rem">
          {[1, 2, 3].map((n) => (
            <Cell key={n} label={n === 1 ? 'One render' : `${n} renders`}>
              <ShownRenders
                images={['iso_se', 'eye_s', 'roof_detail'].slice(0, n).map((view) => ({
                  path: `builds/stone_watchtower/out/v4_3d/${view}.png`,
                  url: `${hero}#${view}`
                }))}
                onOpen={() => undefined}
              />
            </Cell>
          ))}
          <Cell label="Files deleted">
            <ShownRenders
              images={[{ path: 'builds/stone_watchtower/out/gone.png', url: 'data:image/png,' }]}
              onOpen={() => undefined}
            />
          </Cell>
        </Grid>
      </Sub>
      <Sub
        title="PlanCard, QuestionCard and PermissionCard"
        note="What the assistant asks the builder to decide: plans (with revisions, selection comments and inline edits), structured question quizzes, and tool permissions."
      >
        <Grid min="24rem">
          <Cell
            label={
              plan === 'open'
                ? 'Plan Rev 2 (select text to comment, toggle Diff or Edit)'
                : `Plan: ${plan} (demo)`
            }
          >
            <PlanCard
              plan={PLAN}
              revision={2}
              previousPlan={PLAN_V1}
              renderDiff={(before, after) => (
                <DiffView label="Plan changes" before={before} after={after} collapse={false} />
              )}
              onApprove={(edited) => setPlan(edited ? 'approved edited plan' : 'approved')}
              onRevise={(feedback) => setPlan(`revision sent (${feedback.slice(0, 48)})`)}
              onKeepPlanning={() => setPlan('keep planning')}
            />
          </Cell>
          <Cell label="Codex plan (active) and superseded read-only plan">
            <div className="flex flex-col gap-3">
              <PlanCard
                plan={PLAN}
                approveLabel="Implement plan"
                onApprove={() => undefined}
                onRevise={() => undefined}
              />
              <PlanCard plan={PLAN_V1} revision={1} />
            </div>
          </Cell>
          <Cell label="QuestionCard with choices, previews and free text">
            <Narrow width={23.25}>
              {quizResult ? (
                <div className="flex flex-col gap-2">
                  <QuestionSummary
                    answers={QUIZ.map((q) => ({
                      question: q.question,
                      answer: quizResult[q.id]?.join(', ') ?? null
                    }))}
                  />
                  <Button size="sm" variant="ghost" onClick={() => setQuizResult(null)}>
                    Replay quiz
                  </Button>
                </div>
              ) : (
                <QuestionCard
                  questions={QUIZ}
                  onSubmit={setQuizResult}
                  onSkip={() => setQuizResult({})}
                />
              )}
            </Narrow>
          </Cell>
          <Cell label={decided ? `Bash ask: ${decided} (demo)` : 'Bash, with an Always rule'}>
            <PermissionCard
              tool="Bash"
              title="Run the build check"
              rule="Bash(python builds/stone_watchtower/build.py check)"
              canSwitchToAuto
              onDecide={setDecided}
            >
              <CommandPreview>python builds/stone_watchtower/build.py check</CommandPreview>
            </PermissionCard>
          </Cell>
          <Cell label="Edit from a subagent, with a diff">
            <PermissionCard tool="Edit" subagent onDecide={() => undefined}>
              <DiffView
                label="build.py"
                before={'c.cone((7, 19, 7), radius=9, height=6, block=b.Wood_Softwood_Planks)\n'}
                after={'c.cone((7, 23, 7), radius=9, height=8, block=b.Wood_Darkwood_Planks)\n'}
              />
            </PermissionCard>
          </Cell>
          <Cell label="Guarded: never Always">
            <PermissionCard
              tool="Bash"
              guard="git push always asks"
              rule="Bash(git push)"
              onDecide={() => undefined}
            >
              <CommandPreview>git push origin main</CommandPreview>
            </PermissionCard>
          </Cell>
          <Cell label="Guarded: a web image, with its full address">
            <PermissionCard
              tool="studio · add_ref"
              guard="it downloads https://images.example.com/watchtowers/2026/north-gate-at-dusk-full-resolution.png?width=2048"
              onDecide={() => undefined}
            >
              <CommandPreview>
                {JSON.stringify(
                  {
                    build: 'stone_watchtower',
                    image:
                      'https://images.example.com/watchtowers/2026/north-gate-at-dusk-full-resolution.png?width=2048'
                  },
                  null,
                  2
                )}
              </CommandPreview>
            </PermissionCard>
          </Cell>
        </Grid>
      </Sub>
      <Sub
        title="Activity rows"
        note="What the assistant does between two replies takes one row: the current step while it runs, a summary after. A finished turn folds its work under how long it took. Under reduced motion the shimmer holds still and the words carry it."
      >
        <Grid min="22rem">
          <Cell label="A running turn" className="flex flex-col gap-3">
            <WorkingLine since={started} />
            <StepGroup
              steps={LIVE_STEPS}
              live
              open={openSteps.live}
              onToggle={() => setOpenSteps((o) => ({ ...o, live: !o.live }))}
            >
              {LIVE_STEPS.map(kitStep)}
            </StepGroup>
            <ThinkingRow />
            <WorkingLine since={started} compacting />
          </Cell>
          <Cell label="A finished turn" className="flex flex-col gap-3">
            <TurnFold
              label="Worked for 1m 12s"
              open={openSteps.fold}
              onToggle={() => setOpenSteps((o) => ({ ...o, fold: !o.fold }))}
            />
            <StepGroup
              steps={DONE_STEPS}
              open={openSteps.done}
              onToggle={() => setOpenSteps((o) => ({ ...o, done: !o.done }))}
            >
              {DONE_STEPS.map(kitStep)}
            </StepGroup>
            <StepGroup steps={FAILED_STEPS} open={false} onToggle={() => undefined}>
              {null}
            </StepGroup>
          </Cell>
        </Grid>
      </Sub>
      <Sub
        title="Transcript"
        note="The items composed: notes, messages, tool rows, then the open ask right above the composer. Sticks to the bottom; long conversations virtualize top-level rows, anchor on diff expansion or prepended history, and remember reading position per thread."
      >
        <Grid min="22rem">
          <Cell label="Awaiting approval, 372px dock">
            <Narrow width={23.25}>
              <Transcript
                items={ITEMS}
                asks={ASKS}
                working
                onPermit={() => undefined}
                onSwitchToAuto={() => undefined}
                className="h-[30rem]"
              />
            </Narrow>
          </Cell>
          <Cell label={`Virtualized & paged (${longItems.length} rows, ${pagedStart} older turns)`}>
            <Narrow width={23.25}>
              <Transcript
                scrollKey="kit-virtual-demo"
                items={longItems}
                asks={[]}
                hasOlderHistory={pagedStart > 0}
                onLoadOlderHistory={() => setPagedStart((n) => Math.max(0, n - 10))}
                onPermit={() => undefined}
                className="h-[30rem]"
              />
            </Narrow>
          </Cell>
        </Grid>
      </Sub>
    </div>
  )
}
