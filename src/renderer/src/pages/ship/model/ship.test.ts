import { describe, expect, it, vi } from 'vitest'
import type { Job } from '@shared/api'
import { defaultExportFormat, supportedExportFormats } from '@shared/hytale'
import {
  destinationSummary,
  exportResultsRows,
  lintText,
  resolvePickerDestination,
  verifyExportResult,
  waitForJob
} from './ship'

const jobsMock = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  let jobs: Job[] = []
  return {
    setJobs(next: Job[]): void {
      jobs = next
      for (const fn of [...listeners]) fn()
    },
    listenerCount: () => listeners.size,
    store: {
      getState: () => ({ jobs }),
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
    }
  }
})
vi.mock('@/entities/job/model/jobs', () => ({ useJobs: jobsMock.store }))

describe('ship', () => {
  it('returns Hytale export formats with .prefab.json default', () => {
    expect(supportedExportFormats()).toEqual(['prefab.json', 'lpf'])
    expect(defaultExportFormat()).toBe('prefab.json')
  })

  it('says lint in words, leaving out info counts and disabled rules', () => {
    expect(lintText(undefined)).toBe('not run')
    expect(lintText({ palette: 4 })).toBe('clean')
    expect(lintText({ palette: 4, filler_broken: 1 })).toBe('broken multi-blocks 1')
    expect(lintText({ support: 3, palette: 1 })).toBe('missing support 3')
    expect(lintText({ support: 3, dark: 2, palette: 1 }, { support: false })).toBe('dark 2')
    expect(lintText({ support: 3, dark: 2 }, { support: false, dark: false })).toBe('clean')
  })

  it('resolves World Save, Asset Pack, and Custom folder destinations cleanly', () => {
    const worldDest = resolvePickerDestination({
      mode: 'world',
      worldPath: 'D:\\Games\\Hytale\\UserData\\Saves\\Orbis',
      modsDir: '',
      packName: '',
      folderDir: ''
    })
    expect(worldDest).toEqual({
      mode: 'world',
      worldPath: 'D:\\Games\\Hytale\\UserData\\Saves\\Orbis'
    })
    expect(destinationSummary(worldDest)).toBe('D:\\Games\\Hytale\\UserData\\Saves\\Orbis\\prefabs')

    const packDest = resolvePickerDestination(
      {
        mode: 'asset-pack',
        worldPath: '',
        modsDir: '',
        packName: 'MyPrefabs',
        folderDir: ''
      },
      'D:\\Games\\Hytale\\UserData\\Mods'
    )
    expect(packDest).toEqual({
      mode: 'asset-pack',
      modsDir: 'D:\\Games\\Hytale\\UserData\\Mods',
      packName: 'MyPrefabs'
    })
    expect(destinationSummary(packDest)).toBe(
      'D:\\Games\\Hytale\\UserData\\Mods\\MyPrefabs\\Server\\Prefabs'
    )

    const folderDest = resolvePickerDestination(
      {
        mode: 'folder',
        worldPath: '',
        modsDir: '',
        packName: '',
        folderDir: ''
      },
      '',
      'C:\\Users\\me\\prefabs'
    )
    expect(folderDest).toEqual({ mode: 'folder', dir: 'C:\\Users\\me\\prefabs' })
  })

  it('builds DESIGN.md export summary rows for Hytale prefabs', () => {
    const rows = exportResultsRows({
      file: 'builds/tower/out/tower.prefab.json',
      format: 'prefab.json',
      shape: [32, 48, 32],
      paste: [-10, 64, 20],
      lintSummary: 'clean',
      verifySummary: 'bill and shape match',
      exportedTo: 'D:/Games/Hytale/UserData/Saves/Orbis/prefabs/Tower/tower.prefab.json'
    })
    expect(rows).toEqual([
      ['File', 'builds/tower/out/tower.prefab.json'],
      ['Format', '.prefab.json (Prefab JSON)'],
      ['Shape', '32 × 48 × 32'],
      ['Paste at', '-10, 64, 20'],
      ['Lint', 'clean'],
      ['Verify', 'bill and shape match'],
      ['Exported to', 'D:/Games/Hytale/UserData/Saves/Orbis/prefabs/Tower/tower.prefab.json']
    ])
  })

  it('verifies staged exports with exact shape or tight bounds inside padded canvas', () => {
    const exact = verifyExportResult({
      reloadedBlocks: 120,
      builtBlocks: 120,
      reloadedShape: [10, 12, 10],
      builtShape: [10, 12, 10]
    })
    expect(exact.ok).toBe(true)
    expect(exact.designSummary).toBe('bill and shape match')

    // Tight sparse reload (100x38x52) inside padded canvas (100x44x52) with identical block count
    const padded = verifyExportResult({
      reloadedBlocks: 17248,
      builtBlocks: 17248,
      reloadedShape: [100, 38, 52],
      builtShape: [100, 44, 52]
    })
    expect(padded.ok).toBe(true)
    expect(padded.summary).toContain('100×38×52')
    expect(padded.summary).toContain('100×44×52')

    const countMismatch = verifyExportResult({
      reloadedBlocks: 100,
      builtBlocks: 120,
      reloadedShape: [10, 12, 10],
      builtShape: [10, 12, 10]
    })
    expect(countMismatch.ok).toBe(false)
    expect(countMismatch.summary).not.toBe(countMismatch.detail)

    const outOfBounds = verifyExportResult({
      reloadedBlocks: 120,
      builtBlocks: 120,
      reloadedShape: [10, 20, 10],
      builtShape: [10, 12, 10]
    })
    expect(outOfBounds.ok).toBe(false)
  })

  it('waitForJob resolves on completion, abort, and eviction without leaking listeners', async () => {
    const baseJob = (id: number, state: Job['state']): Job => ({
      id,
      spec: { part: 'full', build: 'tower' },
      state,
      started: Date.now(),
      log: [],
      events: []
    })

    jobsMock.setJobs([baseJob(1, 'running')])
    const donePromise = waitForJob(1)
    expect(jobsMock.listenerCount()).toBe(1)
    jobsMock.setJobs([baseJob(1, 'done')])
    await expect(donePromise).resolves.toMatchObject({ id: 1, state: 'done' })
    expect(jobsMock.listenerCount()).toBe(0)

    const ac = new AbortController()
    jobsMock.setJobs([baseJob(2, 'running')])
    const abortedPromise = waitForJob(2, ac.signal)
    expect(jobsMock.listenerCount()).toBe(1)
    ac.abort()
    await expect(abortedPromise).resolves.toBeNull()
    expect(jobsMock.listenerCount()).toBe(0)

    jobsMock.setJobs([baseJob(3, 'running')])
    const evictedPromise = waitForJob(3)
    jobsMock.setJobs([])
    await expect(evictedPromise).resolves.toBeNull()
    expect(jobsMock.listenerCount()).toBe(0)
  })
})
