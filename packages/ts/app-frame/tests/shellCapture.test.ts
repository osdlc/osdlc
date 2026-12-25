/**
 * `ShellCapture` and the `shell:capture` contract: the mount, the props and the
 * events, pinned at the source-text level the way `tokensCascade.test.ts` pins
 * `tokens.css`. What that buys is the contract doc and the fixture provider
 * staying true to the component: a prop renamed on one side and not the other
 * fails here.
 *
 * The behaviour behind them — which mode ⌘K opens, what `>` carries, what `⎋`
 * hands back — is asserted for real in `useCapture.test.ts`.
 */
import { dirname as pathDirname } from 'node:path'
import { fileURLToPath as urlToPath } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { defineModule, registerModule, disposeModules } from '../app/composables/useContributions'
import {
  CAPTURE_EXTENSION_POINT,
  captureProvidersFor,
  resetCapture,
} from '../app/composables/useCapture'

const HERE = pathDirname(urlToPath(import.meta.url))
function read(path: string): string {
  return readFileSync(join(HERE, '..', path), 'utf8')
}

const shellCapture = read('app/components/ShellCapture.vue')
const shellPalette = read('app/components/ShellPalette.vue')
const layout = read('app/layouts/default.vue')
const plugin = read('app/plugins/command-palette.client.ts')
const echo = read('tests/fixtures/CaptureEcho.vue')
const contract = read('docs/guide/shell-capture.md')

afterEach(() => {
  resetCapture()
  disposeModules()
})

describe('the mount', () => {
  test('ShellCapture is mounted beside ShellPalette, gated the same way', () => {
    expect(layout).toContain('<ShellPalette v-if="!isSurfaceWindow"')
    expect(layout).toContain('<ShellCapture v-if="!isSurfaceWindow" />')
  })

  test('the surface is a DsDialogBlur at the md panel width', () => {
    expect(shellCapture).toMatch(/<DsDialogBlur[^>]*size="md"/)
    expect(shellCapture).toContain('<DsCaptureBar')
  })

  test('the dialog opens on a task boundary, and closes at once', () => {
    // `⎋` out of the palette is ONE keydown, and a microtask checkpoint runs
    // between the listeners it is dispatched to — so a dialog mounted in
    // Vue's flush lands while that same press is still on its way up, and the
    // fresh dismissable layer answers it by closing the surface that had just
    // come back. Pinned here because a `computed` reads like the simpler form
    // of this and is the bug.
    expect(shellCapture).toContain('shown.value = state.open && state.mode === ')
    expect(shellCapture).toMatch(/pending = setTimeout\(/)
    expect(shellCapture, 'nothing races a dialog going away').toContain('shown.value = false')
  })

  test('a commit that stays open puts the caret back in the bar', () => {
    // The proposal unmounts with the control that had focus, and `autofocus`
    // only fires on mount. Without this the surface is up, the bar is empty,
    // and nothing typed reaches it.
    expect(shellCapture).toContain('ref="barRef"')
    // `focus` is optional on the bar's expose, so the call is optional too —
    // `?.focus()` alone typechecks the ref and not the method.
    expect(shellCapture).toMatch(/barRef\.value\?\.focus\?\.\(\)/)
    expect(contract).toContain('`focus()` that')
  })

  test('the provider renders in the bar’s #proposal slot', () => {
    // Not beside the bar: `DsCaptureBar` only claims ⇥ when a proposal slot was
    // passed, so a provider rendered anywhere else silently loses that key.
    expect(shellCapture).toMatch(/#proposal[\s\S]*<component/)
  })
})

describe('the provider contract', () => {
  test('the shell hands the provider the three documented props', () => {
    for (const binding of [
      ':text="state.text"',
      ':seed="state.seed"',
      ':context="state.context"',
    ]) {
      expect(shellCapture).toContain(binding)
    }
  })

  test('and listens for the three documented events', () => {
    for (const listener of [
      '@status="onStatus"',
      '@alternatives="onAlternatives"',
      '@commit="onCommit"',
    ]) {
      expect(shellCapture).toContain(listener)
    }
  })

  test('every key the bar emits reaches the provider or the surface', () => {
    for (const listener of [
      '@submit="onSubmit(false)"',
      '@submit-stay="onSubmit(true)"',
      '@cycle="onCycle"',
      '@tab="onTab"',
    ]) {
      expect(shellCapture).toContain(listener)
    }
    // ⏎/⌘⏎, ↑↓ and ⇥ are the provider's to answer; ⎋ is the surface's.
    //
    // ⎋ is deliberately NOT wired from the bar. `DsCaptureBar` leaves the key
    // unprevented and lets it propagate, so one press reaches the surface's own
    // `onKeydown` on its way out. Wiring `@escape` as well would run `onEscape`
    // twice for that press — clearing the sentence AND closing on the same key,
    // which is the two-step  exists to give.
    expect(shellCapture).not.toContain('@escape')
    expect(shellCapture).toContain("if (event.key === 'Escape') {")
    expect(shellCapture).toContain('providerRef.value?.submit?.({ stay })')
    expect(shellCapture).toContain('providerRef.value?.cycle?.(step)')
    expect(shellCapture).toContain('providerRef.value?.focusFields?.()')
  })

  test('the fixture provider is the contract in one file', () => {
    expect(echo).toContain('text: string')
    expect(echo).toContain('seed: string | null')
    expect(echo).toContain('context?: unknown')
    expect(echo).toContain("emit('commit'")
    expect(echo, 'the bar’s ⏎ reaches it through defineExpose').toContain(
      'defineExpose({ submit })',
    )
  })

  test('the contract doc names the point the registry is keyed by', () => {
    expect(contract).toContain('shell:capture')
    expect(contract).toContain(CAPTURE_EXTENSION_POINT)
  })

  test('a contributed provider is found by the point the doc names', () => {
    registerModule(
      defineModule({
        id: 'log',
        title: 'Log',
        baseRoute: '/',
        contributes: {
          extensions: {
            [CAPTURE_EXTENSION_POINT]: [
              { id: 'log.capture', component: { name: 'CaptureEcho' }, order: 10 },
            ],
          },
        },
      }),
    )

    expect(captureProvidersFor('/').map((c) => c.id)).toEqual(['log.capture'])
  })
})

describe('the palette half', () => {
  test('the palette takes its query from the surface and shows the mode it is in', () => {
    expect(shellPalette).toContain('v-model:query="query"')
    expect(shellPalette).toContain('v-if="fromCapture" #lead')
    expect(shellPalette).toContain('Commands')
    expect(shellPalette, '⎋ goes back, and the chip says so').toContain('back')
  })

  test('the seed is written after the palette clears its own query', () => {
    expect(shellPalette).toContain("{ flush: 'post' }")
  })
})

describe('the commands', () => {
  test('⌘K keeps its pinned id and chord', () => {
    expect(plugin).toContain("id: 'shell.commandPalette'")
    expect(plugin).toContain("keybinding: 'mod+k'")
    expect(plugin, 'and now asks the arbiter what to open').toContain('capture.toggle()')
  })

  test('⇧⌘P is a second command, always command mode', () => {
    expect(plugin).toContain("id: 'shell.commandPaletteCommands'")
    expect(plugin).toContain("keybinding: 'mod+shift+p'")
    expect(plugin).toContain("capture.open({ mode: 'commands' })")
  })

  test('the surface answers the command’s own chords while the bar has focus', () => {
    // How a press matches is `pressesCommand`'s, tested in `keybindingRegistry.test.ts`.
    expect(shellCapture).toContain("COMMAND_MODE = 'shell.commandPaletteCommands'")
    expect(shellCapture).toContain('pressesCommand(event, findCommand(')
    expect(shellCapture).toContain('capture.switchToCommands()')
  })
})
