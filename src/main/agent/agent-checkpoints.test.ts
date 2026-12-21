import { createHash } from 'crypto'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  AgentCheckpoints,
  CHECKPOINT_SCHEMA_VERSION,
  type RestoreJournal
} from './agent-checkpoints'

let root: string
let workspace: string
let build: string
let storeDir: string
let checkpoints: AgentCheckpoints

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'studio-rewind-'))
  workspace = join(root, 'workspace')
  storeDir = join(root, 'checkpoints')
  build = join(workspace, 'builds', 'castle')
  mkdirSync(join(build, 'out'), { recursive: true })
  checkpoints = new AgentCheckpoints({ storeDir })
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

it('restores source changes across turns and leaves excluded paths alone', async () => {
  const file = join(build, 'build.py')
  const note = join(build, 'keep.md')
  const generated = join(build, 'out', 'castle.prefab.json')
  const hidden = join(build, '.secret')
  mkdirSync(join(build, 'attachments'), { recursive: true })
  const attachment = join(build, 'attachments', 'ref.png')
  writeFileSync(file, 'original')
  writeFileSync(note, 'notes')
  writeFileSync(hidden, 'keep-hidden')
  writeFileSync(attachment, 'keep-attachment')

  await checkpoints.start('thread', workspace, 'castle', true)
  writeFileSync(file, 'edit one')
  rmSync(note)
  await checkpoints.finish('thread', 'session', 'first')

  await checkpoints.start('thread', workspace, 'castle', true)
  writeFileSync(file, 'edit two')
  writeFileSync(generated, 'output')
  writeFileSync(hidden, 'changed-hidden')
  writeFileSync(attachment, 'changed-attachment')
  writeFileSync(join(build, 'new.py'), 'added')
  await checkpoints.finish('thread', 'session', 'second')

  const plan = await checkpoints.plan(workspace, 'castle', 'session', ['first', 'second'])
  expect(plan.files).toEqual(['build.py', 'keep.md', 'new.py'])
  await plan.apply()
  expect(readFileSync(file, 'utf8')).toBe('original')
  expect(readFileSync(note, 'utf8')).toBe('notes')
  expect(readFileSync(generated, 'utf8')).toBe('output')
  expect(readFileSync(hidden, 'utf8')).toBe('changed-hidden')
  expect(readFileSync(attachment, 'utf8')).toBe('changed-attachment')
  expect(() => readFileSync(join(build, 'new.py'))).toThrow(/ENOENT/)
})

it('persists checkpoints across restarts and deduplicates identical content blobs', async () => {
  const file = join(build, 'build.py')
  writeFileSync(file, 'version-A')

  await checkpoints.start('t1', workspace, 'castle', true)
  writeFileSync(file, 'version-B')
  await checkpoints.finish('t1', 'session-1', 'turn-1')

  await checkpoints.start('t1', workspace, 'castle', true)
  writeFileSync(file, 'version-A')
  await checkpoints.finish('t1', 'session-1', 'turn-2')

  await checkpoints.start('t1', workspace, 'castle', true)
  writeFileSync(file, 'version-B')
  await checkpoints.finish('t1', 'session-1', 'turn-3')

  const beforeRestart = await checkpoints.stats()
  expect(beforeRestart.capturedEntries).toBe(3)
  expect(beforeRestart.blobCount).toBe(2)

  const reopened = new AgentCheckpoints({ storeDir })
  const described = await reopened.describeTurns(workspace, 'castle', 'session-1', [
    'turn-1',
    'turn-2',
    'turn-3'
  ])
  expect(described['turn-1']).toEqual({ status: 'available', changedFiles: 1 })
  expect(described['turn-2']).toEqual({ status: 'available', changedFiles: 1 })
  expect(described['turn-3']).toEqual({ status: 'available', changedFiles: 1 })

  const plan = await reopened.plan(workspace, 'castle', 'session-1', ['turn-1', 'turn-2', 'turn-3'])
  expect(plan.files).toEqual(['build.py'])
  await plan.apply()
  expect(readFileSync(file, 'utf8')).toBe('version-A')
})

it('refuses to rewind across edits made between turns, after the last turn, or after planning', async () => {
  const file = join(build, 'build.py')
  writeFileSync(file, 'original')
  await checkpoints.start('thread', workspace, 'castle', true)
  writeFileSync(file, 'edit one')
  await checkpoints.finish('thread', 'session', 'first')

  writeFileSync(file, 'manual edit between turns')
  await expect(checkpoints.plan(workspace, 'castle', 'session', ['first'])).rejects.toThrow(
    /newer edit/
  )

  await checkpoints.start('thread', workspace, 'castle', true)
  writeFileSync(file, 'edit two')
  await checkpoints.finish('thread', 'session', 'second')
  await expect(
    checkpoints.plan(workspace, 'castle', 'session', ['first', 'second'])
  ).rejects.toThrow(/newer edit/)
  expect(readFileSync(file, 'utf8')).toBe('edit two')

  const plan = await checkpoints.plan(workspace, 'castle', 'session', ['second'])
  writeFileSync(file, 'late external edit')
  await expect(plan.apply()).rejects.toThrow(/newer edit/)
  expect(readFileSync(file, 'utf8')).toBe('late external edit')
})

it('records concurrent turns on the same build as unavailable while isolating different builds', async () => {
  const otherBuild = join(workspace, 'builds', 'tower')
  mkdirSync(otherBuild, { recursive: true })
  writeFileSync(join(build, 'build.py'), 'castle-v0')
  writeFileSync(join(otherBuild, 'build.py'), 'tower-v0')

  await Promise.all([
    checkpoints.start('one', workspace, 'castle', true),
    checkpoints.start('two', workspace, 'castle', true),
    checkpoints.start('three', workspace, 'tower', true)
  ])
  writeFileSync(join(build, 'build.py'), 'castle-v1')
  writeFileSync(join(otherBuild, 'build.py'), 'tower-v1')
  await checkpoints.finish('one', 'session-one', 'first')
  await checkpoints.finish('two', 'session-two', 'second')
  await checkpoints.finish('three', 'session-three', 'tower-first')

  const reopened = new AgentCheckpoints({ storeDir })
  expect(await reopened.describeTurns(workspace, 'castle', 'session-one', ['first'])).toEqual({
    first: { status: 'unavailable', reason: 'Another turn was running on this build.' }
  })
  await expect(reopened.plan(workspace, 'castle', 'session-one', ['first'])).rejects.toThrow(
    /unavailable.*Another turn was running/
  )
  await expect(reopened.plan(workspace, 'castle', 'session-two', ['second'])).rejects.toThrow(
    /unavailable.*Another turn was running/
  )

  const towerPlan = await reopened.plan(workspace, 'tower', 'session-three', ['tower-first'])
  await towerPlan.apply()
  expect(readFileSync(join(otherBuild, 'build.py'), 'utf8')).toBe('tower-v0')
})

it('records unavailable captures when snapshot limits are exceeded or build contains a link', async () => {
  const small = new AgentCheckpoints({
    storeDir,
    maxSnapshotBytes: 16,
    maxEntries: 3
  })
  writeFileSync(join(build, 'big.py'), '0123456789abcdef0123456789')
  await small.start('t1', workspace, 'castle', true)
  await small.finish('t1', 's1', 'too-big')
  expect(await small.describeTurns(workspace, 'castle', 's1', ['too-big'])).toEqual({
    'too-big': {
      status: 'unavailable',
      reason: 'This build is too large for file checkpoints.'
    }
  })

  const realTarget = join(root, 'linked-target')
  mkdirSync(realTarget, { recursive: true })
  const linkedBuild = join(workspace, 'builds', 'linked')
  symlinkSync(realTarget, linkedBuild, 'junction')
  await checkpoints.start('t2', workspace, 'linked', true)
  await checkpoints.finish('t2', 's2', 'link-turn')
  expect(await checkpoints.describeTurns(workspace, 'linked', 's2', ['link-turn'])).toEqual({
    'link-turn': {
      status: 'unavailable',
      reason: 'The build path contains a link.'
    }
  })
})

it('skips hardlinked files and rejects paths swapped to a hardlink before apply', async () => {
  const file = join(build, 'build.py')
  const outside = join(root, 'outside.py')
  writeFileSync(file, 'v0')
  writeFileSync(outside, 'external')
  linkSync(outside, join(build, 'linked.py'))

  await checkpoints.start('t1', workspace, 'castle', true)
  writeFileSync(file, 'v1')
  writeFileSync(outside, 'external-edited')
  await checkpoints.finish('t1', 's1', 'turn-1')

  const plan = await checkpoints.plan(workspace, 'castle', 's1', ['turn-1'])
  expect(plan.files).toEqual(['build.py'])

  rmSync(file)
  const decoy = join(root, 'decoy.py')
  writeFileSync(decoy, 'v1')
  linkSync(decoy, file)
  await expect(plan.apply()).rejects.toThrow(/File path changed/)
})

it('rolls back already-restored files when apply fails mid-restore', async () => {
  const a = join(build, 'a.py')
  const b = join(build, 'b.py')
  writeFileSync(a, 'a-before')
  writeFileSync(b, 'b-before')
  await checkpoints.start('t1', workspace, 'castle', true)
  writeFileSync(a, 'a-after')
  writeFileSync(b, 'b-after')
  await checkpoints.finish('t1', 's1', 'turn-1')

  const plan = await checkpoints.plan(workspace, 'castle', 's1', ['turn-1'])
  expect(plan.files).toEqual(['a.py', 'b.py'])

  await expect(
    plan.apply({
      onBeforeWrite: (_rel, index) => {
        if (index === 1) throw new Error('disk full')
      }
    })
  ).rejects.toThrow(/disk full/)

  expect(readFileSync(a, 'utf8')).toBe('a-after')
  expect(readFileSync(b, 'utf8')).toBe('b-after')
  expect((await checkpoints.stats()).pendingJournals).toBe(0)
})

it('recovers interrupted restores on restart without clobbering post-crash manual edits', async () => {
  const a = join(build, 'a.py')
  const b = join(build, 'b.py')
  writeFileSync(a, 'a-before')
  writeFileSync(b, 'b-before')
  await checkpoints.start('t1', workspace, 'castle', true)
  writeFileSync(a, 'a-after')
  writeFileSync(b, 'b-after')
  await checkpoints.finish('t1', 's1', 'turn-1')

  const index = JSON.parse(readFileSync(join(storeDir, 'index.json'), 'utf8')) as {
    entries: {
      status: string
      root: string
      changes?: Record<
        string,
        {
          before: { hash: string; size: number; mode: number } | null
          after: { hash: string; size: number; mode: number } | null
        }
      >
    }[]
  }
  const captured = index.entries[0]
  expect(captured.status).toBe('captured')

  const journalDir = join(storeDir, 'journals')
  mkdirSync(journalDir, { recursive: true })
  const journal: RestoreJournal = {
    version: CHECKPOINT_SCHEMA_VERSION,
    id: 'crash-1',
    root: captured.root,
    session: 's1',
    turns: ['turn-1'],
    startedAt: Date.now(),
    entries: [
      {
        rel: 'a.py',
        before: captured.changes!['a.py'].before,
        after: captured.changes!['a.py'].after
      },
      {
        rel: 'b.py',
        before: captured.changes!['b.py'].before,
        after: captured.changes!['b.py'].after
      }
    ]
  }
  writeFileSync(join(journalDir, 'crash-1.json'), JSON.stringify(journal))
  writeFileSync(a, 'a-before')

  const recovered = new AgentCheckpoints({ storeDir })
  const outcomes = await recovered.recoverInterruptedRestores()
  expect(outcomes).toEqual([
    {
      id: 'crash-1',
      root: captured.root,
      status: 'rolled-back',
      restoredFiles: ['a.py'],
      skippedFiles: [],
      errors: []
    }
  ])
  expect(readFileSync(a, 'utf8')).toBe('a-after')
  expect(readFileSync(b, 'utf8')).toBe('b-after')
  expect((await recovered.stats()).pendingJournals).toBe(0)

  writeFileSync(join(journalDir, 'crash-2.json'), JSON.stringify({ ...journal, id: 'crash-2' }))
  writeFileSync(a, 'user-manual-fix-after-crash')
  writeFileSync(b, 'b-before')

  const recoveredPartial = new AgentCheckpoints({ storeDir })
  const partialOutcomes = await recoveredPartial.recoverInterruptedRestores()
  expect(partialOutcomes).toEqual([
    {
      id: 'crash-2',
      root: captured.root,
      status: 'partial',
      restoredFiles: ['b.py'],
      skippedFiles: ['a.py'],
      errors: []
    }
  ])
  expect(readFileSync(a, 'utf8')).toBe('user-manual-fix-after-crash')
  expect(readFileSync(b, 'utf8')).toBe('b-after')
})

it('detects missing or corrupted stored blobs without touching workspace files', async () => {
  const file = join(build, 'build.py')
  writeFileSync(file, 'original-content')
  await checkpoints.start('t1', workspace, 'castle', true)
  writeFileSync(file, 'updated-content')
  await checkpoints.finish('t1', 's1', 'turn-1')

  const origHash = createHash('sha256').update('original-content').digest('hex')
  const blobFile = join(storeDir, 'blobs', origHash.slice(0, 2), origHash)
  writeFileSync(blobFile, 'corrupted-bytes!')

  const plan = await checkpoints.plan(workspace, 'castle', 's1', ['turn-1'])
  await expect(plan.apply()).rejects.toThrow(/missing or corrupted/)
  expect(readFileSync(file, 'utf8')).toBe('updated-content')

  rmSync(blobFile)
  expect(await checkpoints.describeTurns(workspace, 'castle', 's1', ['turn-1'])).toEqual({
    'turn-1': { status: 'unavailable', reason: 'Stored checkpoint data is missing.' }
  })
  await expect(checkpoints.plan(workspace, 'castle', 's1', ['turn-1'])).rejects.toThrow(
    /missing or corrupted/
  )
})

it('enforces per-session, age, and byte-budget retention and garbage-collects orphaned blobs', async () => {
  let clock = 1_000_000
  const retained = new AgentCheckpoints({
    storeDir,
    maxEntriesPerSession: 2,
    maxAgeMs: 10_000,
    maxStoreBytes: 64,
    now: () => clock
  })

  const file = join(build, 'build.py')
  writeFileSync(file, '0000000000000000')
  await retained.start('t1', workspace, 'castle', true)
  writeFileSync(file, '1111111111111111')
  await retained.finish('t1', 's1', 'turn-1')

  clock += 1_000
  await retained.start('t1', workspace, 'castle', true)
  writeFileSync(file, '2222222222222222')
  await retained.finish('t1', 's1', 'turn-2')

  clock += 1_000
  await retained.start('t1', workspace, 'castle', true)
  writeFileSync(file, '3333333333333333')
  await retained.finish('t1', 's1', 'turn-3')

  const st = await retained.stats()
  expect(st.entries).toBe(2)
  expect(st.blobCount).toBe(3)
  await expect(
    retained.plan(workspace, 'castle', 's1', ['turn-1', 'turn-2', 'turn-3'])
  ).rejects.toThrow(/not captured or has expired/)

  clock += 20_000
  await retained.start('t1', workspace, 'castle', true)
  writeFileSync(file, '4444444444444444')
  await retained.finish('t1', 's1', 'turn-4')
  const afterAge = await retained.stats()
  expect(afterAge.entries).toBe(1)
  expect(afterAge.blobCount).toBe(2)

  await retained.start('t1', workspace, 'castle', true)
  writeFileSync(file, '5'.repeat(48))
  await retained.finish('t1', 's1', 'turn-5')
  const afterBudget = await retained.stats()
  expect(afterBudget.entries).toBe(1)
  expect(afterBudget.blobBytes).toBeLessThanOrEqual(64)

  await retained.removeSession('s1')
  const afterRemove = await retained.stats()
  expect(afterRemove.entries).toBe(0)
  expect(afterRemove.blobCount).toBe(0)
  expect(readdirSync(join(storeDir, 'blobs'))).toEqual([])
})

it('aliases turns onto a rewound/forked session and cleans up spilled staging blobs', async () => {
  const spilled = new AgentCheckpoints({
    storeDir,
    inMemoryStageBytes: 4
  })
  const unchanged = join(build, 'unchanged.py')
  const edited = join(build, 'build.py')
  writeFileSync(unchanged, 'unchanged-large-payload-beyond-ram-stage')
  writeFileSync(edited, 'v0')

  await spilled.start('t1', workspace, 'castle', true)
  writeFileSync(edited, 'v1')
  await spilled.finish('t1', 'orig-session', 'orig-turn-1')

  await spilled.start('t1', workspace, 'castle', true)
  writeFileSync(edited, 'v2')
  await spilled.finish('t1', 'orig-session', 'orig-turn-2')

  expect((await spilled.stats()).blobCount).toBe(3)

  const plan2 = await spilled.plan(workspace, 'castle', 'orig-session', ['orig-turn-2'])
  await plan2.apply()
  expect(readFileSync(edited, 'utf8')).toBe('v1')

  await spilled.aliasSessionTurns(workspace, 'castle', 'orig-session', 'fork-session', [
    ['orig-turn-1', 'fork-turn-1']
  ])
  expect((await spilled.stats()).blobCount).toBe(3)

  const forkPlan = await spilled.plan(workspace, 'castle', 'fork-session', ['fork-turn-1'])
  await forkPlan.apply()
  expect(readFileSync(edited, 'utf8')).toBe('v0')
})
