/**
 * Tab sources: which source the peer-tab commands act on, the context keys that
 * say so, the verbs (wrap for next/previous, none for move), and the chords
 * through the real dispatcher.
 */
import { computed, effectScope, reactive, ref } from 'vue'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('vue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue')>()),
  onMounted: (fn: () => void) => fn(),
  onUnmounted: () => {},
}))

const closeWindow = vi.fn(async () => {})
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ close: closeWindow }) }))

import { isAppChord, isEditableEvent, matchChord, parseChord } from '@osdlc/ui/app/utils/chords'
import {
  disposeModules,
  registerModule,
  useContributions,
} from '../app/composables/useContributions'
import { resolveWindowCommands, resetWindowCommands } from '../app/composables/useShellWindow'
import { keybindingEnv } from '../app/utils/keybinding'
import { resetContextKeys, useContextKeys } from '../app/composables/useContextKeys'
import { useKeybindings } from '../app/composables/useKeybindings'
import {
  registerTabSource,
  resetTabSources,
  runTabVerb,
  TAB_COMMANDS,
  useActiveTabSource,
  type TabSource,
} from '../app/composables/useTabSources'
import {
  closeAllDocuments,
  documentTabSource,
  openDocument,
  reorderDocument,
  useDocumentTabs,
} from '../app/composables/useDocumentTabs'
import { ROOT_STAGE } from '../app/utils/stageTree'
import { resetCapture, useCapture } from '../app/composables/useCapture'

const keys = useContextKeys()

/** A reactive strip of `n` tabs with `active` selected. */
function strip(id: string, n: number, extra: Partial<TabSource> = {}) {
  const state = reactive({ tabs: Array.from({ length: n }, (_, i) => `${id}${i}`), active: 0 })
  const el = document.createElement('div')
  const button = document.createElement('button')
  el.append(button)
  document.body.append(el)
  const source: TabSource = {
    id,
    element: () => el,
    count: () => state.tabs.length,
    activeIndex: () => state.active,
    activate: (i) => void (state.active = i),
    close: (i) => {
      state.tabs.splice(i, 1)
      state.active = Math.min(state.active, state.tabs.length - 1)
    },
    move: (from, to) => {
      const [t] = state.tabs.splice(from, 1)
      state.tabs.splice(to, 0, t!)
      state.active = to
    },
    ...extra,
  }
  const dispose = registerTabSource(source)
  return { state, el, button, source, dispose }
}

beforeEach(() => {
  resetContextKeys()
})
afterEach(() => {
  resetTabSources()
  document.body.replaceChildren()
})

describe('which source', () => {
  test('the source holding focus beats a main source', () => {
    const main = strip('main', 3, { main: true })
    const panel = strip('panel', 2)
    expect(keys.get('tabSource')).toBe('main')
    panel.button.focus()
    expect(keys.get('tabSource')).toBe('panel')
    runTabVerb('next')
    expect(panel.state.active).toBe(1)
    expect(main.state.active).toBe(0)
    panel.button.blur()
    expect(keys.get('tabSource')).toBe('main')
  })

  test('the innermost source holding focus wins', () => {
    const outer = strip('outer', 2, { main: true })
    const inner = strip('inner', 2)
    outer.el.append(inner.el)
    inner.button.focus()
    expect(keys.get('tabSource')).toBe('inner')
    outer.button.focus()
    expect(keys.get('tabSource')).toBe('outer')
  })

  test('with focus nowhere, the most recently active main source', () => {
    const a = strip('a', 2, { main: true })
    strip('b', 2, { main: true })
    expect(keys.get('tabSource')).toBe('b')
    a.state.active = 1
    expect(keys.get('tabSource')).toBe('a')
  })

  test('a source that is not main acts only with focus inside it', () => {
    strip('panel', 2)
    expect(keys.get('tabSource')).toBeUndefined()
    expect(useActiveTabSource().value).toBeUndefined()
  })

  test('a source applies only while its when clause holds', () => {
    strip('notes', 2, { main: true, when: "activeModule == 'notes'" })
    expect(keys.get('tabSource')).toBeUndefined()
    keys.set('activeModule', 'notes')
    expect(keys.get('tabSource')).toBe('notes')
  })

  test('an empty source is skipped unless it can reopen', () => {
    const canReopen = ref(false)
    strip('empty', 0, { main: true, reopen: () => {}, canReopen: () => canReopen.value })
    expect(keys.get('tabSource')).toBeUndefined()
    canReopen.value = true
    expect(keys.get('tabSource')).toBe('empty')
    expect(keys.get('tabSource.reopen')).toBe(true)
    expect(keys.get('tabSource.close')).toBeUndefined()
  })

  test('a source is withdrawn with its scope', () => {
    const scope = effectScope()
    scope.run(() => strip('scoped', 2, { main: true }))
    expect(keys.get('tabSource')).toBe('scoped')
    scope.stop()
    expect(keys.get('tabSource')).toBeUndefined()
  })

  test('a subscribed source is re-read when it says it changed', () => {
    let count = 0
    let listener = () => {}
    registerTabSource({
      id: 'plain',
      main: true,
      count: () => count,
      activeIndex: () => 0,
      activate: () => {},
      subscribe: (fn) => {
        listener = fn
        return () => {}
      },
    })
    expect(keys.get('tabSource')).toBeUndefined()
    count = 1
    listener()
    expect(keys.get('tabSource')).toBe('plain')
  })
})

describe('verbs', () => {
  test('next and previous wrap at the ends', () => {
    const s = strip('s', 3, { main: true })
    s.state.active = 2
    runTabVerb('next')
    expect(s.state.active).toBe(0)
    runTabVerb('previous')
    expect(s.state.active).toBe(2)
  })

  test('with no active tab, next goes to the first and previous to the last', () => {
    const s = strip('s', 3, { main: true })
    s.state.active = -1
    runTabVerb('previous')
    expect(s.state.active).toBe(2)
    s.state.active = -1
    runTabVerb('next')
    expect(s.state.active).toBe(0)
  })

  test('moves do not wrap', () => {
    const s = strip('s', 3, { main: true })
    runTabVerb('moveLeft')
    expect(s.state.tabs).toEqual(['s0', 's1', 's2'])
    runTabVerb('moveRight')
    expect(s.state.tabs).toEqual(['s1', 's0', 's2'])
    expect(s.state.active).toBe(1)
  })

  test('close acts on the active tab; the keys follow the count', () => {
    const s = strip('s', 2, { main: true })
    expect(keys.get('tabSource.move')).toBe(true)
    runTabVerb('close')
    expect(s.state.tabs).toEqual(['s1'])
    expect(keys.get('tabSource.move')).toBeUndefined()
    expect(keys.get('tabSource.close')).toBe(true)
  })

  test('a source without close or move publishes neither key', () => {
    strip('s', 2, { main: true, close: undefined, move: undefined })
    expect(keys.get('tabSource')).toBe('s')
    expect(keys.get('tabSource.close')).toBeUndefined()
    expect(keys.get('tabSource.move')).toBeUndefined()
  })
})

describe('a pick from the ⌘K palette', () => {
  afterEach(() => resetCapture())

  /** A document strip (main) and a terminal strip (not main), each able to reopen. */
  function both() {
    const reopenable = (id: string, main: boolean) => {
      const closed = reactive<string[]>([])
      const s = strip(id, 2, {
        main,
        close: (i) => void closed.push(...s.state.tabs.splice(i, 1)),
        reopen: () => void s.state.tabs.push(closed.pop()!),
        canReopen: () => closed.length > 0,
      })
      return s
    }
    return { doc: reopenable('doc', true), term: reopenable('term', false) }
  }

  /** Open the palette from where focus is, move focus into it and choose `id`. */
  async function pick(id: string) {
    const from = document.activeElement as HTMLElement | null
    const capture = useCapture()
    capture.open({ mode: 'commands' })
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    const target = keys.get('tabSource')
    const command = TAB_COMMANDS.find((c) => c.id === id)!
    await command.run('palette')
    capture.close()
    input.remove()
    from?.focus()
    return target
  }

  test('after focusing a terminal, close and reopen act on the terminal', async () => {
    const { doc, term } = both()
    term.button.focus()
    expect(await pick('shell.closeTab')).toBe('term')
    expect(term.state.tabs).toEqual(['term1'])
    expect(doc.state.tabs).toEqual(['doc0', 'doc1'])
    expect(await pick('shell.reopenClosedTab')).toBe('term')
    expect(term.state.tabs).toEqual(['term1', 'term0'])
    expect(doc.state.tabs).toEqual(['doc0', 'doc1'])
  })

  test('after focusing a terminal, next, previous and move act on the terminal', async () => {
    const { doc, term } = both()
    term.button.focus()
    expect(await pick('shell.nextTab')).toBe('term')
    expect(term.state.active).toBe(1)
    expect(await pick('shell.previousTab')).toBe('term')
    expect(term.state.active).toBe(0)
    expect(await pick('shell.moveTabRight')).toBe('term')
    expect(term.state.tabs).toEqual(['term1', 'term0'])
    expect(await pick('shell.moveTabLeft')).toBe('term')
    expect(term.state.tabs).toEqual(['term0', 'term1'])
    expect(doc.state.tabs).toEqual(['doc0', 'doc1'])
    expect(doc.state.active).toBe(0)
  })

  test('after focusing a document, close and reopen act on the document', async () => {
    const { doc, term } = both()
    term.button.focus()
    doc.button.focus()
    expect(await pick('shell.closeTab')).toBe('doc')
    expect(doc.state.tabs).toEqual(['doc1'])
    expect(term.state.tabs).toEqual(['term0', 'term1'])
    expect(await pick('shell.reopenClosedTab')).toBe('doc')
    expect(doc.state.tabs).toEqual(['doc1', 'doc0'])
    expect(term.state.tabs).toEqual(['term0', 'term1'])
  })

  test('with focus in neither, the palette acts on the main source', async () => {
    const { doc, term } = both()
    term.button.focus()
    term.button.blur()
    expect(await pick('shell.closeTab')).toBe('doc')
    expect(doc.state.tabs).toEqual(['doc1'])
    expect(term.state.tabs).toEqual(['term0', 'term1'])
  })

  test('once the palette closes, focus decides again', () => {
    const { term } = both()
    term.button.focus()
    useCapture().open({ mode: 'commands' })
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    expect(keys.get('tabSource')).toBe('term')
    useCapture().close()
    expect(keys.get('tabSource')).toBe('doc')
  })
})

describe('document tabs', () => {
  afterEach(() => closeAllDocuments())

  test('reorderDocument moves within one stage', () => {
    openDocument({ scopeItem: 'v', path: 'a' })
    openDocument({ scopeItem: 'v', path: 'b' })
    openDocument({ scopeItem: 'v', path: 'c' })
    expect(reorderDocument(ROOT_STAGE, 2, 0)).toBe(true)
    expect(useDocumentTabs(ROOT_STAGE).tabs.value.map((t) => t.path)).toEqual(['c', 'a', 'b'])
    expect(reorderDocument(ROOT_STAGE, 0, 5)).toBe(false)
  })

  test('a stage is a source: next activates, close closes, move reorders', () => {
    openDocument({ scopeItem: 'v', path: 'a' })
    openDocument({ scopeItem: 'v', path: 'b' })
    const el = document.createElement('section')
    registerTabSource(documentTabSource(ROOT_STAGE, () => el))
    const paths = () => useDocumentTabs(ROOT_STAGE).tabs.value.map((t) => t.path)
    const active = () => useDocumentTabs(ROOT_STAGE).active.value?.path
    expect(active()).toBe('b')
    runTabVerb('next')
    expect(active()).toBe('a')
    runTabVerb('moveRight')
    expect(paths()).toEqual(['b', 'a'])
    runTabVerb('close')
    expect(paths()).toEqual(['b'])
  })
})

describe('chords through the dispatcher', () => {
  let listener: ((e: KeyboardEvent) => void) | undefined

  beforeAll(() => {
    Object.assign(globalThis, {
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
            keybindingEnv('mac'),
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
    registerModule({ id: 'frame', title: 'frame', contributes: { commands: [...TAB_COMMANDS] } })
  })
  afterEach(() => {
    disposeModules()
    resetWindowCommands()
  })

  function pressAt(el: Element, init: KeyboardEventInit): KeyboardEvent {
    const e = new KeyboardEvent('keydown', { metaKey: true, cancelable: true, ...init })
    Object.defineProperty(e, 'target', { value: el })
    listener!(e)
    return e
  }

  test('mod+shift+] and mod+shift+[ step through the target source', () => {
    const s = strip('s', 3, { main: true })
    pressAt(document.body, { key: '}', code: 'BracketRight', shiftKey: true })
    expect(s.state.active).toBe(1)
    pressAt(document.body, { key: '{', code: 'BracketLeft', shiftKey: true })
    pressAt(document.body, { key: '{', code: 'BracketLeft', shiftKey: true })
    expect(s.state.active).toBe(2)
  })

  test('next-tab reaches from a text field; move-tab leaves the arrows to it', () => {
    const s = strip('s', 3, { main: true })
    const input = document.createElement('textarea')
    s.el.append(input)
    pressAt(input, { key: '}', code: 'BracketRight', shiftKey: true })
    expect(s.state.active).toBe(1)
    pressAt(input, { key: 'ArrowRight', shiftKey: true })
    expect(s.state.tabs).toEqual(['s0', 's1', 's2'])
  })

  test('mod+shift+right moves the tab from a non-text target', () => {
    const s = strip('s', 3, { main: true })
    pressAt(s.button, { key: 'ArrowRight', shiftKey: true })
    expect(s.state.tabs).toEqual(['s1', 's0', 's2'])
  })

  test('with no source the chords run nothing and keep their default', () => {
    const e = pressAt(document.body, { key: '}', code: 'BracketRight', shiftKey: true })
    expect(e.defaultPrevented).toBe(false)
  })

  test('in a browser close and reopen have no chord', () => {
    const s = strip('s', 2, { main: true })
    expect(pressAt(document.body, { key: 'w' }).defaultPrevented).toBe(false)
    expect(s.state.tabs).toEqual(['s0', 's1'])
  })

  describe('on the desktop', () => {
    const desktop = window as unknown as { __TAURI_INTERNALS__?: unknown }
    beforeEach(() => {
      desktop.__TAURI_INTERNALS__ = {}
      keys.set('isDesktop', true)
      closeWindow.mockClear()
    })
    afterEach(() => {
      delete desktop.__TAURI_INTERNALS__
    })

    test('mod+w closes the active tab, and mod+shift+t reopens it', async () => {
      const closed = reactive<string[]>([])
      const s = strip('s', 2, {
        main: true,
        close: (i) => void closed.push(...s.state.tabs.splice(i, 1)),
        reopen: () => void s.state.tabs.push(closed.pop()!),
        canReopen: () => closed.length > 0,
      })
      pressAt(document.body, { key: 'w' })
      await Promise.resolve()
      expect(s.state.tabs).toEqual(['s1'])
      pressAt(document.body, { key: 't', shiftKey: true })
      expect(s.state.tabs).toEqual(['s1', 's0'])
      expect(closeWindow).not.toHaveBeenCalled()
    })

    test('mod+w with no tab to close closes the window', async () => {
      const e = pressAt(document.body, { key: 'w' })
      expect(e.defaultPrevented).toBe(true)
      await vi.waitFor(() => expect(closeWindow).toHaveBeenCalledOnce())
    })

    test('with no tab, the menu row closes the window and a palette pick does not', async () => {
      const closeTab = TAB_COMMANDS.find((c) => c.id === 'shell.closeTab')!
      await closeTab.run('palette')
      expect(closeWindow).not.toHaveBeenCalled()
      await closeTab.run('menu')
      expect(closeWindow).toHaveBeenCalledOnce()
    })
  })
})
