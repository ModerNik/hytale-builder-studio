import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReviewService } from '../../services/review-service'
import type { McpDeps } from '../studio-tool'
import { briefTools } from './brief'

const MD = `# Tower

## Status
Round 3 approved. Next: crown.

## 1. Brief (2026-09-01)

A prison tower.

## 2. References

- ref

## Process log

### Round 2
x
`

let repo: string
let file: string
const ready = vi.fn(async () => {})
const deps = {
  build: { ready, design: new ReviewService({ workspace: () => repo }) }
} as unknown as McpDeps
const write = (build: string, brief: string): Promise<unknown> =>
  briefTools[0].run(deps, { build, brief })
const asks = (): Promise<boolean> => {
  const { requiresApproval } = briefTools[0]
  if (typeof requiresApproval !== 'function') throw new Error('write_brief decides per call')
  return requiresApproval(deps, { build: 'tower', brief: 'x' })
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'bs-brief-'))
  mkdirSync(join(repo, 'builds/tower'), { recursive: true })
  file = join(repo, 'builds/tower/DESIGN.md')
  ready.mockReset()
})
afterEach(() => rmSync(repo, { recursive: true, force: true }))

describe('write_brief', () => {
  it('starts DESIGN.md, then replaces the brief', async () => {
    await write('tower', 'A tower.')
    expect(readFileSync(file, 'utf8')).toMatch(
      /^# tower\n\n## 1\. Brief \(\d{4}-\d\d-\d\d\)\n\nA tower\.\n/
    )
    await write('tower', 'A taller tower.\n\n### Roof\n\nCopper.')
    const md = readFileSync(file, 'utf8')
    expect(md).toContain('A taller tower.\n\n### Roof\n\nCopper.\n')
    expect(md).not.toContain('A tower.')
    expect(ready).toHaveBeenCalledWith('browse')
  })

  it('keeps Status and the later sections', async () => {
    writeFileSync(file, MD)
    await write('tower', 'A taller tower.')
    const md = readFileSync(file, 'utf8')
    expect(md.slice(0, md.indexOf('## 1.'))).toBe(MD.slice(0, MD.indexOf('## 1.')))
    expect(md.slice(md.indexOf('## 2.')).trimEnd()).toBe(MD.slice(MD.indexOf('## 2.')).trimEnd())
    expect(md).not.toContain('A prison tower.')
  })

  it.each(['# Tower', 'A tower.\n\n## Roof\n\nCopper.', '    ## Status\nmine'])(
    'rejects a heading that would end the section: %j',
    async (brief) => {
      writeFileSync(file, MD)
      await expect(write('tower', brief)).rejects.toThrow('use ### or lower')
      expect(readFileSync(file, 'utf8')).toBe(MD)
    }
  )

  it('needs approval only when it replaces a brief', async () => {
    expect(await asks()).toBe(false)
    writeFileSync(
      file,
      '# Tower\n\n## Status\nNew.\n\n## 1. Brief (2026-09-01)\n\n## 2. References\n'
    )
    expect(await asks()).toBe(false)
    writeFileSync(file, MD)
    expect(await asks()).toBe(true)
  })

  it('rejects an empty brief, an unknown build and a busy workspace', async () => {
    await expect(write('tower', ' \n ')).rejects.toThrow('empty')
    await expect(write('nope', 'A tower.')).rejects.toThrow('no build nope')
    ready.mockRejectedValueOnce(new Error('busy'))
    await expect(write('tower', 'A tower.')).rejects.toThrow('busy')
  })
})
