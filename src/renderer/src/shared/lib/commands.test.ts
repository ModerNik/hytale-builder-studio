import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  COMMAND_IDS,
  dispatchCommandKey,
  executeCommand,
  getCommand,
  getHelpCommands,
  getPaletteCommands,
  registerCommand,
  type CommandContext
} from './commands'
import type { KeyLike } from './keys'

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  code: '',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods
})

class MockElement {
  constructor(
    private readonly editable: boolean,
    private readonly modal: boolean
  ) {}
  matches(): boolean {
    return this.editable
  }
  closest(): object | null {
    return this.modal ? {} : null
  }
}

describe('unified command registry', () => {
  const offs: (() => void)[] = []
  afterEach(() => {
    offs.splice(0).forEach((off) => off())
    vi.unstubAllGlobals()
  })

  it('executes the same handler identically across shortcut, palette, menu, and button', () => {
    const calls: CommandContext['source'][] = []
    offs.push(
      registerCommand({
        id: COMMAND_IDS.workspaceCompare,
        label: 'Compare side by side',
        category: 'Workspace',
        scope: 'workspace',
        keys: '2',
        keywords: ['diff', 'versions'],
        run: (ctx) => calls.push(ctx.source)
      })
    )

    expect(dispatchCommandKey(key('2'))).toBe(true)
    expect(executeCommand(COMMAND_IDS.workspaceCompare, 'palette')).toBe(true)
    expect(executeCommand(COMMAND_IDS.workspaceCompare, 'menu')).toBe(true)
    expect(executeCommand(COMMAND_IDS.workspaceCompare, 'button')).toBe(true)
    expect(calls).toEqual(['shortcut', 'palette', 'menu', 'button'])
  })

  it('shadows older registrations of the same command ID without duplicating palette or help rows', () => {
    const shellRender = vi.fn()
    const workspaceRender = vi.fn()
    offs.push(
      registerCommand({
        id: COMMAND_IDS.buildRender,
        label: 'Render & export images',
        category: 'Build',
        scope: 'build',
        keys: 'Ctrl+Shift+E',
        run: shellRender
      })
    )
    const offWorkspace = registerCommand({
      id: COMMAND_IDS.buildRender,
      label: 'Render & export images',
      category: 'Build',
      scope: 'workspace',
      keys: 'Ctrl+Shift+E',
      run: workspaceRender
    })

    expect(getPaletteCommands().filter((c) => c.id === COMMAND_IDS.buildRender)).toHaveLength(1)
    expect(getHelpCommands().filter((c) => c.id === COMMAND_IDS.buildRender)).toHaveLength(1)

    expect(dispatchCommandKey(key('e', { ctrlKey: true, shiftKey: true }))).toBe(true)
    expect(executeCommand(COMMAND_IDS.buildRender, 'palette')).toBe(true)
    expect(workspaceRender).toHaveBeenCalledTimes(2)
    expect(shellRender).not.toHaveBeenCalled()

    offWorkspace()
    expect(executeCommand(COMMAND_IDS.buildRender, 'menu')).toBe(true)
    expect(shellRender).toHaveBeenCalledOnce()
  })

  it('distinguishes context predicates (when) from availability predicates (enabled)', () => {
    let hasPart = false
    let inWorkspace = true
    const focusRun = vi.fn()
    offs.push(
      registerCommand({
        id: COMMAND_IDS.workspaceFocusPart,
        label: 'Focus selected part',
        category: 'Workspace',
        scope: 'workspace',
        keys: 'F',
        when: () => inWorkspace,
        enabled: () => hasPart,
        run: focusRun
      })
    )

    // Active context, disabled predicate: visible in palette & help as disabled, does not run.
    expect(getCommand(COMMAND_IDS.workspaceFocusPart)?.enabled).toBe(false)
    expect(getPaletteCommands().find((c) => c.id === COMMAND_IDS.workspaceFocusPart)?.enabled).toBe(
      false
    )
    expect(getHelpCommands().find((c) => c.id === COMMAND_IDS.workspaceFocusPart)?.enabled).toBe(
      false
    )
    expect(dispatchCommandKey(key('f'))).toBe(false)
    expect(executeCommand(COMMAND_IDS.workspaceFocusPart, 'palette')).toBe(false)
    expect(focusRun).not.toHaveBeenCalled()

    // Enabled predicate becomes true: runs via shortcut and palette.
    hasPart = true
    expect(dispatchCommandKey(key('f'))).toBe(true)
    expect(executeCommand(COMMAND_IDS.workspaceFocusPart, 'palette')).toBe(true)
    expect(focusRun).toHaveBeenCalledTimes(2)

    // Out of context: hidden from palette & help, does not fire.
    inWorkspace = false
    expect(getCommand(COMMAND_IDS.workspaceFocusPart)).toBeNull()
    expect(dispatchCommandKey(key('f'))).toBe(false)
  })

  it('prevents a disabled contextual override from falling through to a shadowed base command', () => {
    const baseLatest = vi.fn()
    const workspaceLatest = vi.fn()
    offs.push(
      registerCommand({
        id: COMMAND_IDS.buildLatestRender,
        label: 'Open latest render',
        category: 'Build',
        scope: 'build',
        keys: 'Ctrl+Shift+L',
        enabled: () => true,
        run: baseLatest
      }),
      registerCommand({
        id: COMMAND_IDS.buildLatestRender,
        label: 'Open latest render',
        category: 'Build',
        scope: 'workspace',
        keys: 'Ctrl+Shift+L',
        enabled: () => false,
        run: workspaceLatest
      })
    )

    expect(dispatchCommandKey(key('l', { ctrlKey: true, shiftKey: true }))).toBe(false)
    expect(executeCommand(COMMAND_IDS.buildLatestRender, 'menu')).toBe(false)
    expect(baseLatest).not.toHaveBeenCalled()
    expect(workspaceLatest).not.toHaveBeenCalled()
  })

  it('blocks non-modal commands inside aria-modal dialogs while allowing inModals commands', () => {
    vi.stubGlobal('Element', MockElement)
    const modalTarget = new MockElement(false, true)
    const openPalette = vi.fn()
    const openApprovals = vi.fn()
    const focusPart = vi.fn()
    offs.push(
      registerCommand({
        id: COMMAND_IDS.appPalette,
        label: 'Search builds and commands',
        category: 'App',
        keys: 'Ctrl+K',
        inModals: true,
        palette: false,
        run: openPalette
      }),
      registerCommand({
        id: COMMAND_IDS.agentOpenApprovals,
        label: 'Review pending approvals',
        category: 'Agent',
        keys: 'Ctrl+Shift+A',
        run: openApprovals
      }),
      registerCommand({
        id: COMMAND_IDS.workspaceFocusPart,
        label: 'Focus selected part',
        category: 'Workspace',
        keys: 'F',
        run: focusPart
      })
    )

    expect(dispatchCommandKey({ ...key('f'), target: modalTarget as never })).toBe(false)
    expect(
      dispatchCommandKey({
        ...key('a', { ctrlKey: true, shiftKey: true }),
        target: modalTarget as never
      })
    ).toBe(false)
    expect(
      dispatchCommandKey({ ...key('k', { ctrlKey: true }), target: modalTarget as never })
    ).toBe(true)
    expect(focusPart).not.toHaveBeenCalled()
    expect(openApprovals).not.toHaveBeenCalled()
    expect(openPalette).toHaveBeenCalledOnce()
  })

  it('respects editable text input focus for plain keys, chords, and inFields opt-outs', () => {
    vi.stubGlobal('Element', MockElement)
    const inputTarget = new MockElement(true, false)
    const focusPart = vi.fn()
    const undo = vi.fn()
    const approvals = vi.fn()
    const saveLog = vi.fn()
    offs.push(
      registerCommand({
        id: COMMAND_IDS.workspaceFocusPart,
        label: 'Focus selected part',
        category: 'Workspace',
        keys: 'F',
        run: focusPart
      }),
      registerCommand({
        id: COMMAND_IDS.editorUndo,
        label: 'Undo hand edit',
        category: 'Editor',
        keys: 'Ctrl+Z',
        inFields: false,
        run: undo
      }),
      registerCommand({
        id: COMMAND_IDS.agentOpenApprovals,
        label: 'Review pending approvals',
        category: 'Agent',
        keys: 'Ctrl+Shift+A',
        run: approvals
      }),
      registerCommand({
        id: COMMAND_IDS.logSave,
        label: 'Save design log',
        category: 'Design log',
        keys: 'Ctrl+S',
        inFields: true,
        run: saveLog
      })
    )

    // Plain key is ignored inside text input
    expect(dispatchCommandKey({ ...key('f'), target: inputTarget as never })).toBe(false)
    // Chord with inFields: false is ignored inside text input
    expect(
      dispatchCommandKey({ ...key('z', { ctrlKey: true }), target: inputTarget as never })
    ).toBe(false)
    // Standard chords and explicit inFields: true fire inside text input
    expect(
      dispatchCommandKey({
        ...key('a', { ctrlKey: true, shiftKey: true }),
        target: inputTarget as never
      })
    ).toBe(true)
    expect(
      dispatchCommandKey({ ...key('s', { ctrlKey: true }), target: inputTarget as never })
    ).toBe(true)
    expect(focusPart).not.toHaveBeenCalled()
    expect(undo).not.toHaveBeenCalled()
    expect(approvals).toHaveBeenCalledOnce()
    expect(saveLog).toHaveBeenCalledOnce()
  })

  it('supports alternate keybindings (altKeys) without duplicating help entries', () => {
    const redo = vi.fn()
    offs.push(
      registerCommand({
        id: COMMAND_IDS.editorRedo,
        label: 'Redo hand edit',
        category: 'Editor',
        keys: 'Ctrl+Y',
        altKeys: ['Ctrl+Shift+Z'],
        run: redo
      })
    )

    expect(getHelpCommands().filter((c) => c.id === COMMAND_IDS.editorRedo)).toHaveLength(1)
    expect(dispatchCommandKey(key('y', { ctrlKey: true }))).toBe(true)
    expect(dispatchCommandKey(key('z', { ctrlKey: true, shiftKey: true }))).toBe(true)
    expect(redo).toHaveBeenCalledTimes(2)
  })
})
