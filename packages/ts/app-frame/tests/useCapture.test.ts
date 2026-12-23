/**
 * One key, one surface, two modes.
 *
 * The claims worth pinning are the ones a reader of ⌘K's history would not
 * expect: what the key opens now depends on what the route's module
 * contributes, `useCommandPaletteOpen()` is a view of that state rather than a
 * ref of its own, and the two ways from the bar to the commands both keep the
 * typed text so `⎋` can hand it back.
 *
 * A module declaring `baseRoute: '/'` is how these tests reach the arbiter's
 * route read without a router: `/` is the path the composable falls back to
 * with no Nuxt runtime, so a module based there IS the active module.
 */
import { afterEach, describe, expect, test } from 'vitest'

import {
  defineModule,
  registerModule,
  disposeModules,
  type ModuleManifest,
} from '../app/composables/useContributions'
import {
  CAPTURE_EXTENSION_POINT,
  arbitrateMode,
  captureProvidersFor,
  resetCapture,
  useCapture,
} from '../app/composables/useCapture'
import { useCommandPaletteOpen } from '../app/composables/useKeybindings'

/** Stands in for a module's provider component; the frame never renders it here. */
const ECHO = { name: 'CaptureEcho' }
const OTHER_ECHO = { name: 'OtherEcho' }

/** A module that contributes capture, based at the path the tests run on. */
function capturing(overrides: Partial<ModuleManifest> = {}): ModuleManifest {
  return defineModule({
    id: 'log',
    title: 'Log',
    baseRoute: '/',
    contributes: {
      extensions: {
        [CAPTURE_EXTENSION_POINT]: [{ id: 'log.capture', component: ECHO, order: 10 }],
      },
    },
    ...overrides,
  })
}

/** A module that contributes nothing but a route of its own. */
const plain = defineModule({ id: 'notes', title: 'Notes' })

afterEach(() => {
  resetCapture()
  disposeModules()
})

describe('the mode arbiter', () => {
  test('opens command mode where nothing contributes capture', () => {
    registerModule(plain)
    const capture = useCapture()

    capture.toggle()

    expect(capture.state.open).toBe(true)
    expect(capture.state.mode).toBe('commands')
    expect(useCommandPaletteOpen().value, 'the palette reads open').toBe(true)
  })

  test('opens capture mode where the active module contributes it', () => {
    registerModule(capturing())
    const capture = useCapture()

    capture.toggle()

    expect(capture.state.open).toBe(true)
    expect(capture.state.mode).toBe('capture')
    expect(useCommandPaletteOpen().value, 'and the palette does not').toBe(false)
  })

  test('only the ACTIVE module answers: another module’s surface is not offered', () => {
    registerModule(plain)
    registerModule(
      defineModule({
        id: 'elsewhere',
        title: 'Elsewhere',
        contributes: {
          extensions: {
            [CAPTURE_EXTENSION_POINT]: [{ id: 'elsewhere.capture', component: ECHO }],
          },
        },
      }),
    )

    expect(arbitrateMode('/'), 'nothing is based at /').toBe('commands')
    expect(arbitrateMode('/apps/elsewhere'), 'its own route offers it').toBe('capture')
    expect(arbitrateMode('/apps/notes'), 'and a third module’s does not').toBe('commands')
  })

  test('the first contribution by order is the one the surface renders', () => {
    registerModule(
      capturing({
        contributes: {
          extensions: {
            [CAPTURE_EXTENSION_POINT]: [
              { id: 'log.late', component: OTHER_ECHO, order: 50 },
              { id: 'log.first', component: ECHO, order: 10 },
            ],
          },
        },
      }),
    )

    const providers = captureProvidersFor('/')
    expect(providers.map((c) => c.id)).toEqual(['log.first', 'log.late'])
    expect(providers[0]?.component).toBe(ECHO)
  })

  test('⌘K closes what it opened', () => {
    registerModule(capturing())
    const capture = useCapture()

    capture.toggle()
    capture.toggle()

    expect(capture.state.open).toBe(false)
  })
})

describe('clearing the bar', () => {
  test('clearing empties the text AND the seed', () => {
    registerModule(capturing())
    const capture = useCapture()
    capture.open({ text: 'Bench press ' })

    // A first ⎋, or a commit that stays: the next sentence starts from nothing,
    // so a provider that prefills from `seed` must not prefill again.
    capture.clearText()

    expect(capture.state.text).toBe('')
    expect(capture.state.seed).toBeNull()
    expect(capture.state.open).toBe(true)
  })
})

describe('seeding the bar', () => {
  test('open({ text }) fills the bar and records what filled it', () => {
    registerModule(capturing())
    const capture = useCapture()

    capture.open({ text: 'bench press ' })

    expect(capture.state.mode).toBe('capture')
    expect(capture.state.text).toBe('bench press ')
    expect(capture.state.seed, 'the provider can tell a seeded phrase from a typed one').toBe(
      'bench press ',
    )
  })

  test('a closed surface holds nothing', () => {
    registerModule(capturing())
    const capture = useCapture()

    capture.open({ text: 'bench press ', context: { personId: 'a1' } })
    capture.close()

    expect(capture.state.text).toBe('')
    expect(capture.state.seed).toBeNull()
    expect(capture.state.context).toBeNull()
  })
})

describe('the two ways to commands', () => {
  test('a leading > switches, carries the rest as the query, and strips itself', () => {
    registerModule(capturing())
    const capture = useCapture()
    capture.toggle()

    capture.setText('>set')

    expect(capture.state.mode).toBe('commands')
    expect(capture.state.query, 'the palette starts filtered on it').toBe('set')
    expect(capture.state.text, 'and the bar keeps the text WITHOUT the >').toBe('set')
    expect(useCommandPaletteOpen().value).toBe(true)
  })

  test('a > typed later is text, not a mode switch', () => {
    registerModule(capturing())
    const capture = useCapture()
    capture.toggle()

    capture.setText('5 > 3')

    expect(capture.state.mode).toBe('capture')
    expect(capture.state.text).toBe('5 > 3')
  })

  test('⇧⌘P leaves the typed text alone and starts the palette empty', () => {
    registerModule(capturing())
    const capture = useCapture()
    capture.toggle()
    capture.setText('20 pushups')

    capture.switchToCommands()

    expect(capture.state.mode).toBe('commands')
    expect(capture.state.query).toBe('')
    expect(capture.state.text, 'the sentence is still there to come back to').toBe('20 pushups')
  })

  test('⇧⌘P on an OPEN surface switches rather than reopens, keeping the text', () => {
    registerModule(capturing())
    const capture = useCapture()
    capture.toggle()
    capture.setText('bench press 3x5')

    // What `shell.commandPaletteCommands` runs. It reaches here twice on one
    // press whenever focus is outside the bar's input, so it is idempotent.
    const chord = () => {
      if (capture.state.open) capture.switchToCommands()
      else capture.open({ mode: 'commands' })
    }
    chord()
    chord()

    expect(capture.state.mode).toBe('commands')
    expect(capture.state.text).toBe('bench press 3x5')
  })

  test('⇧⌘P opens commands even where a module contributes capture', () => {
    registerModule(capturing())
    const capture = useCapture()

    capture.open({ mode: 'commands' })

    expect(capture.state.mode).toBe('commands')
    expect(capture.state.query, 'opened directly, so nothing to go back to').toBeNull()
  })
})

describe('⎋', () => {
  test('from commands reached by >, it returns to the bar with the text restored', () => {
    registerModule(capturing())
    const capture = useCapture()
    capture.toggle()
    capture.setText('>set')

    // What `DsCommandPalette` does with Escape: it writes its open model false.
    useCommandPaletteOpen().value = false

    expect(capture.state.open, 'the surface stays up').toBe(true)
    expect(capture.state.mode).toBe('capture')
    expect(capture.state.text).toBe('set')
    expect(capture.state.query, 'and the palette has nothing to go back to now').toBeNull()
  })

  test('from commands opened directly, it closes the surface', () => {
    registerModule(plain)
    const capture = useCapture()
    capture.toggle()

    useCommandPaletteOpen().value = false

    expect(capture.state.open).toBe(false)
  })

  test('selecting a command closes the surface rather than bouncing back', () => {
    registerModule(capturing())
    const capture = useCapture()
    capture.toggle()
    capture.setText('>set')

    // `ShellPalette.onSelect` says a command was chosen, THEN runs the verb;
    // the palette's own `open = false` that follows closes rather than returns.
    capture.commandChosen()
    useCommandPaletteOpen().value = false

    expect(capture.state.open).toBe(false)
    expect(capture.state.mode).toBe('capture')
  })

  test('selecting ⌘K from the palette closes the surface, not reopens the bar', () => {
    registerModule(capturing())
    const capture = useCapture()
    capture.toggle()
    capture.setText('>set')

    // The select path in full, for the one verb that moves the surface itself.
    capture.commandChosen()
    capture.toggle()
    useCommandPaletteOpen().value = false

    expect(capture.state.open).toBe(false)
  })

  test('selecting the commands verb from a directly-opened palette closes the surface', () => {
    registerModule(plain)
    const capture = useCapture()
    capture.toggle()

    // The select path for `shell.commandPaletteCommands`: ShellPalette says a
    // command was chosen, the verb runs on the still-open surface, then the
    // palette writes its own `open = false`.
    capture.commandChosen()
    capture.switchToCommands()
    useCommandPaletteOpen().value = false

    expect(capture.state.open, 'no capture bar on a route that has none').toBe(false)
  })

  test('⇧⌘P on a directly-opened palette leaves ⎋ closing the surface', () => {
    registerModule(plain)
    const capture = useCapture()
    capture.toggle()

    capture.switchToCommands()
    useCommandPaletteOpen().value = false

    expect(capture.state.open, 'no capture bar on a route that has none').toBe(false)
  })

  test('⇧⌘P again in command mode reached from the bar keeps ⎋ returning to it', () => {
    registerModule(capturing())
    const capture = useCapture()
    capture.toggle()
    capture.setText('20 pushups')
    capture.switchToCommands()

    capture.switchToCommands()
    useCommandPaletteOpen().value = false

    expect(capture.state.open).toBe(true)
    expect(capture.state.mode).toBe('capture')
    expect(capture.state.text).toBe('20 pushups')
  })
})

describe('useCommandPaletteOpen', () => {
  test('writing true opens command mode wherever it is written from', () => {
    registerModule(capturing())
    const paletteOpen = useCommandPaletteOpen()

    // What `ShellSearchIndicator` and `ShellStatusActions` do on click.
    paletteOpen.value = true

    expect(paletteOpen.value).toBe(true)
    expect(useCapture().state.mode).toBe('commands')
  })

  test('it reads false while the capture bar is the open half', () => {
    registerModule(capturing())
    const capture = useCapture()

    capture.open()

    expect(useCommandPaletteOpen().value).toBe(false)
  })
})
