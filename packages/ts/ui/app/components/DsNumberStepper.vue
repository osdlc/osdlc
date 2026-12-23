<script setup lang="ts">
// @experimental
// `DsNumberStepper` — a number field that shows the person's unit and emits
// the model's. `modelValue` is always canonical (grams, metres, seconds, a
// count, an RPE); `unit` is only what the field displays. A page never
// converts.
//
// Typed text goes through `parseQuantity`, so `60kg`, `135lb`, `2:30` and
// `5k` all land whatever the field is showing. Text that reads as no number
// stays in the box, unwritten (`unreadable`). `↑`/`↓` and the side
// buttons step by `step`, which is expressed in the DISPLAY unit because that
// is what a step means — a 2.5 lb plate, a 1 kg plate, one rep, half an RPE
// point, five seconds.
//
// Do NOT use for a free number with no unit and no sensible step (`DsInput`
// with `type="number"`), or for a value the model stores in the unit shown
// (there is nothing to convert, so the extra prop is a lie).
//
// Consumes: parseQuantity, displayQuantity, DsIconButton, focusRing,
// `--ds-*` tokens.
import { computed, ref, useAttrs, watch, type StyleValue } from 'vue'

import DsIconButton from './DsIconButton.vue'
import { focusRing } from '../utils/dsSemantics'
import {
  CANONICAL_PRECISION,
  displayQuantity,
  parseQuantity,
  type CanonicalUnit,
} from '../utils/parseQuantity'

const props = withDefaults(
  defineProps<{
    /** What the model stores. The emitted value is always in this unit. */
    canonical: CanonicalUnit
    /**
     * The unit on screen, e.g. `kg`, `lb`, `km`. Empty for counts and RPE. A
     * unit the canonical quantity has no factor for (`s` or `bpm` on a count)
     * is a label only: values are shown and read without conversion.
     */
    unit?: string
    /** One press of `↑` or `+`, in the display unit. */
    step?: number
    /**
     * Decimals the display is rounded to. Default 3, which is the conversion's
     * own precision; a field whose unit is spoken to one decimal — a kilo, a
     * pound — passes 1 so a converted gram count reads `132.3`, not `132.299`.
     */
    precision?: number
    /** Bounds, in the canonical unit. */
    min?: number
    max?: number
    label?: string
    placeholder?: string
    /**
     * Dims the control and sets `aria-disabled` on its frame, so its unit and its text are
     * inactive to axe as well (WCAG 1.4.3 exempts inactive components from contrast).
     */
    disabled?: boolean
  }>(),
  {
    unit: '',
    step: 1,
    precision: 3,
    min: undefined,
    max: undefined,
    label: undefined,
    placeholder: undefined,
    disabled: false,
  },
)

const model = defineModel<number | null>({ default: null })

const emit = defineEmits<{
  /**
   * On each commit: whether the box keeps text that reads as no number, which is not written. Also
   * `false` when a step or a new `modelValue` replaces such text.
   */
  unreadable: [unreadable: boolean]
}>()

/** The last `unreadable` sent. */
let isUnreadable = false
function reportUnreadable(value: boolean): void {
  isUnreadable = value
  emit('unreadable', value)
}

// `class` and `style` describe the box, so they stay on the wrapper;
// everything else a caller passes — `data-*`, `name`, `id`, a listener —
// describes the control, so it lands on the `input`. Without the split a
// test hook or a form name would sit on a div that has no value to read.
// The component's own `type` and `aria-label` are bound after these and win:
// the accessible name comes from the `label` prop, not from an attribute.
defineOptions({ inheritAttrs: false })
const attrs = useAttrs()
const wrapperClass = computed(() => attrs.class as string | undefined)
const wrapperStyle = computed(() => attrs.style as StyleValue | undefined)
const controlAttrs = computed(() => {
  const { class: _class, style: _style, ...rest } = attrs
  return rest
})

/** What the field is showing, as typed. Only committed text reaches `model`. */
const text = ref('')

/**
 * Whether the person has typed since the field was last written from the
 * model. Untouched text is the rounded display of the stored value, and
 * reading it back would replace 61235 g with 61200 g just for focusing the
 * field; text the person typed, even the same digits, is an edit.
 */
const edited = ref(false)

/** The canonical value, converted and rounded to `precision` decimals. */
function asShown(value: number): number {
  const scale = 10 ** props.precision
  return Math.round(displayQuantity(value, props.canonical, props.unit) * scale) / scale
}

/** The canonical value as a display number, or `null` when unset. */
const shown = computed<number | null>(() => (model.value === null ? null : asShown(model.value)))

watch(
  shown,
  (value) => {
    text.value = value === null ? '' : String(value)
    edited.value = false
    if (isUnreadable) reportUnreadable(false)
  },
  { immediate: true },
)

function clamp(value: number): number {
  const low = props.min === undefined ? value : Math.max(props.min, value)
  return props.max === undefined ? low : Math.min(props.max, low)
}

function commit(): void {
  if (!text.value.trim()) {
    model.value = null
  } else if (!edited.value && model.value !== null) {
    // Nothing typed: keep the stored value, only pulling it into bounds.
    model.value = clamp(model.value)
  } else {
    const parsed = parseQuantity(text.value, props.canonical, props.unit)
    if (parsed === null) {
      reportUnreadable(true)
      return
    }
    const next = clamp(parsed)
    model.value = next
    // Rewrite the field from the committed value, so `135lb` becomes `61.235`
    // in a kg field and the person can see what was stored.
    text.value = String(asShown(next))
    edited.value = false
  }
  reportUnreadable(false)
}

/** `value` moved to the next canonical value the model can hold, up (1) or down (-1). */
function nextCanonical(value: number, direction: number): number {
  const scale = 10 ** CANONICAL_PRECISION[props.canonical]
  // Rounded first, so float noise in 1.1 * 10 is not taken for a fraction.
  const units = Math.round(value * scale * 1e6) / 1e6
  return (direction > 0 ? Math.floor(units) + 1 : Math.ceil(units) - 1) / scale
}

/**
 * Step in the display unit, then convert back. Stepping the canonical value
 * instead would make a 2.5 lb press move a kg field by an odd fraction.
 *
 * Steps from the field's text when it was edited and reads, since the arrow
 * keys do not commit it first: stepping the stored value would throw the
 * typed one away.
 *
 * A step smaller than the canonical rounding (a foot, on whole metres) moves
 * by one canonical unit, since rounding would put it back where it started.
 */
function nudge(direction: number): void {
  const typedDiffers = text.value !== (shown.value === null ? '' : String(shown.value))
  const typed =
    typedDiffers && text.value.trim()
      ? parseQuantity(text.value, props.canonical, props.unit)
      : null
  const from = typed !== null ? asShown(typed) : (shown.value ?? 0)
  // Rounded because binary floats turn 0.1 + 0.2 into 0.30000000000000004,
  // and that string is what would land in the field.
  const next = Math.round((from + direction * props.step) * 1e6) / 1e6
  const canonical = parseQuantity(String(next), props.canonical, props.unit)
  if (canonical === null) return
  const base = typed ?? model.value ?? 0
  const sign = Math.sign(direction * props.step)
  const moved = sign === 0 || (canonical - base) * sign > 0
  const stepped = clamp(moved ? canonical : nextCanonical(base, sign))
  model.value = stepped
  // Edited text is replaced by the stepped value, as commit() does. The
  // `shown` watcher cannot be left to it: a step from typed text can land on
  // the stored value, so `shown` never changes, and a parent that writes its
  // `v-model` back later would leave the typed text up until then.
  if (typedDiffers) {
    text.value = String(asShown(stepped))
    edited.value = false
  }
  if (isUnreadable) reportUnreadable(false)
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    nudge(1)
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    nudge(-1)
  } else if (event.key === 'Enter') {
    commit()
  }
}
</script>

<template>
  <div
    class="flex h-(--ds-control-h-sm) items-center gap-1 rounded-(--ds-radius-sm) border border-(--ds-border) bg-(--ds-bg-surface) pr-1 pl-2 focus-within:border-(--ds-accent)"
    :class="[disabled ? 'opacity-50' : '', wrapperClass]"
    :aria-disabled="disabled ? 'true' : undefined"
    :style="wrapperStyle"
  >
    <input
      v-model="text"
      v-bind="controlAttrs"
      type="text"
      inputmode="decimal"
      :aria-label="label"
      class="w-full min-w-0 flex-1 border-0 bg-transparent p-0 text-right text-xs tabular-nums text-(--ds-text-primary) outline-none placeholder:text-(--ds-text-muted)"
      :class="focusRing"
      :placeholder="placeholder"
      :disabled="disabled"
      @input="edited = true"
      @keydown="onKeydown"
      @blur="commit"
    />
    <span v-if="unit" class="shrink-0 text-[11px] text-(--ds-text-muted)">{{ unit }}</span>
    <DsIconButton
      icon="i-lucide-minus"
      size="xs"
      :ariaLabel="`Down by ${props.step}${unit}`"
      :disabled="disabled"
      @click="nudge(-1)"
    />
    <DsIconButton
      icon="i-lucide-plus"
      size="xs"
      :ariaLabel="`Up by ${props.step}${unit}`"
      :disabled="disabled"
      @click="nudge(1)"
    />
  </div>
</template>
