/**
 * The pane commands the frame registers, and what each one drives.
 *
 * Every named region needs a chord: a collapsed pane with no keybinding is
 * reachable only through the titlebar's ◫ menu, which a user has to know is
 * there.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { effectScope, ref } from 'vue'
import { createPaneGroup } from '@osdlc/panes-vue'

const globals = globalThis as Record<string, unknown>

interface Command {
  id: string
  title: string
  keybinding: string
  run: () => void
}

// One registry for the file: the composable pushes its set into the platform
// registry at most once per session (module flag), which is the behaviour a
// per-test registry would hide rather than exercise.
const commands: Command[] = []

beforeEach(() => {
  globals.usePlatform = () => ({ commands })
})

afterEach(() => {
  delete globals.usePlatform
})

/** The controller calls a command made, as `[verb, paneId]` pairs. */
function harness() {
  const calls: Array<[string, string]> = []
  const controller = ref({
    state: { scope: {}, secondary: {}, main: {}, aux: {} },
    toggle: (id: string) => void calls.push(['toggle', id]),
    focus: (id: string) => void calls.push(['focus', id]),
  })
  return { calls, controller }
}

describe('usePaneCommands', () => {
  test('every named region has a chord, and each drives the live controller', async () => {
    const { usePaneCommands } = await import('../app/composables/usePaneCommands')
    const { calls, controller } = harness()
    const scope = effectScope()
    scope.run(() => usePaneCommands(controller as never))

    expect(commands.map((c) => [c.id, c.keybinding])).toEqual([
      ['shell.togglePane.secondary', 'mod+1'],
      ['shell.focusPane.main', 'mod+2'],
      ['shell.togglePane.aux', 'mod+3'],
      ['shell.togglePane.scope', 'mod+4'],
    ])

    for (const command of commands) command.run()
    expect(calls).toEqual([
      ['toggle', 'secondary'],
      ['focus', 'main'],
      ['toggle', 'aux'],
      ['toggle', 'scope'],
    ])
    scope.stop()
  })

  test('a command with no group mounted is inert rather than an error', async () => {
    const { usePaneCommands } = await import('../app/composables/usePaneCommands')
    const scope = effectScope()
    scope.run(() => usePaneCommands(ref(null)))
    scope.stop()

    const scopeCommand = commands.find((c) => c.id === 'shell.togglePane.scope')!
    expect(() => scopeCommand.run()).not.toThrow()
  })

  test('a toggle naming a region the group does not have leaves focus where it was', async () => {
    const { usePaneCommands } = await import('../app/composables/usePaneCommands')
    // A focused window: no scope rail in the group.
    const controller = createPaneGroup([
      { id: 'secondary', collapsible: true },
      { id: 'main' },
      { id: 'aux', collapsible: true },
    ])
    controller.focus('main')
    const scope = effectScope()
    scope.run(() => usePaneCommands(ref(controller)))

    commands.find((c) => c.id === 'shell.togglePane.scope')!.run()

    expect(controller.state.main!.focused, 'main keeps its focus ring').toBe(true)
    scope.stop()
  })
})
