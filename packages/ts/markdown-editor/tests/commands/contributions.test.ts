/**
 * `toCommandContributions`: how a command becomes a palette entry, and what
 * running the entry does with and without a mounted view.
 */

import assert from 'node:assert/strict'
import { describe, expect, test } from 'vitest'
import type { EditorView } from '@codemirror/view'
import type { EditorCommand } from '../../src/index.ts'
import { editorCore, helpers } from '../setup-dom.ts'

const { allCommands, defineEditorPlugin, toCommandContributions } = editorCore
const { makeState, makeStateWithPlugins } = helpers
const { EditorView: View } = await import('@codemirror/view')

describe('toCommandContributions', () => {
  test('maps id, label, icon and keybinding, one entry per command in order', () => {
    const commands: EditorCommand[] = [
      {
        id: 'host.stamp',
        label: 'Insert stamp',
        icon: 'i-lucide-stamp',
        keybinding: 'mod+shift+s',
        group: 'insert',
        run: () => true,
      },
      { id: 'host.plain', label: 'Plain', group: 'editor', run: () => true },
    ]
    // toStrictEqual, so an absent icon or chord has to be a missing key.
    expect(toCommandContributions(commands, () => null)).toStrictEqual([
      {
        id: 'host.stamp',
        title: 'Insert stamp',
        icon: 'i-lucide-stamp',
        keybinding: 'mod+shift+s',
        run: expect.any(Function),
      },
      { id: 'host.plain', title: 'Plain', run: expect.any(Function) },
    ])
  })

  test('covers the whole built-in catalogue', () => {
    const commands = allCommands(makeState('x'))
    const entries = toCommandContributions(commands, () => null)
    expect(entries.map((entry) => entry.id)).toEqual(commands.map((command) => command.id))
    expect(entries.find((entry) => entry.id === 'format.bold')).toMatchObject({
      title: 'Bold',
      icon: 'i-lucide-bold',
      keybinding: 'mod+b',
    })
  })

  /** A command that only records the views it ran on; it has no guard of its own. */
  function probe() {
    const ran: EditorView[] = []
    const command: EditorCommand = {
      id: 'host.probe',
      label: 'Probe',
      group: 'editor',
      run: (view) => {
        ran.push(view)
        return true
      },
    }
    return { ran, command, plugin: defineEditorPlugin({ id: 'host.probe', commands: [command] }) }
  }

  test('run does nothing while getView returns null, and acts once a view is mounted', () => {
    const { ran, command, plugin } = probe()
    let mounted: EditorView | null = null
    const [entry] = toCommandContributions([command], () => mounted)
    assert.ok(entry)

    expect(entry.run()).toBeUndefined()
    expect(ran).toEqual([])

    const view = new View({ state: makeStateWithPlugins('x', [plugin]) })
    mounted = view
    entry.run()
    expect(ran).toHaveLength(1)
    expect(ran[0]).toBe(view)
    view.destroy()
  })

  test('run goes through runCommand, which skips a disabled command', () => {
    const { ran, command, plugin } = probe()
    const state = makeStateWithPlugins('x', [plugin], { overrides: { readOnly: true } })
    const view = new View({ state })
    const [entry] = toCommandContributions([command], () => view)
    assert.ok(entry)
    entry.run()
    expect(ran).toEqual([])
    view.destroy()
  })

  test('run edits the mounted view', () => {
    const state = makeState('word', { selection: { anchor: 0, head: 4 } })
    const view = new View({ state })
    const entries = toCommandContributions(allCommands(state), () => view)
    entries.find((entry) => entry.id === 'format.bold')?.run()
    expect(view.state.doc.toString()).toBe('**word**')
    view.destroy()
  })
})
