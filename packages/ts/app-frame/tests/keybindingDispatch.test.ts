/**
 * The keydown dispatcher under context keys: `when` evaluation, precedence on a shared chord,
 * `isComposing`, editable targets, and the frame's context keys following focus and routing.
 */
import { computed, effectScope, nextTick, ref, watch, watchEffect } from 'vue'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

// `useKeybindings` mounts its listener from `onMounted`; run it immediately.
vi.mock('vue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue')>()),
  onMounted: (fn: () => void) => fn(),
  onUnmounted: () => {},
}))

import {
  isAppChord,
  isEditableEvent,
  isEditableTarget,
  matchChord,
  parseChord,
} from '@osdlc/ui/app/utils/chords'
import {
  activeModuleId,
  disposeModules,
  registerModule,
  type CommandContribution,
  type ModuleManifest,
} from '../app/composables/useContributions'
import { registerSettings } from '../app/composables/useSettings'
import { resolveWindowCommands } from '../app/composables/useShellWindow'
import { registerWindowCommand, resetWindowCommands } from '../app/composables/useShellWindow'
import { useContributions } from '../app/composables/useContributions'
import { resetContextKeys, useContextKeys } from '../app/composables/useContextKeys'
import { useKeybindings } from '../app/composables/useKeybindings'
import type { KeybindingOverrides } from '../app/composables/useKeybindingOverrides'
import { useFocusedElement } from '../app/composables/useFocusedElement'

let listener: ((e: KeyboardEvent) => void) | undefined
const keys = useContextKeys()
const overrides = ref<KeybindingOverrides>({})

beforeAll(() => {
  Object.assign(globalThis, {
    registerSettings,
    registerContextMenu: () => () => {},
    registerDeepLink: () => () => {},
    matchChord,
    parseChord,
    isAppChord,
    isEditableEvent,
    useDsOs: () => ({ os: ref('mac') }),
    useWindowCommands: () =>
      computed(() =>
        resolveWindowCommands(
          useContributions().commands,
          {
            id: 'main',
            mode: 'workbench',
          } as never,
          { runtime: 'web', os: 'mac' },
          overrides.value,
        ),
      ),
  })
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, fn: never) => {
    if (type === 'keydown') listener = fn
    else add(type, fn)
  }) as never)
  useKeybindings()
})

afterAll(() => vi.restoreAllMocks())

beforeEach(() => {
  resetContextKeys()
})
afterEach(() => {
  disposeModules()
  resetWindowCommands()
  overrides.value = {}
})

const ran: string[] = []
beforeEach(() => {
  ran.length = 0
})

function cmd(id: string, extra: Partial<CommandContribution> = {}): CommandContribution {
  return { id, title: id, keybinding: 'mod+k', run: () => void ran.push(id), ...extra }
}
function mod(id: string, commands: CommandContribution[]): ModuleManifest {
  return { id, title: id, contributes: { commands } }
}

function press(init: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true, ...init })
  listener!(e)
  return e
}

/** Dispatch at an element so `target` and `composedPath()` are real, then run the dispatcher. */
function pressAt(el: Element, init: KeyboardEventInit = {}): KeyboardEvent {
  document.body.append(el)
  el.addEventListener('keydown', (e) => listener!(e))
  const e = new KeyboardEvent('keydown', {
    key: 'k',
    metaKey: true,
    cancelable: true,
    bubbles: true,
    ...init,
  })
  el.dispatchEvent(e)
  el.remove()
  return e
}

describe('several chords, and the person’s own', () => {
  test('each chord of a command runs it', () => {
    registerModule(mod('a', [cmd('split', { keybinding: ['mod+d', 'mod+\\'] })]))
    press({ key: 'd' })
    press({ key: '\\' })
    expect(ran).toEqual(['split', 'split'])
  })

  test('an override takes the declared chord’s place at once, and an empty one unbinds', () => {
    registerModule(mod('a', [cmd('open')]))
    overrides.value = { open: ['mod+u'] }
    press({ key: 'k' })
    expect(ran).toEqual([])
    press({ key: 'u' })
    expect(ran).toEqual(['open'])
    overrides.value = { open: [] }
    expect(press({ key: 'u' }).defaultPrevented).toBe(false)
    expect(ran).toEqual(['open'])
  })
})

describe('a press that matches two chords', () => {
  // Shift+1 types `1` on a French keyboard.
  const french = { key: '1', code: 'Digit1', shiftKey: true }

  test('runs the one that names Shift, whichever is registered last', () => {
    const plain = cmd('plain', { keybinding: 'mod+1' })
    const shifted = cmd('shifted', { keybinding: 'mod+shift+1' })
    registerModule(mod('m', [shifted, plain]))
    press(french)
    disposeModules()
    registerModule(mod('m', [plain, shifted]))
    press(french)
    expect(ran).toEqual(['shifted', 'shifted'])
  })

  test('runs the other when the one that names Shift is not available', () => {
    registerModule(
      mod('m', [
        cmd('plain', { keybinding: 'mod+1' }),
        cmd('shifted', { keybinding: 'mod+shift+1', when: 'absent' }),
      ]),
    )
    press(french)
    expect(ran).toEqual(['plain'])
  })
})

describe('when', () => {
  test('a command runs only while its clause holds', () => {
    registerModule(mod('m', [cmd('c', { when: "inputFocus == false && activeModule == 'x'" })]))
    keys.set('activeModule', 'y')
    press()
    expect(ran).toEqual([])
    keys.set('activeModule', 'x')
    press()
    expect(ran).toEqual(['c'])
  })

  test('a clause reads a key a module owns, and the key leaves with the module', () => {
    const handle = registerModule({
      id: 'term',
      title: 'term',
      contributes: { commands: [cmd('c', { when: 'terminalFocus' })] },
      setup: (ctx) => {
        ctx.registerContextKey('terminalFocus', false)
      },
    })
    press()
    expect(ran).toEqual([])
    keys.set('terminalFocus', true)
    press()
    expect(ran).toEqual(['c'])
    handle.unregister()
    expect(keys.get('terminalFocus')).toBeUndefined()
  })

  test('set after dispose does not bring the key back', () => {
    let handle: ReturnType<
      Parameters<NonNullable<ModuleManifest['setup']>>[0]['registerContextKey']
    >
    registerModule({
      id: 'term',
      title: 'term',
      setup: (ctx) => {
        handle = ctx.registerContextKey('terminalFocus', true)
      },
    })
    expect(keys.get('terminalFocus')).toBe(true)
    handle!.dispose()
    handle!.set(true)
    expect(keys.get('terminalFocus')).toBeUndefined()
  })

  test('a second module registering the same key fails; the owner keeps it', () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    const owner = registerModule({
      id: 'one',
      title: 'one',
      setup: (ctx) => void ctx.registerContextKey('shared', 'a'),
    })
    const other = registerModule({
      id: 'two',
      title: 'two',
      setup: (ctx) => void ctx.registerContextKey('shared', 'b'),
    })
    expect(other.state).toBe('FAILED')
    expect(keys.get('shared')).toBe('a')
    owner.unregister()
    expect(keys.get('shared')).toBeUndefined()
    warn.mockRestore()
  })

  test('the event-derived inputFocus overrides a stale key', () => {
    registerModule(mod('a', [cmd('typing', { when: 'inputFocus' })]))
    keys.set('inputFocus', false)
    pressAt(document.createElement('input'))
    expect(ran).toEqual(['typing'])
    ran.length = 0
    keys.set('inputFocus', true)
    pressAt(document.createElement('button'))
    expect(ran).toEqual([])
  })

  test('a bad clause fails the module at registration and registers no command', () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    const handle = registerModule(mod('bad', [cmd('c', { when: 'a <' })]))
    expect(handle.state).toBe('FAILED')
    expect(useContributions().commands).toHaveLength(0)
    warn.mockRestore()
  })

  test('a window command with a bad clause is rejected', () => {
    expect(() => registerWindowCommand('w', cmd('c', { when: 'a &&' }))).toThrow(/invalid when/)
  })
})

describe('precedence on a shared chord', () => {
  test('a command whose when holds beats one with no when, whichever registered later', () => {
    keys.set('activeModule', 'x')
    registerModule(mod('a', [cmd('gated', { when: "activeModule == 'x'" })]))
    registerModule(mod('b', [cmd('plain')]))
    press()
    expect(ran).toEqual(['gated'])
  })

  test('a command whose when fails falls back to the ungated one', () => {
    registerModule(mod('a', [cmd('plain')]))
    registerModule(mod('b', [cmd('gated', { when: "activeModule == 'x'" })]))
    press()
    expect(ran).toEqual(['plain'])
  })

  test('among equals the later registration wins', () => {
    registerModule(mod('a', [cmd('first')]))
    registerModule(mod('b', [cmd('second')]))
    press()
    expect(ran).toEqual(['second'])

    ran.length = 0
    registerModule(mod('c', [cmd('g1', { when: 'on' })]))
    registerModule(mod('d', [cmd('g2', { when: 'on' })]))
    keys.set('on', true)
    press()
    expect(ran).toEqual(['g2'])
  })
})

describe('composition and editable targets', () => {
  test('a composing keydown dispatches nothing', () => {
    registerModule(mod('a', [cmd('c')]))
    const e = press({ isComposing: true })
    expect(ran).toEqual([])
    expect(e.defaultPrevented).toBe(false)
    press()
    expect(ran).toEqual(['c'])
  })

  test.each([
    ['input', () => document.createElement('input')],
    ['textarea', () => document.createElement('textarea')],
    [
      'contenteditable',
      () => {
        const el = document.createElement('div')
        // jsdom has no layout-derived isContentEditable; set what the check reads.
        Object.defineProperty(el, 'isContentEditable', { value: true })
        return el
      },
    ],
  ])('a mod chord reaches the app from a %s', (_name, make) => {
    registerModule(mod('a', [cmd('plain'), cmd('gated', { when: "activeModule == 'x'" })]))
    keys.set('activeModule', 'x')
    const e = pressAt(make())
    expect(ran).toEqual(['gated'])
    expect(e.defaultPrevented).toBe(true)
  })

  test('ctrl on a non-letter key reaches the app from a text control, ctrl on a letter does not', () => {
    registerModule(
      mod('a', [
        cmd('toggle', { keybinding: 'ctrl+`' }),
        cmd('endOfLine', { keybinding: 'ctrl+e' }),
      ]),
    )
    pressAt(document.createElement('input'), { key: '`', metaKey: false, ctrlKey: true })
    expect(ran).toEqual(['toggle'])
    pressAt(document.createElement('input'), { key: 'e', metaKey: false, ctrlKey: true })
    expect(ran).toEqual(['toggle'])
  })

  test('an unmodified chord in a text control stays text', () => {
    registerModule(mod('a', [cmd('rename', { keybinding: 'f2' })]))
    const e = pressAt(document.createElement('input'), { key: 'F2', metaKey: false })
    expect(ran).toEqual([])
    expect(e.defaultPrevented).toBe(false)
  })

  test("a text-editing chord in a text control stays the control's", () => {
    registerModule(mod('a', [cmd('undo', { keybinding: 'mod+z' })]))
    pressAt(document.createElement('input'), { key: 'z' })
    expect(ran).toEqual([])
  })

  test('a chord the text control already handled is left alone', () => {
    registerModule(mod('a', [cmd('plain')]))
    const el = document.createElement('textarea')
    el.addEventListener('keydown', (e) => e.preventDefault())
    pressAt(el)
    expect(ran).toEqual([])
  })

  test('a shifted bracket chord matches by physical key', () => {
    registerModule(mod('a', [cmd('next', { keybinding: 'mod+shift+]' })]))
    press({ key: '}', code: 'BracketRight', shiftKey: true })
    expect(ran).toEqual(['next'])
  })

  test('the same commands run from a non-editable target', () => {
    registerModule(mod('a', [cmd('plain')]))
    pressAt(document.createElement('button'))
    expect(ran).toEqual(['plain'])
  })

  test('a command whose when names inputFocus can run in an editable target', () => {
    registerModule(
      mod('a', [
        cmd('plain'),
        cmd('typing', { when: 'inputFocus' }),
        cmd('notTyping', { when: '!inputFocus' }),
      ]),
    )
    pressAt(document.createElement('input'))
    expect(ran).toEqual(['typing'])
  })

  test('a command gated on !inputFocus stops firing when focus is in a text field', () => {
    registerModule(mod('a', [cmd('c', { when: '!inputFocus' })]))
    pressAt(document.createElement('button'))
    expect(ran).toEqual(['c'])
    ran.length = 0
    pressAt(document.createElement('input'))
    expect(ran).toEqual([])
  })
})

describe('the frame sets its own keys', () => {
  const scopes: Array<{ stop(): void }> = []
  afterEach(() => scopes.splice(0).forEach((s) => s.stop()))

  async function boot(path: string) {
    const route = ref({ path })
    Object.assign(globalThis, {
      defineNuxtPlugin: (fn: () => void) => fn,
      useRouter: () => ({ currentRoute: route }) as never,
      useContextKeys,
      isEditableTarget,
      useFocusedElement,
      watch,
      watchEffect,
    })
    // `activeModuleId` reads the registry, so the plugin sees modules registered after it ran.
    Object.assign(globalThis, { activeModuleId })
    const plugin = (await import('../app/plugins/context-keys.client')).default as () => void
    const scope = effectScope()
    scopes.push(scope)
    scope.run(plugin)
    return route
  }

  test('activeModule follows the route and the registered modules', async () => {
    const route = await boot('/apps/m')
    expect(keys.get('activeModule')).toBeUndefined()
    registerModule(mod('m', []))
    await nextTick()
    expect(keys.get('activeModule')).toBe('m')
    route.value = { path: '/elsewhere' }
    await nextTick()
    expect(keys.get('activeModule')).toBeUndefined()
  })

  test('focus into a text field sets inputFocus, focus out clears it', async () => {
    await boot('/')
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    expect(keys.get('inputFocus')).toBe(true)
    input.blur()
    expect(keys.get('inputFocus')).toBe(false)
    input.remove()
  })

  test('panelFocus.<id> follows focus inside a data-panel-id element', async () => {
    await boot('/')
    const panel = document.createElement('div')
    panel.dataset.panelId = 'term'
    const button = document.createElement('button')
    panel.append(button)
    document.body.append(panel)
    button.focus()
    expect(keys.get('panelFocus.term')).toBe(true)
    button.blur()
    expect(keys.get('panelFocus.term')).toBeUndefined()
    panel.remove()
  })
})

describe('manifest fixtures', () => {
  // Two plugin sources written the way a module registers its commands: the `when` clause names
  // the module, and no command sets the removed `context` field.
  const files = [
    `registerModule({
  id: 'notes',
  commands: [
    {
      id: 'notes.new',
      title: 'New note',
      when: "activeModule == 'notes'",
    },
    {
      id: 'notes.find',
      title: 'Find in note',
      when: "activeModule == 'notes' && !terminalFocus",
    },
  ],
})`,
    `registerModule({
  id: 'graph-view',
  commands: [{ id: 'graph-view.fit', title: 'Fit graph', when: "activeModule == 'graph-view'" }],
})`,
  ]

  test('no manifest sets the removed context field on a command', () => {
    for (const source of files) expect(source).not.toMatch(/^\s+context:/m)
  })

  test('every manifest when clause is on activeModule', () => {
    const clauses = files.flatMap((s) => [...s.matchAll(/when: "([^"]+)"/g)].map((m) => m[1]!))
    expect(clauses.length).toBe(3)
    for (const c of clauses) expect(c).toMatch(/^activeModule == '[a-z-]+'( && .+)?$/)
  })
})
