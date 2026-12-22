// Built-in sanitized, synthetic replay fixtures for Hytale Builder Studio.
// Covers streamed builds, long histories, approvals, plan revision, Python failures,
// concurrent variants, and mid-stream disconnects — with zero live accounts.
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join, resolve } from 'path'
import type { AgentCommand, AgentModel, AgentMsg, McpStatus } from '@shared/api'
import {
  BUILTIN_REPLAY_SCENARIOS,
  ReplayFixtureSchema,
  sanitizeReplayFixture,
  type BuiltinReplayScenario,
  type ReplayFixture,
  type ReplaySeedSession,
  type ReplayTurnScript
} from './replay-schema'

export const LONG_HISTORY_SESSION_ID = '10000000-0000-4000-8000-000000000100'

export const DEFAULT_REPLAY_MODELS: AgentModel[] = [
  {
    value: 'sonnet',
    name: 'Replay Sonnet (dev)',
    isDefault: true,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium'
  },
  {
    value: 'opus',
    name: 'Replay Opus (dev)',
    efforts: ['low', 'medium', 'high', 'max'],
    defaultEffort: 'high'
  }
]

export const DEFAULT_REPLAY_COMMANDS: AgentCommand[] = [
  { name: 'hy-build', description: 'Run the Hytale build checklist (replay fixture)', hint: '' },
  {
    name: 'compact',
    description: 'Compact conversation context',
    hint: '[instructions]',
    skill: false
  }
]

export const DEFAULT_REPLAY_MCP: McpStatus[] = [
  { name: 'studio', status: 'connected', scope: 'session', error: null }
]

function hybLine(payload: Record<string, unknown>): string {
  return `@hyb ${JSON.stringify({ v: 1, ...payload })}`
}

function buildSuccessOutput(
  build: string,
  name: string,
  blocks: number,
  shape: [number, number, number] = [14, 18, 14]
): string {
  const path = `builds/${build}/out/${name}.prefab.json`
  return [
    hybLine({ event: 'stage', name: 'generating' }),
    `Generating ${build} (${name})...`,
    hybLine({ event: 'stage', name: 'linting' }),
    hybLine({ event: 'lint', counts: { invalid: 0, filler_broken: 0, dark: 0 } }),
    hybLine({ event: 'blocks', total: blocks, hidden_removed: 48 }),
    hybLine({ event: 'stage', name: 'writing' }),
    hybLine({ event: 'wrote', path, shape, paste: [0, 0, 0] }),
    hybLine({
      event: 'bill',
      total: blocks,
      top: [
        ['Rock_Stone_Brick', Math.round(blocks * 0.55)],
        ['Wood_Oak_Planks', Math.round(blocks * 0.3)],
        ['Wood_Softwood_Stairs', Math.round(blocks * 0.15)]
      ]
    }),
    hybLine({ event: 'done', seconds: 0.42 }),
    `Wrote ${path} (${blocks} blocks).`
  ].join('\n')
}

function buildFailureOutput(build: string, name: string): string {
  return [
    hybLine({ event: 'stage', name: 'generating' }),
    `Generating ${build} (${name})...`,
    'Traceback (most recent call last):',
    `  File "builds/${build}/build.py", line 42, in build_roof`,
    '    canvas.set(x, y, z, "Rock_Stone_Brick_Slabs")',
    '  File "hyb/canvas.py", line 188, in set',
    '    raise ValueError(f"Unknown Hytale block id: {block}")',
    'ValueError: Unknown Hytale block id: Rock_Stone_Brick_Slabs (did you mean Rock_Stone_Brick_Half?)',
    'Command exited with code 1'
  ].join('\n')
}

/** Generates a deterministic multi-turn history session with large tool outputs and nested subagent calls. */
export function buildLongHistorySeed(
  turnCount = 60,
  build = '*',
  startMs = Date.UTC(2026, 0, 1, 10, 0, 0)
): ReplaySeedSession {
  const messages: AgentMsg[] = []
  let ts = startMs
  for (let i = 1; i <= turnCount; i++) {
    const pad = String(i).padStart(3, '0')
    const userId = `hist-u-${pad}`
    messages.push({
      type: 'user',
      id: `${userId}:0`,
      point: userId,
      text: `Round ${i}: refine masonry trim and cornice pass ${i}`,
      timestamp: ts
    })
    ts += 1_000
    const toolId = `hist-tool-${pad}`
    const isBuildTurn = i % 5 === 0
    const isLargeOutput = i % 10 === 0
    if (isBuildTurn) {
      messages.push({
        type: 'tool',
        id: toolId,
        name: 'Bash',
        input: { command: `python builds/{{build}}/build.py --name draft_r${pad}` },
        parent: null
      })
      const baseLog = buildSuccessOutput('{{build}}', `draft_r${pad}`, 640 + i * 12)
      const largeTail = isLargeOutput
        ? '\n' +
          Array.from(
            { length: 420 },
            (_, row) => `[trace r${pad}] evaluated prefab layer y=${row % 24} pass=${row} ok=true`
          ).join('\n')
        : ''
      messages.push({
        type: 'tool-result',
        id: toolId,
        text: baseLog + largeTail,
        error: false
      })
    } else {
      messages.push({
        type: 'tool',
        id: toolId,
        name: 'Read',
        input: { file_path: `builds/{{build}}/build.py` },
        parent: null
      })
      messages.push({
        type: 'tool-result',
        id: toolId,
        text: `# build.py pass ${i}\nCORNICE_HEIGHT = ${4 + (i % 3)}\n`,
        error: false
      })
    }
    if (i % 15 === 0) {
      const agentId = `hist-sub-${pad}`
      messages.push({
        type: 'tool',
        id: agentId,
        name: 'Agent',
        input: { subagent_type: 'render-critic', description: `Critique pass ${i}` },
        parent: null
      })
      messages.push({
        type: 'text',
        id: `hist-sub-txt-${pad}`,
        parent: agentId,
        text: `verdict: ready to show (pass ${i} proportions balanced)`,
        timestamp: ts + 300
      })
      messages.push({
        type: 'tool-result',
        id: agentId,
        text: `verdict: ready to show (pass ${i})`,
        error: false
      })
    }
    messages.push({
      type: 'text',
      id: `hist-a-${pad}`,
      parent: null,
      text: `Completed masonry pass ${i} with updated cornice height ${4 + (i % 3)}.`,
      timestamp: ts + 600
    })
    messages.push({
      type: 'turn-end',
      id: `hist-end-${pad}`,
      text: `done in 0.${(i % 8) + 1} s · 1 turns`,
      error: false
    })
    ts += 3_000
  }
  return {
    id: LONG_HISTORY_SESSION_ID,
    build,
    title: `Long masonry history (${turnCount} turns)`,
    modified: ts,
    messages
  }
}

function streamedBuildTurns(): ReplayTurnScript[] {
  return [
    {
      id: 'streamed-build-v2',
      match: { turnIndex: 1 },
      steps: [
        { kind: 'text-delta', text: 'Updating the parapet ', delayMs: 8 },
        { kind: 'text-delta', text: 'and running draft_v2.', delayMs: 8 },
        {
          kind: 'text',
          text: 'Updating the parapet and running draft_v2.',
          replaceLive: true,
          delayMs: 4
        },
        {
          kind: 'write-file',
          path: 'builds/{{build}}/build.py',
          content: '# Synthetic replay build script (v2)\nVERSION = "draft_v2"\nPARAPET = True\n'
        },
        {
          kind: 'tool',
          id: 'edit-v2-{{turn}}',
          name: 'Edit',
          input: {
            file_path: 'builds/{{build}}/build.py',
            old_string: 'VERSION = "draft_v1"',
            new_string: 'VERSION = "draft_v2"\nPARAPET = True'
          },
          delayMs: 10
        },
        {
          kind: 'tool-result',
          id: 'edit-v2-{{turn}}',
          text: 'Updated builds/{{build}}/build.py',
          delayMs: 8
        },
        {
          kind: 'tool',
          id: 'bash-v2-{{turn}}',
          name: 'Bash',
          input: { command: 'python builds/{{build}}/build.py --name draft_v2' },
          delayMs: 12
        },
        {
          kind: 'write-artifact',
          path: 'builds/{{build}}/out/draft_v2.prefab.json',
          variant: 'v2'
        },
        {
          kind: 'tool-result',
          id: 'bash-v2-{{turn}}',
          text: buildSuccessOutput('{{build}}', 'draft_v2', 1120, [16, 20, 16]),
          delayMs: 16
        },
        {
          kind: 'text',
          text: 'Built `draft_v2.prefab.json` with crenellated parapet trim.',
          delayMs: 8
        },
        {
          kind: 'usage',
          inputTokens: 4800,
          outputTokens: 640,
          contextWindow: 200_000,
          costUsd: 0.024
        },
        { kind: 'suggestion', text: 'Compare draft_v1 and draft_v2 side by side' },
        { kind: 'turn-end', text: 'done in 0.5 s · 2 turns' }
      ]
    },
    {
      id: 'streamed-build-v1',
      steps: [
        { kind: 'text-delta', text: 'Inspecting ', delayMs: 8 },
        { kind: 'text-delta', text: '{{build}} and generating ', delayMs: 8 },
        { kind: 'text-delta', text: 'draft_v1.', delayMs: 8 },
        {
          kind: 'text',
          text: 'Inspecting {{build}} and generating draft_v1.',
          replaceLive: true,
          delayMs: 4
        },
        {
          kind: 'write-file',
          path: 'builds/{{build}}/build.py',
          content: '# Synthetic replay build script (v1)\nVERSION = "draft_v1"\n'
        },
        {
          kind: 'tool',
          id: 'write-v1-{{turn}}',
          name: 'Write',
          input: {
            file_path: 'builds/{{build}}/build.py',
            content: '# Synthetic replay build script (v1)\nVERSION = "draft_v1"\n'
          },
          delayMs: 10
        },
        {
          kind: 'tool-result',
          id: 'write-v1-{{turn}}',
          text: 'Wrote builds/{{build}}/build.py',
          delayMs: 8
        },
        {
          kind: 'tool',
          id: 'bash-v1-{{turn}}',
          name: 'Bash',
          input: { command: 'python builds/{{build}}/build.py --name draft_v1' },
          delayMs: 12
        },
        {
          kind: 'write-artifact',
          path: 'builds/{{build}}/out/draft_v1.prefab.json',
          variant: 'v1'
        },
        {
          kind: 'tool-result',
          id: 'bash-v1-{{turn}}',
          text: buildSuccessOutput('{{build}}', 'draft_v1', 960, [14, 18, 14]),
          delayMs: 16
        },
        {
          kind: 'text',
          text: 'Built `draft_v1.prefab.json` (960 blocks, 0 lint issues).',
          delayMs: 8
        },
        {
          kind: 'usage',
          inputTokens: 3200,
          outputTokens: 520,
          contextWindow: 200_000,
          costUsd: 0.018
        },
        { kind: 'suggestion', text: 'Add a crenellated parapet for draft_v2' },
        { kind: 'turn-end', text: 'done in 0.4 s · 1 turns' }
      ]
    }
  ]
}

function approvalsTurns(): ReplayTurnScript[] {
  return [
    {
      id: 'approvals-flow',
      steps: [
        {
          kind: 'text-delta',
          text: 'Preparing prefab execution and repository check.',
          delayMs: 8
        },
        {
          kind: 'text',
          text: 'Preparing prefab execution and repository check.',
          replaceLive: true,
          delayMs: 4
        },
        {
          kind: 'ask',
          id: 'ask-bash-{{turn}}',
          tool: 'Bash',
          askKind: 'permission',
          input: { command: 'python builds/{{build}}/build.py --name approved_v1' },
          title: 'Run Python build script',
          reason: 'Execute prefab generator for {{build}}',
          onAllow: [
            {
              kind: 'tool',
              id: 'ask-bash-{{turn}}',
              name: 'Bash',
              input: { command: 'python builds/{{build}}/build.py --name approved_v1' }
            },
            {
              kind: 'write-artifact',
              path: 'builds/{{build}}/out/approved_v1.prefab.json',
              variant: 'v1'
            },
            {
              kind: 'tool-result',
              id: 'ask-bash-{{turn}}',
              text: buildSuccessOutput('{{build}}', 'approved_v1', 840)
            }
          ],
          onDeny: [
            {
              kind: 'tool',
              id: 'ask-bash-{{turn}}',
              name: 'Bash',
              input: { command: 'python builds/{{build}}/build.py --name approved_v1' }
            },
            {
              kind: 'tool-result',
              id: 'ask-bash-{{turn}}',
              text: 'The user denied this in Builder Studio.',
              error: true
            }
          ]
        },
        {
          kind: 'ask',
          id: 'ask-guard-{{turn}}',
          tool: 'Bash',
          askKind: 'permission',
          input: { command: 'git push origin development' },
          title: 'Push commits to remote',
          reason: 'Guarded action requires explicit confirmation every time',
          onAllow: [
            {
              kind: 'tool',
              id: 'ask-guard-{{turn}}',
              name: 'Bash',
              input: { command: 'git push origin development' }
            },
            {
              kind: 'tool-result',
              id: 'ask-guard-{{turn}}',
              text: 'Simulated push accepted (no network call performed).'
            }
          ],
          onDeny: [
            {
              kind: 'tool',
              id: 'ask-guard-{{turn}}',
              name: 'Bash',
              input: { command: 'git push origin development' }
            },
            {
              kind: 'tool-result',
              id: 'ask-guard-{{turn}}',
              text: 'The user denied this in Builder Studio.',
              error: true
            }
          ]
        },
        {
          kind: 'ask',
          id: 'ask-question-{{turn}}',
          tool: 'AskUserQuestion',
          askKind: 'question',
          input: {
            questions: [
              {
                header: 'Roof style',
                question: 'Which roof profile should we use?',
                options: [
                  { label: 'Steep gable', description: 'Softwood stairs with dormer windows' },
                  { label: 'Flat battlement', description: 'Stone brick merlons and walkway' }
                ],
                multiSelect: false
              }
            ]
          },
          questions: [
            {
              id: 'Which roof profile should we use?',
              header: 'Roof style',
              question: 'Which roof profile should we use?',
              options: [
                { label: 'Steep gable', description: 'Softwood stairs with dormer windows' },
                { label: 'Flat battlement', description: 'Stone brick merlons and walkway' }
              ],
              multiSelect: false,
              allowOther: true
            }
          ],
          onAllow: [
            {
              kind: 'text',
              text: 'Applying the selected roof preference from your answer.'
            }
          ],
          onDeny: [
            {
              kind: 'text',
              text: 'Proceeding with the default roof profile after skipped question.'
            }
          ]
        },
        { kind: 'turn-end', text: 'done in 0.3 s · 1 turns' }
      ]
    }
  ]
}

function planRevisionTurns(): ReplayTurnScript[] {
  return [
    {
      id: 'plan-revision-flow',
      steps: [
        { kind: 'mode', mode: 'plan' },
        { kind: 'text-delta', text: 'Drafting a prefab build plan for {{build}}.', delayMs: 8 },
        {
          kind: 'text',
          text: 'Drafting a prefab build plan for {{build}}.',
          replaceLive: true,
          delayMs: 4
        },
        {
          kind: 'plan-loop',
          idPrefix: 'plan-{{turn}}',
          initialPlan: [
            '# Plan for {{build}}',
            '',
            '1. Lay out a 14x14 Rock_Stone_Brick foundation.',
            '2. Raise corner towers to y=16.',
            '3. Add timber roof trusses and run `draft_plan`.'
          ].join('\n'),
          revisedPlanTemplate: [
            '# Revised Plan for {{build}} (rev {{revision}})',
            '',
            'Incorporated feedback: {{feedback}}',
            '',
            '1. Expand foundation and masonry trim per feedback.',
            '2. Raise corner towers with brazier alcoves.',
            '3. Generate `draft_plan.prefab.json` and verify lint.'
          ].join('\n'),
          maxRevisions: 5,
          onApproved: [
            {
              kind: 'tool',
              id: 'plan-bash-{{turn}}',
              name: 'Bash',
              input: { command: 'python builds/{{build}}/build.py --name draft_plan' },
              delayMs: 10
            },
            {
              kind: 'write-artifact',
              path: 'builds/{{build}}/out/draft_plan.prefab.json',
              variant: 'v1'
            },
            {
              kind: 'tool-result',
              id: 'plan-bash-{{turn}}',
              text: buildSuccessOutput('{{build}}', 'draft_plan', 1024),
              delayMs: 12
            },
            {
              kind: 'text',
              text: 'Approved plan executed cleanly: `draft_plan.prefab.json` is ready.'
            }
          ]
        },
        { kind: 'turn-end', text: 'done in 0.6 s · 1 turns' }
      ]
    }
  ]
}

function pythonFailureTurns(): ReplayTurnScript[] {
  return [
    {
      id: 'python-failure-recover',
      match: { turnIndex: 1 },
      steps: [
        { kind: 'text-delta', text: 'Fixing the invalid block id and re-running.', delayMs: 8 },
        {
          kind: 'text',
          text: 'Fixing the invalid block id and re-running.',
          replaceLive: true,
          delayMs: 4
        },
        {
          kind: 'tool',
          id: 'pyfix-edit-{{turn}}',
          name: 'Edit',
          input: {
            file_path: 'builds/{{build}}/build.py',
            old_string: 'Rock_Stone_Brick_Slabs',
            new_string: 'Rock_Stone_Brick_Half'
          },
          delayMs: 8
        },
        {
          kind: 'tool-result',
          id: 'pyfix-edit-{{turn}}',
          text: 'Updated builds/{{build}}/build.py',
          delayMs: 6
        },
        {
          kind: 'tool',
          id: 'pyfix-bash-{{turn}}',
          name: 'Bash',
          input: { command: 'python builds/{{build}}/build.py --name draft_fixed' },
          delayMs: 10
        },
        {
          kind: 'write-artifact',
          path: 'builds/{{build}}/out/draft_fixed.prefab.json',
          variant: 'v2'
        },
        {
          kind: 'tool-result',
          id: 'pyfix-bash-{{turn}}',
          text: buildSuccessOutput('{{build}}', 'draft_fixed', 980),
          delayMs: 12
        },
        {
          kind: 'text',
          text: 'Fixed the block id (`Rock_Stone_Brick_Half`) and `draft_fixed.prefab.json` built with 0 errors.'
        },
        { kind: 'turn-end', text: 'done in 0.4 s · 1 turns' }
      ]
    },
    {
      id: 'python-failure-traceback',
      steps: [
        { kind: 'text-delta', text: 'Running the build script for {{build}}.', delayMs: 8 },
        {
          kind: 'text',
          text: 'Running the build script for {{build}}.',
          replaceLive: true,
          delayMs: 4
        },
        {
          kind: 'tool',
          id: 'pyfail-bash-{{turn}}',
          name: 'Bash',
          input: { command: 'python builds/{{build}}/build.py --name draft_fail' },
          delayMs: 10
        },
        {
          kind: 'tool-result',
          id: 'pyfail-bash-{{turn}}',
          text: buildFailureOutput('{{build}}', 'draft_fail'),
          error: true,
          delayMs: 14
        },
        {
          kind: 'text',
          text: 'The build script failed with `ValueError: Unknown Hytale block id: Rock_Stone_Brick_Slabs`. Reply to apply the fix and re-run.'
        },
        { kind: 'suggestion', text: 'Fix the Hytale block id typo and re-run' },
        {
          kind: 'turn-end',
          text: 'stopped: tool error · Python build exited with code 1',
          error: true
        }
      ]
    }
  ]
}

function makeVariantLaneScript(
  lane: string,
  stepDelay: number,
  blocks: number
): ReplayTurnScript[] {
  return [
    {
      id: `variant-lane-violation-${lane}`,
      match: { promptIncludes: '@replay:lane-violation' },
      steps: [
        {
          kind: 'ask',
          id: `lane-bad-${lane}-{{turn}}`,
          tool: 'Write',
          askKind: 'permission',
          input: { file_path: 'builds/{{build}}/build.py', content: '# cross-lane overwrite' },
          onDeny: [
            {
              kind: 'tool',
              id: `lane-bad-${lane}-{{turn}}`,
              name: 'Write',
              input: { file_path: 'builds/{{build}}/build.py' }
            },
            {
              kind: 'tool-result',
              id: `lane-bad-${lane}-{{turn}}`,
              text: `Builder Studio: variant ${lane} writes only its own files`,
              error: true
            }
          ]
        },
        { kind: 'turn-end', text: 'done in 0.1 s · 1 turns' }
      ]
    },
    {
      id: `variant-lane-${lane}`,
      steps: [
        { kind: 'text-delta', text: `Variant ${lane}: sketching prefab `, delayMs: stepDelay },
        { kind: 'text-delta', text: 'and building isolated output.', delayMs: stepDelay },
        {
          kind: 'text',
          text: `Variant ${lane}: sketching prefab and building isolated output.`,
          replaceLive: true,
          delayMs: Math.max(4, Math.floor(stepDelay / 2))
        },
        {
          kind: 'write-file',
          path: `builds/{{build}}/build_${lane}.py`,
          content: `# Synthetic replay variant ${lane}\nVARIANT = "${lane}"\n`
        },
        {
          kind: 'tool',
          id: `var-write-${lane}-{{turn}}`,
          name: 'Write',
          input: {
            file_path: `builds/{{build}}/build_${lane}.py`,
            content: `# Synthetic replay variant ${lane}\nVARIANT = "${lane}"\n`
          },
          delayMs: stepDelay
        },
        {
          kind: 'tool-result',
          id: `var-write-${lane}-{{turn}}`,
          text: `Wrote builds/{{build}}/build_${lane}.py`,
          delayMs: stepDelay
        },
        {
          kind: 'tool',
          id: `var-bash-${lane}-{{turn}}`,
          name: 'Bash',
          input: {
            command: `python builds/{{build}}/build_${lane}.py --name variant_${lane}`
          },
          delayMs: stepDelay
        },
        {
          kind: 'write-artifact',
          path: `builds/{{build}}/out/variant_${lane}.prefab.json`,
          variant: 'lane'
        },
        {
          kind: 'tool-result',
          id: `var-bash-${lane}-{{turn}}`,
          text: buildSuccessOutput('{{build}}', `variant_${lane}`, blocks),
          delayMs: stepDelay * 2
        },
        {
          kind: 'text',
          text: `Variant ${lane} finished (\`variant_${lane}.prefab.json\`, ${blocks} blocks).`,
          delayMs: stepDelay
        },
        { kind: 'turn-end', text: `done in 0.${Math.min(9, lane.charCodeAt(0) - 62)} s · 1 turns` }
      ]
    }
  ]
}

function concurrentVariantsLaneTurns(): Record<string, ReplayTurnScript[]> {
  return {
    A: makeVariantLaneScript('A', 10, 910),
    B: makeVariantLaneScript('B', 22, 1080),
    C: makeVariantLaneScript('C', 16, 1240),
    D: makeVariantLaneScript('D', 18, 990),
    E: makeVariantLaneScript('E', 14, 1015),
    F: makeVariantLaneScript('F', 20, 1130)
  }
}

function disconnectTurns(): ReplayTurnScript[] {
  return [
    {
      id: 'disconnect-recover',
      match: { turnIndex: 1 },
      steps: [
        { kind: 'text-delta', text: 'Reconnected cleanly and resuming {{build}}.', delayMs: 8 },
        {
          kind: 'text',
          text: 'Reconnected cleanly and resuming {{build}}.',
          replaceLive: true,
          delayMs: 4
        },
        {
          kind: 'tool',
          id: 'reconnect-bash-{{turn}}',
          name: 'Bash',
          input: { command: 'python builds/{{build}}/build.py --name draft_resumed' },
          delayMs: 8
        },
        {
          kind: 'write-artifact',
          path: 'builds/{{build}}/out/draft_resumed.prefab.json',
          variant: 'v2'
        },
        {
          kind: 'tool-result',
          id: 'reconnect-bash-{{turn}}',
          text: buildSuccessOutput('{{build}}', 'draft_resumed', 940),
          delayMs: 10
        },
        { kind: 'turn-end', text: 'done in 0.3 s · 1 turns' }
      ]
    },
    {
      id: 'disconnect-mid-stream',
      steps: [
        { kind: 'text-delta', text: 'Starting prefab synthesis for {{build}}... ', delayMs: 10 },
        { kind: 'text-delta', text: 'streaming masonry layers', delayMs: 10 },
        {
          kind: 'tool',
          id: 'dc-bash-{{turn}}',
          name: 'Bash',
          input: { command: 'python builds/{{build}}/build.py --name draft_interrupted' },
          delayMs: 15
        },
        {
          kind: 'disconnect',
          message: 'Provider connection lost mid-stream (simulated replay disconnect).',
          delayMs: 25
        }
      ]
    }
  ]
}

export function isBuiltinReplayScenario(value: string): value is BuiltinReplayScenario {
  return (BUILTIN_REPLAY_SCENARIOS as readonly string[]).includes(value)
}

/** Creates a single focused built-in scenario fixture. */
export function createBuiltinReplayFixture(
  scenario: BuiltinReplayScenario,
  opts?: { longHistoryTurns?: number; writeFiles?: boolean }
): ReplayFixture {
  const base = {
    version: 1 as const,
    name: scenario,
    defaultDelayMs: 10,
    writeFiles: opts?.writeFiles ?? true,
    models: DEFAULT_REPLAY_MODELS,
    commands: DEFAULT_REPLAY_COMMANDS,
    mcp: DEFAULT_REPLAY_MCP
  }
  switch (scenario) {
    case 'streamed-build':
      return ReplayFixtureSchema.parse({
        ...base,
        description: 'Streamed Hytale build with @hyb events, prefabs, and follow-up turn',
        turns: streamedBuildTurns()
      })
    case 'long-history':
      return ReplayFixtureSchema.parse({
        ...base,
        description: 'Seeded 60-turn history with paginated turns, large outputs, and subagents',
        seededSessions: [buildLongHistorySeed(opts?.longHistoryTurns ?? 60)],
        turns: streamedBuildTurns()
      })
    case 'approvals':
      return ReplayFixtureSchema.parse({
        ...base,
        description: 'Regular tool approval, guarded action, and interactive AskUserQuestion flow',
        turns: approvalsTurns()
      })
    case 'plan-revision':
      return ReplayFixtureSchema.parse({
        ...base,
        description: 'Plan mode proposal, revision feedback loop, edited approval, and execution',
        turns: planRevisionTurns()
      })
    case 'python-failure':
      return ReplayFixtureSchema.parse({
        ...base,
        description: 'Python build traceback with partial @hyb events and second-turn recovery',
        turns: pythonFailureTurns()
      })
    case 'concurrent-variants':
      return ReplayFixtureSchema.parse({
        ...base,
        description: 'Concurrent variant lanes with staggered timing and lane-guard enforcement',
        turns: streamedBuildTurns(),
        laneTurns: concurrentVariantsLaneTurns()
      })
    case 'disconnect':
      return ReplayFixtureSchema.parse({
        ...base,
        description: 'Mid-stream transport disconnect with clean session preservation and resume',
        turns: disconnectTurns()
      })
  }
}

/**
 * Full development catalog fixture (`BS_PROVIDER_REPLAY=1` / `'default'`).
 * Routes prompts deterministically via `@replay:<scenario>`, permission mode, or variant lane.
 */
export function createCatalogReplayFixture(opts?: {
  longHistoryTurns?: number
  writeFiles?: boolean
}): ReplayFixture {
  const tag = (scenario: BuiltinReplayScenario, list: ReplayTurnScript[]): ReplayTurnScript[] =>
    list.map((t) => ({
      ...t,
      match: { ...t.match, promptIncludes: t.match?.promptIncludes ?? `@replay:${scenario}` }
    }))

  return ReplayFixtureSchema.parse({
    version: 1,
    name: 'catalog',
    description: 'Default development replay catalog covering all built-in provider scenarios',
    defaultDelayMs: 10,
    writeFiles: opts?.writeFiles ?? true,
    models: DEFAULT_REPLAY_MODELS,
    commands: DEFAULT_REPLAY_COMMANDS,
    mcp: DEFAULT_REPLAY_MCP,
    seededSessions: [buildLongHistorySeed(opts?.longHistoryTurns ?? 60)],
    turns: [
      ...tag('disconnect', disconnectTurns()),
      ...tag('python-failure', pythonFailureTurns()),
      ...tag('approvals', approvalsTurns()),
      ...tag('plan-revision', planRevisionTurns()),
      ...planRevisionTurns().map((t) => ({
        ...t,
        id: `${t.id ?? 'plan'}-by-mode`,
        match: { ...t.match, mode: 'plan' as const }
      })),
      ...tag('streamed-build', streamedBuildTurns()),
      ...streamedBuildTurns()
    ],
    laneTurns: concurrentVariantsLaneTurns()
  })
}

/** Loads and validates a JSON fixture file or merges a directory of `.json` fixture files. */
export function loadReplayFixtureFromPath(fileOrDir: string): ReplayFixture {
  const full = resolve(fileOrDir)
  if (!existsSync(full)) {
    throw new Error(`Replay fixture path does not exist: ${full}`)
  }
  const st = statSync(full)
  if (st.isFile()) {
    const raw = JSON.parse(readFileSync(full, 'utf8'))
    return sanitizeReplayFixture(ReplayFixtureSchema.parse(raw))
  }
  if (!st.isDirectory()) {
    throw new Error(`Replay fixture path must be a JSON file or directory: ${full}`)
  }
  const files = readdirSync(full)
    .filter((f) => f.endsWith('.json'))
    .sort()
  if (!files.length) {
    throw new Error(`Replay fixture directory contains no .json files: ${full}`)
  }
  const parsed = files.map((f) =>
    sanitizeReplayFixture(
      ReplayFixtureSchema.parse(JSON.parse(readFileSync(join(full, f), 'utf8')))
    )
  )
  const mergedLanes: Record<string, ReplayTurnScript[]> = {}
  for (const item of parsed) {
    for (const [lane, list] of Object.entries(item.laneTurns ?? {})) {
      mergedLanes[lane] = [...(mergedLanes[lane] ?? []), ...list]
    }
  }
  return ReplayFixtureSchema.parse({
    version: 1,
    name: `dir:${files.length}`,
    defaultDelayMs: parsed[0].defaultDelayMs,
    writeFiles: parsed.every((p) => p.writeFiles),
    models: parsed.find((p) => p.models?.length)?.models ?? DEFAULT_REPLAY_MODELS,
    commands: parsed.find((p) => p.commands?.length)?.commands ?? DEFAULT_REPLAY_COMMANDS,
    mcp: parsed.find((p) => p.mcp?.length)?.mcp ?? DEFAULT_REPLAY_MCP,
    seededSessions: parsed.flatMap((p) => p.seededSessions ?? []),
    turns: parsed.flatMap((p) => p.turns),
    ...(Object.keys(mergedLanes).length ? { laneTurns: mergedLanes } : {})
  })
}

export function resolveReplayFixture(spec: string | ReplayFixture): ReplayFixture {
  if (typeof spec !== 'string') return sanitizeReplayFixture(ReplayFixtureSchema.parse(spec))
  const trimmed = spec.trim()
  if (!trimmed || trimmed === 'default' || trimmed === 'catalog' || trimmed === '1') {
    return createCatalogReplayFixture()
  }
  if (isBuiltinReplayScenario(trimmed)) {
    return createBuiltinReplayFixture(trimmed)
  }
  return loadReplayFixtureFromPath(trimmed)
}
