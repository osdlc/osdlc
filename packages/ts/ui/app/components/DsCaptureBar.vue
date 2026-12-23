<script lang="ts">
/**
 * One keyboard hint: the glyphs to press and what pressing them does.
 *
 * @experimental
 */
export interface DsCaptureHint {
  /**
   * Rendered as given — `⌘⏎`, not `meta+enter`. An array is two ways to
   * reach one thing, shown as `>` or `⌘⇧P` under a single label. Repeating
   * the label instead costs a whole hint's width and says nothing new.
   */
  keys: string | string[]
  label: string
}

/**
 * The keyboard contract the capture surface ships with.
 *
 * Module scope, not the setup block: a `withDefaults` factory cannot
 * reference a locally declared variable, because the props are hoisted out
 * of `setup()`.
 *
 * @experimental
 */
export const DEFAULT_CAPTURE_HINTS: DsCaptureHint[] = [
  { keys: '⏎', label: 'commit' },
  { keys: '⌘⏎', label: 'commit and stay' },
  { keys: '⇥', label: 'fields' },
  { keys: '↑↓', label: 'alternatives' },
  { keys: '⎋', label: 'clear' },
]
</script>

<script setup lang="ts">
// @experimental
// `DsCaptureBar` — the free-text capture field: one input, a `#proposal`
// slot under it, a row of `DsKbd` hints and a confidence readout. It never
// reads the text. Every key it claims leaves as an event and the host
// decides what the sentence meant, so the same bar serves a grammar, a
// model, or both.
//
// It opens nothing and closes nothing. A host that wants the capture
// surface puts this inside `DsDialogBlur` and owns the dialog.
//
// Do NOT use to filter a list (`DsCommandPalette`), to pick a row from a
// catalog (`DsQuickPick`), or as a plain text field (`DsInput`). The value
// here is a sentence someone else interprets.
//
// Consumes: DsKbd, isImeKeydown, isUnmodifiedKey, focusRing, `--ds-border`,
// `--ds-bg-surface`, `--ds-accent`, `--ds-control-h-md`, `--ds-radius-sm`,
// `.ds-text-caption` (the hint row and the confidence readout follow
// `--ds-density-caption`), the text hierarchy.
import { computed, ref, useSlots } from 'vue'

import DsKbd from './DsKbd.vue'
import { focusRing } from '../utils/dsSemantics'
import { isImeKeydown, isUnmodifiedKey } from '../utils/keys'

const props = withDefaults(
  defineProps<{
    placeholder?: string
    /** A request is in flight: the readout becomes a spinner. */
    busy?: boolean
    /** 0–1, or null when nothing has been interpreted yet. */
    confidence?: number | null
    hints?: DsCaptureHint[]
    autofocus?: boolean
    /** Accessible name for the field. */
    label?: string
  }>(),
  {
    placeholder: 'What did you do?',
    busy: false,
    confidence: null,
    hints: () => DEFAULT_CAPTURE_HINTS,
    autofocus: false,
    label: 'Capture',
  },
)

const emit = defineEmits<{
  /** Enter: commit what is shown. */
  submit: []
  /** ⌘Enter (⌃Enter off the Mac): commit and stay open for the next one. */
  'submit-stay': []
  /**
   * Escape. The event is not prevented, so a dismissible dialog around the bar
   * closes on it as well. A host that only clears needs `:dismissible="false"`
   * on the dialog and closes it itself.
   */
  escape: []
  /** Unmodified ArrowDown (+1) or ArrowUp (-1): cycle the alternatives. */
  cycle: [step: 1 | -1]
  /** Tab, with a proposal on screen: move focus into the proposal's fields. */
  tab: []
}>()

const text = defineModel<string>({ default: '' })

const slots = useSlots()

/**
 * Read on each render and keypress, not cached: slots are not reactive, so a
 * `computed` would keep its first value.
 *
 * Tab is only taken when a `#proposal` slot was passed. The component can see
 * that a slot exists, not what it rendered, so a host that passes an empty
 * proposal keeps Tab's native meaning by not passing the slot.
 */
const hasProposal = (): boolean => Boolean(slots.proposal)

const input = ref<HTMLInputElement | null>(null)

/**
 * Put the caret back in the field.
 *
 * `autofocus` fires once, on mount. A host that keeps the bar up across a
 * commit empties the text without remounting anything, and whatever had focus
 * inside the proposal is gone with it — so the host asks for the caret back.
 */
function focus(): void {
  input.value?.focus()
}

defineExpose({ focus })

/** The default `⇥` hint is dropped while Tab is not claimed. */
function shownHints(): DsCaptureHint[] {
  return props.hints === DEFAULT_CAPTURE_HINTS && !hasProposal()
    ? props.hints.filter((hint) => hint.keys !== '⇥')
    : props.hints
}

/** One `DsKbd` per key, so a hint with two ways to it renders two chips. */
function keysOf(hint: DsCaptureHint): string[] {
  return Array.isArray(hint.keys) ? hint.keys : [hint.keys]
}

const confidenceWord = computed<string | null>(() => {
  const value = props.confidence
  if (value === null || value === undefined) return null
  if (value < 0.5) return 'unsure'
  if (value < 0.85) return 'likely'
  return 'sure'
})

const confidenceNumber = computed<string | null>(() =>
  props.confidence === null || props.confidence === undefined ? null : props.confidence.toFixed(2),
)

// Arrows cycle the alternatives, but only unmodified: ⌘↑/⌥↓/⇧↑ are text
// navigation inside the field this is bound to, and taking them makes the
// capture field behave unlike every other input on the machine. Enter and
// Escape stay modifier-blind except for the one modifier that means
// something here — ⌘Enter, which commits and stays.
function onKeydown(event: KeyboardEvent): void {
  if (isImeKeydown(event)) {
    // An Escape that cancels a composition is not one for a dialog around the bar.
    if (event.key === 'Escape') event.stopPropagation()
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    // Auto-repeat from a held key must not commit the same entry again.
    if (event.repeat) return
    if (event.metaKey || event.ctrlKey) emit('submit-stay')
    else emit('submit')
  } else if (event.key === 'Escape') {
    // NOT prevented, unlike every other key taken here. Reka's dismissable
    // layer — what `DsDialogBlur` and `UModal` close on — emits `dismiss` only
    // for an Escape that reaches its window listener UNPREVENTED, and this
    // handler runs at the target phase, long before the event gets there.
    // Preventing it disarms Escape for the whole dialog, leaving a bar inside
    // one closable only by a host that remembered to wire `@escape`. The emit
    // is the app-level signal; dismissal stays the dialog's own.
    emit('escape')
  } else if (event.key === 'ArrowDown' && isUnmodifiedKey(event)) {
    event.preventDefault()
    emit('cycle', 1)
  } else if (event.key === 'ArrowUp' && isUnmodifiedKey(event)) {
    event.preventDefault()
    emit('cycle', -1)
  } else if (event.key === 'Tab' && isUnmodifiedKey(event) && hasProposal()) {
    // Prevented so the host moves focus itself: the fields are its markup,
    // and the browser's next tab stop is whatever follows this component.
    // Forward Tab only — `tab` carries no direction, so taking ⇧Tab too would
    // shove a user trying to leave the field BACKWARDS into the proposal, with
    // nothing left to reverse out with.
    event.preventDefault()
    emit('tab')
  }
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2">
    <div
      class="flex h-(--ds-control-h-md) items-center gap-2 rounded-(--ds-radius-sm) border border-(--ds-border) bg-(--ds-bg-surface) px-2.5 focus-within:border-(--ds-accent)"
    >
      <span v-if="$slots.leading" class="flex shrink-0 items-center text-(--ds-text-muted)">
        <slot name="leading" />
      </span>
      <input
        ref="input"
        v-model="text"
        type="text"
        :aria-label="label"
        class="min-w-0 flex-1 border-0 bg-transparent p-0 text-sm text-(--ds-text-primary) outline-none placeholder:text-(--ds-text-muted)"
        :class="focusRing"
        :placeholder="placeholder"
        :autofocus="autofocus"
        @keydown="onKeydown"
      />
      <UIcon
        v-if="busy"
        name="i-lucide-loader-circle"
        class="size-3.5 shrink-0 animate-spin text-(--ds-text-muted)"
        role="img"
        aria-label="Interpreting"
      />
      <span
        v-else-if="confidenceWord"
        class="ds-text-caption flex shrink-0 items-baseline gap-1 text-(--ds-text-muted)"
      >
        {{ confidenceWord }}
        <span class="tabular-nums text-(--ds-text-secondary)">{{ confidenceNumber }}</span>
      </span>
    </div>

    <div v-if="$slots.proposal" class="min-w-0">
      <slot name="proposal" />
    </div>

    <!-- A grid, not a wrapping row. The hints do not fit one line at the
         surface's width, and a wrapped flex row leaves a short ragged
         remainder under a full one. Auto-fit columns put the overflow in a
         second row that lines up with the first, and drop to two columns
         and then one as the surface narrows. -->
    <div
      v-if="shownHints().length > 0"
      class="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] items-center gap-x-3 gap-y-1.5"
    >
      <span
        v-for="hint in shownHints()"
        :key="keysOf(hint).join('')"
        class="ds-text-caption flex items-center gap-1 whitespace-nowrap text-(--ds-text-muted)"
      >
        <template v-for="(key, index) in keysOf(hint)" :key="key">
          <span v-if="index > 0">or</span>
          <DsKbd>{{ key }}</DsKbd>
        </template>
        {{ hint.label }}
      </span>
    </div>
  </div>
</template>
