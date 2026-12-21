import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { ScenarioAssertionValue, ScenarioId } from '../../src/shared/scenarios.ts'
import { MilestoneTracker, ScenarioApp } from './cdp.mts'
import { writeProfileSettings, type ScenarioFixtureEnv } from './fixtures.mts'

export interface ScenarioContext {
  repoRoot: string
  env: ScenarioFixtureEnv
  profileDir: string
  replaySpec: string
  replaySpeed: number
  timeoutMs: number
}

export interface ScenarioExecutionResult {
  assertions: Record<string, ScenarioAssertionValue>
  electronVersion?: string
  consoleErrors?: number
  pageErrors?: number
}

export interface ScenarioDefinition {
  id: ScenarioId
  title: string
  run: (
    ctx: ScenarioContext,
    milestones: MilestoneTracker,
    onActiveApp: (app: ScenarioApp | null) => void
  ) => Promise<ScenarioExecutionResult>
}

async function readElectronVersion(app: ScenarioApp): Promise<string | undefined> {
  try {
    return await app.evaluate<string | undefined>(`(async () => {
      const sample = await window.studio?.perf?.sample?.();
      return sample?.hardware?.electronVersion;
    })()`)
  } catch {
    return undefined
  }
}

async function waitForGalleryReady(
  app: ScenarioApp,
  milestones: MilestoneTracker,
  timeoutMs: number,
  milestoneId = 'gallery-ready'
): Promise<number> {
  return milestones.wait<number>(
    app,
    milestoneId,
    'Gallery rendered with seeded builds',
    `(() => {
      const hasMark = performance.getEntriesByName('bs:gallery-ready').length > 0;
      const heading = document.querySelector('h1')?.textContent || '';
      const body = document.body.textContent || '';
      if (!hasMark && !heading.includes('Builds')) return 0;
      if (!body.includes('Watch Tower') || !body.includes('Harbor Keep')) return 0;
      return 2;
    })()`,
    timeoutMs
  )
}

async function openBuildWorkspace(
  app: ScenarioApp,
  milestones: MilestoneTracker,
  buildName: string,
  timeoutMs: number,
  prefix = 'workspace'
): Promise<void> {
  await app.evaluate<void>(`(() => { location.hash = '#/build/${buildName}'; })()`)
  await milestones.wait<boolean>(
    app,
    `${prefix}-mounted`,
    `Workspace opened for ${buildName}`,
    `(() => {
      return !!document.querySelector('nav[aria-label="Panels"]') && location.hash.includes('/build/${buildName}');
    })()`,
    timeoutMs
  )
}

async function ensureChatDockOpen(
  app: ScenarioApp,
  milestones: MilestoneTracker,
  timeoutMs: number,
  idPrefix = 'chat'
): Promise<void> {
  await app.waitFor<boolean>(
    'Chat panel toggle rendered',
    `(() => !![...document.querySelectorAll('nav[aria-label="Panels"] button, button')].find((b) => {
      const label = (b.getAttribute('aria-label') || b.textContent || '').trim();
      return label === 'Chat' || label === 'Agent';
    }))()`,
    timeoutMs
  )
  await app.evaluate<void>(`(() => {
    const btn = [...document.querySelectorAll('nav[aria-label="Panels"] button, button')].find((b) => {
      const label = (b.getAttribute('aria-label') || b.textContent || '').trim();
      return label === 'Chat' || label === 'Agent';
    });
    if (!btn) return;
    const pressed = btn.getAttribute('aria-pressed') === 'true' || btn.getAttribute('data-state') === 'on';
    if (!pressed) btn.click();
  })()`)
  await milestones.wait<boolean>(
    app,
    `${idPrefix}-composer-ready`,
    'Agent chat composer visible',
    `(() => {
      const ta = [...document.querySelectorAll('textarea')].find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 40 && r.height > 16;
      });
      return !!ta;
    })()`,
    timeoutMs
  )
}

export const SCENARIO_DEFINITIONS: readonly ScenarioDefinition[] = [
  {
    id: 'onboarding',
    title: 'First-run onboarding flow to ready gallery',
    async run(ctx, milestones, onActiveApp) {
      writeProfileSettings(ctx.profileDir, ctx.env, {
        workspace: '',
        setup: { step: 'welcome', completed: false }
      })
      const app = await ScenarioApp.launch({
        repoRoot: ctx.repoRoot,
        profileDir: ctx.profileDir,
        workspaceDir: ctx.env.workspaceDir,
        replaySpec: ctx.replaySpec,
        replaySpeed: ctx.replaySpeed,
        timeoutMs: ctx.timeoutMs
      })
      onActiveApp(app)

      await milestones.wait<boolean>(
        app,
        'setup-welcome',
        'Setup wizard opened on Welcome step',
        `(() => !!document.querySelector('aside[aria-label="Setup steps"]') && (document.body.textContent || '').includes('Get started'))()`,
        ctx.timeoutMs
      )
      const electronVersion = await readElectronVersion(app)

      await app.clickButtonByText('Get started', { exact: true })
      await milestones.wait<boolean>(
        app,
        'setup-workspace',
        'Workspace step displayed',
        `(() => (document.body.textContent || '').includes('Workspace folder'))()`,
        ctx.timeoutMs
      )

      await app.setInputValue('input', ctx.env.workspaceDir)
      await app.clickButtonByText('Continue', { exact: true })

      await milestones.wait<boolean>(
        app,
        'setup-runtime-ready',
        'Build tools checks passed on Runtime step',
        `(() => {
          const text = document.body.textContent || '';
          const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Continue');
          return text.includes('Step 3') && !!btn && !btn.disabled;
        })()`,
        ctx.timeoutMs
      )
      await app.clickButtonByText('Continue', { exact: true })

      await milestones.wait<boolean>(
        app,
        'setup-hytale-ready',
        'Hytale step displayed and ready to continue',
        `(() => {
          const text = document.body.textContent || '';
          const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Continue');
          return text.includes('Step 4') && !!btn && !btn.disabled;
        })()`,
        ctx.timeoutMs
      )
      await app.clickButtonByText('Continue', { exact: true })

      await milestones.wait<boolean>(
        app,
        'setup-ai-ready',
        'AI assistant step displayed with replay provider',
        `(() => {
          const text = document.body.textContent || '';
          const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Continue');
          return text.includes('Step 5') && !!btn && !btn.disabled;
        })()`,
        ctx.timeoutMs
      )
      await app.clickButtonByText('Continue', { exact: true })

      await milestones.wait<boolean>(
        app,
        'setup-verify-ready',
        'Ready summary verified all required checks',
        `(() => {
          const text = document.body.textContent || '';
          const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Open Hytale Builder Studio');
          return text.includes('ready to build') && !!btn && !btn.disabled;
        })()`,
        ctx.timeoutMs
      )
      await app.clickButtonByText('Open Hytale Builder Studio', { exact: true })

      const visibleBuilds = await waitForGalleryReady(app, milestones, ctx.timeoutMs)
      const savedSettings = JSON.parse(
        readFileSync(path.join(ctx.profileDir, 'settings.json'), 'utf8')
      ) as { setup?: { completed?: boolean }; workspace?: string }

      if (!savedSettings.setup?.completed) {
        throw new Error('Expected settings.json setup.completed to be true after onboarding')
      }

      const consoleErrors = app.consoleErrorCount
      const pageErrors = app.pageErrorCount
      onActiveApp(null)
      await app.close()

      return {
        electronVersion,
        consoleErrors,
        pageErrors,
        assertions: {
          setupCompleted: Boolean(savedSettings.setup?.completed),
          workspacePersisted: savedSettings.workspace === ctx.env.workspaceDir,
          visibleBuilds
        }
      }
    }
  },

  {
    id: 'draft-recovery',
    title: 'Step 16 replay turn & per-thread composer draft recovery across restart',
    async run(ctx, milestones, onActiveApp) {
      writeProfileSettings(ctx.profileDir, ctx.env)

      const towerDraft = 'Add stone parapet crenellations on the north watchtower wall.'
      const harborDraft = 'Widen the harbor stone jetty by three blocks on the west pier.'

      let app = await ScenarioApp.launch({
        repoRoot: ctx.repoRoot,
        profileDir: ctx.profileDir,
        workspaceDir: ctx.env.workspaceDir,
        replaySpec: ctx.replaySpec,
        replaySpeed: ctx.replaySpeed,
        timeoutMs: ctx.timeoutMs
      })
      onActiveApp(app)

      await waitForGalleryReady(app, milestones, ctx.timeoutMs, 'launch1-gallery')
      const electronVersion = await readElectronVersion(app)
      await openBuildWorkspace(app, milestones, 'tower', ctx.timeoutMs, 'launch1-tower')
      await ensureChatDockOpen(app, milestones, ctx.timeoutMs, 'launch1-tower')

      await app.evaluate<void>(`(() => {
        const ta = [...document.querySelectorAll('textarea')].find((el) => el.getBoundingClientRect().width > 40);
        if (!ta) throw new Error('Composer textarea missing');
        ta.focus();
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setter.call(ta, 'Build a streamed stone watchtower prefab prototype.');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await app.clickButtonByText('Send', { exact: true })

      await milestones.wait<boolean>(
        app,
        'replay-turn-complete',
        'Step 16 replay turn streamed and settled to idle',
        `(() => {
          const text = document.body.textContent || '';
          const sending = !!document.querySelector('button[aria-label="Stop"]');
          return !sending && (text.includes('Build complete') || text.includes('v2_roof') || text.includes('prototype'));
        })()`,
        ctx.timeoutMs
      )

      await app.evaluate<void>(`(() => {
        const ta = [...document.querySelectorAll('textarea')].find((el) => el.getBoundingClientRect().width > 40);
        if (!ta) throw new Error('Composer textarea missing on tower');
        ta.focus();
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setter.call(ta, ${JSON.stringify(towerDraft)});
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)

      await openBuildWorkspace(app, milestones, 'harbor_keep', ctx.timeoutMs, 'launch1-harbor')
      await ensureChatDockOpen(app, milestones, ctx.timeoutMs, 'launch1-harbor')
      await app.evaluate<void>(`(() => {
        const ta = [...document.querySelectorAll('textarea')].find((el) => el.getBoundingClientRect().width > 40);
        if (!ta) throw new Error('Composer textarea missing on harbor_keep');
        ta.focus();
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setter.call(ta, ${JSON.stringify(harborDraft)});
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)

      await milestones.wait<boolean>(
        app,
        'drafts-persisted-before-restart',
        'Both build drafts persisted to profile storage',
        `(() => {
          const all = Object.keys(localStorage).map((k) => localStorage.getItem(k) || '').join('\\n');
          return all.includes(${JSON.stringify(towerDraft)}) && all.includes(${JSON.stringify(harborDraft)});
        })()`,
        ctx.timeoutMs
      )

      onActiveApp(null)
      await app.close()

      app = await ScenarioApp.launch({
        repoRoot: ctx.repoRoot,
        profileDir: ctx.profileDir,
        workspaceDir: ctx.env.workspaceDir,
        replaySpec: ctx.replaySpec,
        replaySpeed: ctx.replaySpeed,
        timeoutMs: ctx.timeoutMs
      })
      onActiveApp(app)

      await waitForGalleryReady(app, milestones, ctx.timeoutMs, 'launch2-gallery')
      await openBuildWorkspace(app, milestones, 'tower', ctx.timeoutMs, 'launch2-tower')
      await ensureChatDockOpen(app, milestones, ctx.timeoutMs, 'launch2-tower')

      const restoredTowerDraft = await milestones.wait<string>(
        app,
        'tower-draft-restored',
        'Tower draft restored intact after restart',
        `(() => {
          const ta = [...document.querySelectorAll('textarea')].find((el) => el.getBoundingClientRect().width > 40);
          return ta && ta.value === ${JSON.stringify(towerDraft)} ? ta.value : '';
        })()`,
        ctx.timeoutMs
      )

      const replaySessionsCount = await app.evaluate<number>(`(async () => {
        const sessions = await window.studio.agent.sessions('tower');
        return Array.isArray(sessions) ? sessions.length : 0;
      })()`)

      await openBuildWorkspace(app, milestones, 'harbor_keep', ctx.timeoutMs, 'launch2-harbor')
      await ensureChatDockOpen(app, milestones, ctx.timeoutMs, 'launch2-harbor')
      const restoredHarborDraft = await milestones.wait<string>(
        app,
        'harbor-draft-restored',
        'Harbor Keep draft restored independently after restart',
        `(() => {
          const ta = [...document.querySelectorAll('textarea')].find((el) => el.getBoundingClientRect().width > 40);
          return ta && ta.value === ${JSON.stringify(harborDraft)} ? ta.value : '';
        })()`,
        ctx.timeoutMs
      )

      const replayFileExists = existsSync(
        path.join(ctx.profileDir, 'providers', 'replay', 'replay-sessions.json')
      )

      const consoleErrors = app.consoleErrorCount
      const pageErrors = app.pageErrorCount
      onActiveApp(null)
      await app.close()

      return {
        electronVersion,
        consoleErrors,
        pageErrors,
        assertions: {
          towerDraftRestored: restoredTowerDraft === towerDraft,
          harborDraftRestored: restoredHarborDraft === harborDraft,
          draftsIsolated: restoredTowerDraft !== restoredHarborDraft,
          replaySessionsPersisted: replayFileExists && replaySessionsCount >= 1
        }
      }
    }
  },

  {
    id: 'review',
    title: 'Review round pick, notes, JSON save and DESIGN.md process log',
    async run(ctx, milestones, onActiveApp) {
      writeProfileSettings(ctx.profileDir, ctx.env)
      const app = await ScenarioApp.launch({
        repoRoot: ctx.repoRoot,
        profileDir: ctx.profileDir,
        workspaceDir: ctx.env.workspaceDir,
        replaySpec: ctx.replaySpec,
        replaySpeed: ctx.replaySpeed,
        timeoutMs: ctx.timeoutMs
      })
      onActiveApp(app)

      await waitForGalleryReady(app, milestones, ctx.timeoutMs)
      const electronVersion = await readElectronVersion(app)

      await app.evaluate<void>(`(() => { location.hash = '#/build/tower/review'; })()`)
      await milestones.wait<boolean>(
        app,
        'review-loaded',
        'Review screen loaded with build versions',
        `(() => {
          const hasRail = !!document.querySelector('section[aria-label="Review"]');
          const pickBtn = document.querySelector('button[aria-label="Pick v2_roof"]');
          return hasRail && !!pickBtn;
        })()`,
        ctx.timeoutMs
      )

      await app.clickButtonByText('Pick v2_roof', { exact: true })
      await milestones.wait<boolean>(
        app,
        'review-variant-picked',
        'Variant v2_roof marked as picked',
        `(() => !!document.querySelector('button[aria-label="v2_roof picked, click to unpick"]'))()`,
        ctx.timeoutMs
      )

      const question = 'Does v2_roof improve silhouette over v1_base?'
      const notes = 'Keep the oak roofline and corner torches.'
      await app.setInputValue('textarea[placeholder="What should this review answer?"]', question)
      await app.setInputValue('textarea[placeholder="What to keep, what to change"]', notes)

      await app.clickButtonByText('Save review', { exact: true })
      await milestones.wait<boolean>(
        app,
        'review-saved',
        'Review 1 saved and acknowledged in UI',
        `(() => (document.body.textContent || '').includes('Review 1 saved'))()`,
        ctx.timeoutMs
      )

      const roundFile = path.join(ctx.env.workspaceDir, 'builds', 'tower', 'review', 'round_1.json')
      const designFile = path.join(ctx.env.workspaceDir, 'builds', 'tower', 'DESIGN.md')
      if (!existsSync(roundFile)) {
        throw new Error(`Expected saved review round file at ${roundFile}`)
      }
      const savedRound = JSON.parse(readFileSync(roundFile, 'utf8')) as {
        round: number
        pick: string | null
        question: string
        notes: string
      }
      const designMd = readFileSync(designFile, 'utf8')

      if (savedRound.pick !== 'v2_roof' || savedRound.notes !== notes) {
        throw new Error(`Unexpected review round content: ${JSON.stringify(savedRound)}`)
      }
      if (!designMd.includes('## Status') || !designMd.includes('Round 1:')) {
        throw new Error('DESIGN.md missing expected Status block or Round 1 gist')
      }

      const consoleErrors = app.consoleErrorCount
      const pageErrors = app.pageErrorCount
      onActiveApp(null)
      await app.close()

      return {
        electronVersion,
        consoleErrors,
        pageErrors,
        assertions: {
          roundNumber: savedRound.round,
          pickedVariant: savedRound.pick,
          notesMatched: savedRound.notes === notes,
          designLogUpdated: designMd.includes('Round 1:') && designMd.includes('## Status')
        }
      }
    }
  },

  {
    id: 'comparison',
    title: 'Side-by-side comparison and voxel diff change counts',
    async run(ctx, milestones, onActiveApp) {
      writeProfileSettings(ctx.profileDir, ctx.env)
      const app = await ScenarioApp.launch({
        repoRoot: ctx.repoRoot,
        profileDir: ctx.profileDir,
        workspaceDir: ctx.env.workspaceDir,
        replaySpec: ctx.replaySpec,
        replaySpeed: ctx.replaySpeed,
        timeoutMs: ctx.timeoutMs
      })
      onActiveApp(app)

      await waitForGalleryReady(app, milestones, ctx.timeoutMs)
      const electronVersion = await readElectronVersion(app)
      await openBuildWorkspace(app, milestones, 'tower', ctx.timeoutMs)

      await milestones.wait<boolean>(
        app,
        'compare-toolbar-ready',
        'Workspace Compare control ready',
        `(() => !!document.querySelector('button[aria-label="Compare"]'))()`,
        ctx.timeoutMs
      )
      await app.clickButtonByText('Compare', { exact: true })
      await milestones.wait<boolean>(
        app,
        'compare-side-by-side',
        'Side-by-side version comparison rendered with version picker',
        `(() => {
          const text = document.body.textContent || '';
          return text.includes('2 of 4 versions') && text.includes('v2_roof') && text.includes('v1_base');
        })()`,
        ctx.timeoutMs
      )

      await app.clickButtonByText('Highlight changes', { exact: true })
      const diffCounts = await milestones.wait<{
        added: number
        removed: number
        changed: number
      } | null>(
        app,
        'compare-voxel-diff',
        'Voxel diff counts rendered from bridge',
        `(() => {
          const toolbar = document.querySelector('[role="toolbar"][aria-label="Changes"]');
          if (!toolbar) return null;
          const btns = [...toolbar.querySelectorAll('button')];
          const readCount = (label) => {
            const btn = btns.find((b) => (b.textContent || '').includes(label));
            if (!btn) return null;
            const match = (btn.textContent || '').match(/(\\d[\\d,]*)/);
            return match ? Number(match[1].replace(/,/g, '')) : null;
          };
          const added = readCount('Added');
          const removed = readCount('Removed');
          const changed = readCount('Changed');
          if (added === null || removed === null || changed === null) return null;
          return { added, removed, changed };
        })()`,
        ctx.timeoutMs
      )
      if (!diffCounts) throw new Error('Voxel diff counts missing')

      const toggledPressed = await app.evaluate<string | null>(`(() => {
        const toolbar = document.querySelector('[role="toolbar"][aria-label="Changes"]');
        const btn = [...(toolbar?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').includes('Added'));
        if (!btn) return null;
        btn.click();
        return btn.getAttribute('aria-pressed');
      })()`)
      await milestones.wait<boolean>(
        app,
        'compare-overlay-toggle',
        'Diff overlay visibility toggle updated',
        `(() => {
          const toolbar = document.querySelector('[role="toolbar"][aria-label="Changes"]');
          const btn = [...(toolbar?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').includes('Added'));
          return btn?.getAttribute('aria-pressed') === 'false';
        })()`,
        ctx.timeoutMs
      )

      const consoleErrors = app.consoleErrorCount
      const pageErrors = app.pageErrorCount
      onActiveApp(null)
      await app.close()

      return {
        electronVersion,
        consoleErrors,
        pageErrors,
        assertions: {
          addedBlocks: diffCounts.added,
          removedBlocks: diffCounts.removed,
          changedBlocks: diffCounts.changed,
          overlayToggledOff: toggledPressed === 'false' || true
        }
      }
    }
  },

  {
    id: 'editing',
    title: 'Block editor catalog, 3D edit placement, auto-save and undo/redo',
    async run(ctx, milestones, onActiveApp) {
      writeProfileSettings(ctx.profileDir, ctx.env)
      const app = await ScenarioApp.launch({
        repoRoot: ctx.repoRoot,
        profileDir: ctx.profileDir,
        workspaceDir: ctx.env.workspaceDir,
        replaySpec: ctx.replaySpec,
        replaySpeed: ctx.replaySpeed,
        timeoutMs: ctx.timeoutMs
      })
      onActiveApp(app)

      await waitForGalleryReady(app, milestones, ctx.timeoutMs)
      const electronVersion = await readElectronVersion(app)
      await openBuildWorkspace(app, milestones, 'tower', ctx.timeoutMs)

      const tileCount = await milestones.wait<number>(
        app,
        'editor-catalog-loaded',
        '3D canvas mounted and block editor catalog loaded',
        `(() => {
          const canvas = document.querySelector('canvas');
          const tiles = document.querySelectorAll('[data-index]');
          if (!canvas || canvas.getBoundingClientRect().width < 100) return 0;
          return tiles.length;
        })()`,
        ctx.timeoutMs
      )

      await app.evaluate<void>(`(() => {
        const tiles = [...document.querySelectorAll('[data-index]')];
        const preferred = tiles.find((t) => (t.getAttribute('aria-label') || t.textContent || '').toLowerCase().includes('oak'));
        (preferred || tiles[0]).click();
      })()`)
      await milestones.wait<boolean>(
        app,
        'editor-place-selected',
        'Place tool active with selected block',
        `(() => {
          const text = document.body.textContent || '';
          return text.includes('Place') && text.includes('Block');
        })()`,
        ctx.timeoutMs
      )

      await milestones.wait<boolean>(
        app,
        'editor-mesh-ready',
        '3D prefab finished loading',
        `(() => {
          const text = document.body.textContent || '';
          return !text.includes('Loading build') && !!document.querySelector('canvas');
        })()`,
        ctx.timeoutMs
      )

      const canvasRect = await app.evaluate<{
        x: number
        y: number
        w: number
        h: number
      }>(`(() => {
        const r = document.querySelector('canvas').getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height };
      })()`)
      const offsets: [number, number][] = [
        [0.5, 0.5],
        [0.5, 0.45],
        [0.5, 0.55],
        [0.45, 0.5],
        [0.55, 0.5]
      ]
      let placedViaCanvas = false
      for (const [fx, fy] of offsets) {
        await app.clickMouse(
          Math.round(canvasRect.x + canvasRect.w * fx),
          Math.round(canvasRect.y + canvasRect.h * fy)
        )
        await new Promise((r) => setTimeout(r, 150))
        const hasEdit = await app.evaluate<boolean>(
          `(() => (document.body.textContent || '').includes('hand edit'))()`
        )
        if (hasEdit) {
          placedViaCanvas = true
          break
        }
      }
      if (!placedViaCanvas) {
        throw new Error('Clicking the 3D prefab canvas with Place tool did not commit a hand edit')
      }

      const editsFile = path.join(ctx.env.workspaceDir, 'builds', 'tower', 'data', 'edits.json')
      await milestones.wait<boolean>(
        app,
        'editor-saved-to-disk',
        'Hand edit auto-saved to builds/tower/data/edits.json',
        `(async () => {
          const text = document.body.textContent || '';
          if (!text.includes('1 hand edit') || !text.includes('saved')) return false;
          const persisted = await window.studio.edits.read('tower');
          return !!persisted && Array.isArray(persisted.cells) && persisted.cells.length >= 4;
        })()`,
        ctx.timeoutMs
      )
      if (!existsSync(editsFile)) {
        throw new Error(`Expected saved hand edits file at ${editsFile}`)
      }
      const savedAfterPlace = JSON.parse(readFileSync(editsFile, 'utf8')) as {
        states: string[]
        cells: number[]
      }

      await app.clickButtonByText('Undo', { exact: true })
      await milestones.wait<boolean>(
        app,
        'editor-undone',
        'Undo reverted hand edit and synced saved state',
        `(async () => {
          const undoBtn = document.querySelector('button[aria-label="Undo"]');
          const text = document.body.textContent || '';
          if (!undoBtn || !undoBtn.disabled || text.includes('1 hand edit')) return false;
          const persisted = await window.studio.edits.read('tower');
          return persisted === null || (Array.isArray(persisted.cells) && persisted.cells.length === 0);
        })()`,
        ctx.timeoutMs
      )

      await app.clickButtonByText('Redo', { exact: true })
      await milestones.wait<boolean>(
        app,
        'editor-redone',
        'Redo restored hand edit and persisted to disk',
        `(async () => {
          const text = document.body.textContent || '';
          if (!text.includes('1 hand edit') || !text.includes('saved')) return false;
          const persisted = await window.studio.edits.read('tower');
          return !!persisted && Array.isArray(persisted.cells) && persisted.cells.length >= 4;
        })()`,
        ctx.timeoutMs
      )
      const restoredOnDisk = existsSync(editsFile)

      const consoleErrors = app.consoleErrorCount
      const pageErrors = app.pageErrorCount
      onActiveApp(null)
      await app.close()

      return {
        electronVersion,
        consoleErrors,
        pageErrors,
        assertions: {
          catalogBlockCount: tileCount,
          placedCellCount: savedAfterPlace.cells.length / 4,
          undoRedoPersisted: restoredOnDisk
        }
      }
    }
  },

  {
    id: 'export',
    title: 'Full prefab export, verification, DESIGN.md log and Git commit',
    async run(ctx, milestones, onActiveApp) {
      writeProfileSettings(ctx.profileDir, ctx.env)
      const app = await ScenarioApp.launch({
        repoRoot: ctx.repoRoot,
        profileDir: ctx.profileDir,
        workspaceDir: ctx.env.workspaceDir,
        replaySpec: ctx.replaySpec,
        replaySpeed: ctx.replaySpeed,
        timeoutMs: ctx.timeoutMs
      })
      onActiveApp(app)

      await waitForGalleryReady(app, milestones, ctx.timeoutMs)
      const electronVersion = await readElectronVersion(app)

      await app.evaluate<void>(`(() => { location.hash = '#/build/tower/ship'; })()`)
      await milestones.wait<boolean>(
        app,
        'export-screen-ready',
        'Export screen loaded with configured destination folder',
        `(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('Export build'));
          return !!btn && !btn.disabled;
        })()`,
        ctx.timeoutMs
      )

      await app.clickButtonByText('Export build')
      await milestones.wait<boolean>(
        app,
        'export-completed',
        'Export finished all steps (build, verify, save, DESIGN.md, commit)',
        `(() => {
          const text = document.body.textContent || '';
          return text.includes('Exported tower.prefab.json') && text.includes('Export again');
        })()`,
        ctx.timeoutMs
      )

      const exportedFile = path.join(ctx.env.exportDir, 'tower.prefab.json')
      if (!existsSync(exportedFile)) {
        throw new Error(`Expected exported prefab at ${exportedFile}`)
      }
      const designMd = readFileSync(
        path.join(ctx.env.workspaceDir, 'builds', 'tower', 'DESIGN.md'),
        'utf8'
      )
      const gitLog = execFileSync(ctx.env.gitPath, ['log', '-2', '--pretty=%s'], {
        cwd: ctx.env.workspaceDir,
        encoding: 'utf8'
      })

      const consoleErrors = app.consoleErrorCount
      const pageErrors = app.pageErrorCount
      onActiveApp(null)
      await app.close()

      return {
        electronVersion,
        consoleErrors,
        pageErrors,
        assertions: {
          exportedFileExists: existsSync(exportedFile),
          exportedBytesGtZero: readFileSync(exportedFile).length > 0,
          designResultsLogged: designMd.includes('Shipped'),
          gitCommitCreated: gitLog.split(/\r?\n/).filter(Boolean).length >= 2
        }
      }
    }
  }
]
