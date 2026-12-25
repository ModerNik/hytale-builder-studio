import { describe, expect, it } from 'vitest'
import { COMMAND_IDS, editorToolCommandId, panelCommandId } from '@/shared/lib/commands'
import {
  computeAllConflicts,
  findShortcutConflicts,
  resolveConfigurableCommands,
  scopesOverlap
} from './catalog'

describe('configurable shortcuts catalog and scope conflict detection', () => {
  it('has zero conflicts in the default keymap', () => {
    const resolved = resolveConfigurableCommands({})
    expect(computeAllConflicts(resolved).size).toBe(0)
  })

  it('distinguishes overlapping scopes from screen-disjoint scopes', () => {
    expect(scopesOverlap('global', 'workspace')).toBe(true)
    expect(scopesOverlap('build', 'design-log')).toBe(true)
    expect(scopesOverlap('workspace', 'editor')).toBe(true)
    expect(scopesOverlap('workspace', 'viewer')).toBe(true)
    expect(scopesOverlap('review', 'workspace')).toBe(false)
    expect(scopesOverlap('site', 'review')).toBe(false)
    expect(scopesOverlap('design-log', 'workspace')).toBe(false)
    expect(scopesOverlap('design-log', 'editor')).toBe(false)
    expect(scopesOverlap('design-log', 'viewer')).toBe(false)
  })

  it('detects conflicts across overlapping scopes and ignores disjoint screens', () => {
    // Rebinding design-log Save to Shift+I does NOT conflict with workspace Isolate parts (Shift+I)
    const noConflict = resolveConfigurableCommands({ [COMMAND_IDS.logSave]: 'Shift+I' })
    expect(findShortcutConflicts(noConflict, COMMAND_IDS.logSave, 'Shift+I')).toEqual([])

    // Rebinding workspace Isolate parts to S DOES conflict with editor Select tool (S)
    const workspaceVsEditor = resolveConfigurableCommands({
      [COMMAND_IDS.workspaceIsolatePart]: 'S'
    })
    expect(
      findShortcutConflicts(workspaceVsEditor, COMMAND_IDS.workspaceIsolatePart, 'S').map(
        (c) => c.commandId
      )
    ).toEqual([editorToolCommandId('select')])

    // Rebinding build-scoped Chat toggle to Ctrl+I conflicts with Editor, Review, and Site panels
    const chatToCtrlI = resolveConfigurableCommands({
      [panelCommandId('assistant')]: 'Ctrl+I'
    })
    const panelConflicts = findShortcutConflicts(
      chatToCtrlI,
      panelCommandId('assistant'),
      'Ctrl+I'
    ).map((c) => c.commandId)
    expect(panelConflicts).toContain(panelCommandId('editor'))
    expect(panelConflicts).toContain(panelCommandId('review'))
    expect(panelConflicts).toContain(panelCommandId('site-inspector'))

    // Rebinding global Settings to Shift+I conflicts with workspace Isolate parts
    const globalVsWorkspace = resolveConfigurableCommands({ [COMMAND_IDS.appSettings]: 'Shift+I' })
    expect(
      findShortcutConflicts(globalVsWorkspace, COMMAND_IDS.appSettings, 'Shift+I').map(
        (c) => c.commandId
      )
    ).toEqual([COMMAND_IDS.workspaceIsolatePart])
  })

  it('detects conflicts against default altKeys and resolves them when unbound or overridden', () => {
    // Binding editor.undo to Ctrl+Shift+Z conflicts with editor.redo's altKey Ctrl+Shift+Z
    const altConflict = resolveConfigurableCommands({
      [COMMAND_IDS.editorUndo]: 'Ctrl+Shift+Z'
    })
    expect(
      findShortcutConflicts(altConflict, COMMAND_IDS.editorUndo, 'Ctrl+Shift+Z')
    ).toMatchObject([{ commandId: COMMAND_IDS.editorRedo, isAlt: true }])

    // Unbinding editor.redo resolves the conflict
    const resolved = resolveConfigurableCommands({
      [COMMAND_IDS.editorUndo]: 'Ctrl+Shift+Z',
      [COMMAND_IDS.editorRedo]: null
    })
    expect(findShortcutConflicts(resolved, COMMAND_IDS.editorUndo, 'Ctrl+Shift+Z')).toEqual([])
  })
})
