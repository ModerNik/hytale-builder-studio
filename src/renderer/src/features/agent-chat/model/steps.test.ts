import { describe, expect, it } from 'vitest'
import {
  liveLabel,
  questionAnswers,
  stepsSummary,
  toolRowLabel,
  toolStatus,
  shownRenders,
  viewedImages,
  type Step,
  type Tool
} from './steps'

let n = 0
const tool = (
  name: string,
  input: Record<string, unknown> = {},
  more: Partial<Tool> = {}
): Tool => ({
  kind: 'tool',
  id: `t${n++}`,
  name,
  input,
  parent: null,
  result: '',
  ...more
})
const thought: Step = { kind: 'text', id: 'x', parent: null, text: 'Hm', thought: true }
const bash = tool('Bash', { command: 'ls' })

describe('steps', () => {
  it('sums a run up by its two most telling actions', () => {
    expect(stepsSummary([bash, bash, thought, tool('Skill')])).toBe(
      'Ran 2 commands and used 1 tool'
    )
    expect(stepsSummary([thought])).toBe('Thought')
    expect(stepsSummary([thought, thought])).toBe('Thought (×2)')
    // a file edited twice is one file, and Codex's shell counts as a command
    const edit = tool('Edit', { file_path: 'a.py' })
    expect(stepsSummary([tool('Read', { file_path: 'a.py' }), edit, edit, tool('shell')])).toBe(
      'Changed 1 file, ran 1 command and performed 1 other action'
    )
    expect(stepsSummary([tool('mcp__studio__show'), tool('mcp__my_docs__find')])).toBe(
      'Used Hytale Builder Studio, My docs'
    )
  })
  it('names a call by what it does and says when it did not work', () => {
    const label = (name: string, input: Record<string, unknown>): string =>
      toolRowLabel({ name, input }, 'done').text
    expect(label('Bash', { command: 'npm test', description: 'Run the tests' })).toBe(
      'Run the tests'
    )
    expect(label('Read', { file_path: 'D:\\ws\\builds\\keep\\build.py' })).toBe('Read build.py')
    expect(label('Read', { file_path: '/home/a/b/c.txt' })).toBe('Read b/c.txt')
    expect(label('Grep', { pattern: 'roof', path: 'src' })).toBe('Searched roof in src')
    expect(label('file changes', { changes: [{ path: 'a' }, { path: 'b' }] })).toBe(
      'Edited 2 files'
    )
    expect(label('Bash', {})).toBe('Command')
    expect(toolRowLabel({ name: 'Bash', input: { command: 'ls' } }, 'error')).toEqual({
      text: 'Failed · ls',
      isCode: true
    })
  })
  it.each([
    ['show_in_viewer', { path: 'builds/keep/out/v4.prefab.json' }, 'Showed out/v4.prefab.json'],
    ['show_sheet', { path: 'builds/keep/out/v4/iso.png' }, 'Showed out/v4/iso.png'],
    ['show_sheet', { paths: ['builds/keep/out/v4/iso.png'] }, 'Showed out/v4/iso.png'],
    ['show_sheet', { paths: ['a/iso.png', 'a/top.png'] }, 'Showed 2 files'],
    ['status', {}, 'Checked what you have open'],
    ['request_review', { question: 'Which roof?' }, 'Asked for your review: Which roof?'],
    ['log_round', { build: 'keep' }, 'Logged the round in DESIGN.md']
  ])('names the app tool %s the same for every agent', (name, input, label) => {
    // Codex reports the bare name
    for (const n of [name, `mcp__studio__${name}`]) {
      expect(toolRowLabel({ name: n, input }, 'done').text).toBe(label)
      expect(stepsSummary([tool(n, input), bash])).toBe(
        'Used Hytale Builder Studio and ran 1 command'
      )
    }
  })
  it('names a running command by its program', () => {
    const live = (command: string): string =>
      liveLabel(tool('Bash', { command }, { result: undefined }))
    expect(live('cd "D:/my ws" && NODE_ENV=test npm run lint')).toBe('Running npm')
    expect(live('.venv/Scripts/python.exe roof.py')).toBe('Running python')
    expect(live('(a; b)')).toBe('Running command')
    // the engine's Python, as Bash and PowerShell call it
    expect(live('"$HYB_PYTHON" -m tools.new_build keep')).toBe('Running tools.new_build')
    expect(live('& $env:HYB_PYTHON builds\\keep\\roof_A.py')).toBe('Running roof_A.py')
    expect(live('"${HYB_PYTHON}" -c "import hyb"')).toBe('Running python')
    expect(liveLabel(bash)).toBe('Ran ls')
  })
  it('counts a call without a result as running only in the running turn', () => {
    const open = tool('Bash', {}, { result: undefined })
    expect(toolStatus(open, true)).toBe('running')
    expect(toolStatus(open, false)).toBe('stopped')
  })
  it.each(['ask_questions', 'mcp__studio__ask_questions', 'request_user_input'])(
    'keeps multiline answers and skips in %s history',
    (name) => {
      const result = JSON.stringify({
        answers: [
          { question: 'Design?', answer: ['A', 'B'] },
          { question: 'Reference?', answer: ['"Lava"\nexample'] },
          { question: 'Mode?', answer: [] }
        ]
      })
      expect(questionAnswers(tool(name, {}, { result }))).toEqual([
        { question: 'Design?', answer: 'A, B' },
        { question: 'Reference?', answer: '"Lava"\nexample' },
        { question: 'Mode?', answer: null }
      ])
    }
  )
  it('reads answers and pictures back from results', () => {
    const asked = tool(
      'AskUserQuestion',
      { questions: [{ question: 'Which roof?' }, { question: 'How tall?' }] },
      {
        result: 'Your questions have been answered: "Which roof?"="Dark oak". You can now continue.'
      }
    )
    expect(questionAnswers(asked)).toEqual([
      { question: 'Which roof?', answer: 'Dark oak' },
      { question: 'How tall?', answer: null }
    ])
    const quoted = tool('AskUserQuestion', asked.input, {
      result:
        'Your questions have been answered: "Which roof?"="the "old" one, "dark"" selected preview:\n"x", ' +
        '"How tall?"="say "20"". You can now continue with the user\'s answers in mind.'
    })
    expect(questionAnswers(quoted).map((a) => a.answer)).toEqual([
      'the "old" one, "dark"',
      'say "20"'
    ])
    const png = tool('Read', { file_path: 'sheet.png' })
    const failed = tool('Read', { file_path: 'b.png' }, { error: true })
    expect(viewedImages([png, png, thought, bash, failed])).toEqual(['sheet.png'])
  })
  it('finds the renders each provider showed, also in calls saved with one path', () => {
    const paths = ['builds/a/out/v1_3d/iso_se.png', 'builds/a/out/v1_3d/eye_s.png']
    expect(shownRenders(tool('mcp__studio__show_sheet', { paths }))).toEqual(paths)
    expect(shownRenders(tool('mcp__studio__sheet', { paths }))).toEqual(paths)
    expect(shownRenders(tool('show_sheet', { path: paths[0] }))).toEqual([paths[0]])
    expect(shownRenders(tool('show_sheet', { paths }, { error: true }))).toEqual([])
    expect(shownRenders(tool('show_sheet', { paths }, { result: undefined }))).toEqual([])
    expect(shownRenders(tool('mcp__docs__datasheet', { paths }))).toEqual([])
  })
})
