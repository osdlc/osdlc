<script setup lang="ts">
// @experimental
/**
 * The capture half of the ⌘K surface: a `DsDialogBlur` holding a
 * `DsCaptureBar`, with the active module's `shell:capture` contribution
 * rendered in the bar's `#proposal` slot.
 *
 * The frame owns the dialog, the mode arbiter and the keyboard; the module
 * owns what the sentence meant. Nothing here knows what is being captured —
 * the provider is an opaque component from the registry, called through the
 * contract in `docs/guide/shell-capture.md`, and the frame imports nothing from any
 * experience.
 *
 * Mounted once beside `ShellPalette` in `layouts/default.vue`, under the same
 * `v-if="!isSurfaceWindow"`: a detached surface window is one form, not a
 * shell, and has no command deck to summon.
 *
 * Escape is handled in ONE place, `onKeydown` below, on the element wrapping
 * the whole surface; why `DsCaptureBar`'s `escape` emit stays unwired is in
 * `docs/guide/shell-capture.md` (The keyboard).
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

import type { CaptureCommit, CaptureProviderExpose, CaptureStatus } from '../composables/useCapture'

const capture = useCapture()
const state = capture.state
const provider = useCaptureProvider()
const { os } = useDsOs()

const providerRef = ref<CaptureProviderExpose | null>(null)
const barRef = ref<{ focus?: () => void } | null>(null)
const busy = ref(false)
const confidence = ref<number | null>(null)
const alternatives = ref(0)

/**
 * The dialog's own open flag, one task behind the arbiter on the way IN.
 *
 * `⎋` out of the palette and back to the bar is ONE keydown
 * event, and the browser runs a microtask checkpoint between the listeners it
 * is dispatched to — so Vue's flush, and this dialog's mounting with it, lands
 * while that same `⎋` is still on its way up to the document. The fresh
 * dismissable layer is then the top of the stack, sees the rest of the press,
 * and answers it by closing the surface that had just come back: the palette
 * dismisses, the bar returns, and a quarter second later the whole thing is
 * gone.
 *
 * Opening on a task boundary puts the dialog after the event that asked for
 * it. Closing stays immediate — nothing races a dialog going away.
 */
const shown = ref(false)
let pending: ReturnType<typeof setTimeout> | null = null

watch(
  () => state.open && state.mode === 'capture',
  (wanted) => {
    if (pending) clearTimeout(pending)
    pending = null
    if (!wanted) {
      shown.value = false
      return
    }
    pending = setTimeout(() => {
      pending = null
      shown.value = state.open && state.mode === 'capture'
    })
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (pending) clearTimeout(pending)
})

const open = computed({
  get: () => shown.value,
  set: (value: boolean) => {
    if (!value) capture.close()
  },
})

const text = computed({
  get: () => state.text,
  // Through the composable, because a leading `>` is a mode switch and that
  // rule belongs with the rest of the arbiter.
  set: (value: string) => capture.setText(value),
})

// A fresh surface reports nothing until its provider says otherwise.
watch(open, (value) => {
  if (value) resetStatus()
})

function resetStatus(): void {
  busy.value = false
  confidence.value = null
  alternatives.value = 0
}

/** The chords of the command that opens command mode, as this window has them. */
const windowCommands = useWindowCommands()
const commandsChords = computed(() =>
  commandChords(windowCommands.value.findLast((c) => c.id === 'shell.commandPaletteCommands')),
)

/**
 * The bar's default hints plus the two ways to commands, which  requires
 * the surface to show. Restated rather than imported: cross-layer imports of a
 * component's own exports do not resolve the way component auto-imports do
 * (see `ShellPalette`), and the two conditional rows would have to be composed
 * here regardless.
 *
 * Both ways to commands ride one hint. As two entries they read as two
 * different things, and the repeated label pushed the row onto a second line.
 */
const hints = computed(() => [
  { keys: '⏎', label: 'commit' },
  { keys: '⌘⏎', label: 'commit and stay' },
  ...(provider.value ? [{ keys: '⇥', label: 'fields' }] : []),
  ...(alternatives.value > 1 ? [{ keys: '↑↓', label: 'alternatives' }] : []),
  { keys: '⎋', label: 'clear' },
  {
    keys: ['>', ...commandsChords.value.slice(0, 1).map((chord) => chordHint(chord, os.value))],
    label: 'commands',
  },
])

/**
 * The chord of `shell.commandPaletteCommands` (⇧⌘P unless the person changed it,
 * `plugins/command-palette.client.ts`) anywhere in the surface, the bar's input
 * included. The dispatcher also runs that command on this press when focus is
 * outside a text control; that second `switchToCommands` changes nothing.
 */
function isCommandsChord(event: KeyboardEvent): boolean {
  return commandsChords.value.some((chord) =>
    matchChord(event, chord, os.value, { allowEditable: true }),
  )
}

function onKeydown(event: KeyboardEvent): void {
  if (isCommandsChord(event)) {
    event.preventDefault()
    capture.switchToCommands()
    return
  }
  // Escape anywhere in the surface, the bar's own input included: every press
  // reaches this one handler, so one press runs `onEscape` once. Unclaimed,
  // the dialog dismisses on the first press and the typed sentence goes with
  // it.
  if (event.key === 'Escape') {
    event.preventDefault()
    onEscape()
  }
}

function onSubmit(stay: boolean): void {
  providerRef.value?.submit?.({ stay })
}

function onCycle(step: 1 | -1): void {
  providerRef.value?.cycle?.(step)
}

function onTab(): void {
  providerRef.value?.focusFields?.()
}

/** Clear what was typed, then close on the next press. */
function onEscape(): void {
  if (state.text.length > 0) {
    capture.clearText()
    resetStatus()
    return
  }
  capture.close()
}

function onStatus(status: CaptureStatus): void {
  busy.value = status.busy ?? false
  confidence.value = status.confidence ?? null
}

function onAlternatives(count: number): void {
  alternatives.value = count
}

/**
 * The provider committed. `stay` keeps the surface up with an empty bar for
 * the next entry; anything else is done. The summary is the provider's own
 * sentence about what landed — the frame does not compose one, because it does
 * not know what was captured.
 */
function onCommit(outcome: CaptureCommit = {}): void {
  if (outcome.summary) void notify('capture', { level: 'success', title: outcome.summary })
  if (outcome.stay) {
    capture.clearText()
    resetStatus()
    // Someone who committed from inside the proposal was focused on a control
    // the cleared proposal takes with it, and focus would land on the body:
    // the surface stays up and nothing typed reaches it. `autofocus` only
    // fires on mount, and nothing here remounts, so the caret is asked for.
    void nextTick(() => barRef.value?.focus?.())
    return
  }
  capture.close()
}
</script>

<template>
  <DsDialogBlur v-model="open" size="md" label="Capture">
    <div @keydown="onKeydown">
      <DsCaptureBar
        ref="barRef"
        v-model="text"
        autofocus
        :busy="busy"
        :confidence="confidence"
        :hints="hints"
        @submit="onSubmit(false)"
        @submit-stay="onSubmit(true)"
        @cycle="onCycle"
        @tab="onTab"
      >
        <template v-if="provider" #proposal>
          <component
            :is="provider.component as any"
            ref="providerRef"
            :text="state.text"
            :seed="state.seed"
            :context="state.context"
            @status="onStatus"
            @alternatives="onAlternatives"
            @commit="onCommit"
          />
        </template>
      </DsCaptureBar>
    </div>
  </DsDialogBlur>
</template>
