import { describe, expect, it } from 'vitest'
import { targetInstruction } from './ask-queue'

describe('targetInstruction', () => {
  it('guides agents to embed single-view renders inline instead of contact sheets', () => {
    const text = targetInstruction('end')
    expect(text).toContain('builds/end')
    expect(text).toContain('builds/end/out/<run>/iso_se.png')
    expect(text).toContain('sheet.png')
    expect(text).toContain('render.compare')
    expect(text).toContain('show_sheet')
    expect(text).not.toContain('targets Hytale')
  })

  it('includes the target Hytale patchline when provided', () => {
    expect(targetInstruction('end', 'release')).toContain('Hytale (release patchline)')
  })
})
