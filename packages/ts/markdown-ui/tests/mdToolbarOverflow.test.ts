/**
 * The pure halves of `MdToolbar`'s overflow: prefix fitting under a width
 * budget, and projection of collapsed groups + `more-actions` ids into
 * ellipsis-menu rows.
 */

import { describe, expect, test } from 'vitest'
import type { CommandState, EditorCommand } from '@osdlc/markdown-editor'
import type { MdToolbarGroup } from '../app/utils/mdToolbarLayout'
import { mdOverflowMenuGroups, mdVisibleGroupCount } from '../app/utils/mdToolbarOverflow'

const cmd = (id: string, group: EditorCommand['group'], keybinding?: string): EditorCommand => ({
  id,
  label: id,
  group,
  run: () => true,
  ...(keybinding === undefined ? {} : { keybinding }),
})

const COMMANDS: EditorCommand[] = [
  cmd('format.bold', 'format', 'mod+b'),
  cmd('heading.1', 'heading'),
  cmd('heading.2', 'heading'),
  cmd('insert.table', 'insert'),
  cmd('editor.save', 'editor', 'mod+s'),
]
const STATES: Record<string, CommandState> = {
  'format.bold': { active: true, enabled: true },
  'heading.1': { active: false, enabled: true },
  'heading.2': { active: false, enabled: false },
  'insert.table': { active: false, enabled: true },
  'editor.save': { active: false, enabled: true },
}
const hint = (keybinding: string | undefined): string | null =>
  keybinding === undefined ? null : keybinding.toUpperCase()

describe('mdVisibleGroupCount', () => {
  const widths = [100, 80, 60]

  test('everything fits: no ellipsis space needed', () => {
    // 240 content + 2 gaps of 6 = 252
    expect(mdVisibleGroupCount(widths, 252, 6, 34)).toBe(3)
  })

  test('trigger always rendered: groups alone fit, groups + trigger do not', () => {
    // more-actions ids keep the ellipsis on screen, so the all-fit budget is
    // 252 + 6 + 34 = 292. At 280 the last group must collapse to make room:
    // 34+6+100=140, +6+80=226, +6+60=292 > 280.
    expect(mdVisibleGroupCount(widths, 280, 6, 34, true)).toBe(2)
    expect(mdVisibleGroupCount(widths, 291, 6, 34, true)).toBe(2)
    expect(mdVisibleGroupCount(widths, 292, 6, 34, true)).toBe(3)
  })

  test('no more-actions ids: the same band keeps every group', () => {
    expect(mdVisibleGroupCount(widths, 280, 6, 34)).toBe(3)
    expect(mdVisibleGroupCount(widths, 280, 6, 34, false)).toBe(3)
  })

  test('trigger always rendered, no groups: zero', () => {
    expect(mdVisibleGroupCount([], 500, 6, 34, true)).toBe(0)
  })

  test('one short of fitting: reserves ellipsis room, drops trailing groups', () => {
    // Full is 252 > 250; with 34 reserved: 34+6+100=140, +6+80=226, +6+60=292 > 250.
    expect(mdVisibleGroupCount(widths, 250, 6, 34)).toBe(2)
  })

  test('too narrow for any group: zero visible, ellipsis only', () => {
    expect(mdVisibleGroupCount(widths, 90, 6, 34)).toBe(0)
  })

  test('no groups: zero', () => {
    expect(mdVisibleGroupCount([], 500, 6, 34)).toBe(0)
  })

  test('unmeasured (infinite budget): all visible', () => {
    expect(mdVisibleGroupCount(widths, Number.POSITIVE_INFINITY, 6, 34)).toBe(3)
  })
})

describe('mdOverflowMenuGroups', () => {
  test('more-actions ids alone form the last group, hints and disabling carried', () => {
    const groups = mdOverflowMenuGroups([], ['editor.save'], COMMANDS, STATES, hint)
    expect(groups).toEqual([
      {
        items: [
          { key: 'editor.save', label: 'editor.save', disabled: false, trailingHint: 'MOD+S' },
        ],
      },
    ])
  })

  test('collapsed groups flatten: commands, heading ids, insert-group commands', () => {
    const collapsed: MdToolbarGroup[] = [
      { id: 'format', items: [{ kind: 'command', id: 'format.bold' }] },
      {
        id: 'rest',
        items: [{ kind: 'heading-menu', ids: ['heading.1', 'heading.2'] }, { kind: 'insert-menu' }],
      },
    ]
    const groups = mdOverflowMenuGroups(collapsed, [], COMMANDS, STATES, hint)
    expect(groups.map((group) => group.items.map((item) => item.key))).toEqual([
      ['format.bold'],
      ['heading.1', 'heading.2', 'insert.table'],
    ])
    // Disabled state survives the projection.
    expect(groups[1]?.items[1]?.disabled).toBe(true)
  })

  test('ids missing from the catalogue are skipped, empty groups vanish', () => {
    const collapsed: MdToolbarGroup[] = [
      { id: 'ghost', items: [{ kind: 'command', id: 'not.there' }] },
    ]
    expect(mdOverflowMenuGroups(collapsed, ['also.missing'], COMMANDS, STATES, hint)).toEqual([])
  })
})
