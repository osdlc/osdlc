<script setup lang="ts">
// @experimental
// `DsDateTimeInput` — a timestamp field that takes what people type: `-1d`,
// `yesterday 7pm`, `19:30`, `2026-09-07T07:30`. It reads them in the
// person's timezone and emits ISO8601 UTC, so a day boundary follows the
// person rather than the device.
//
// Text-first, on purpose. There is no calendar popover: a capture screen asks
// for a time several times a minute, and reaching for a grid of dates to say
// "an hour ago" is slower than typing it. A page that needs a calendar can
// put one beside this field.
//
// Do NOT use for a date with no time (there is no date-only mode; pass a
// date and this stores midnight in the zone) or for a duration
// (`DsNumberStepper` with `canonical="seconds"`).
//
// `unreadable` says on each commit whether the field keeps text it could not
// read, and is `false` once such text is replaced or removed with the field.
// `describedby` and `invalid` are for a host that shows its own error.
//
// Consumes: parseWhen, formatZonedWhen, DsIconButton, focusRing,
// `.ds-text-caption` (the zone/weekday hint), `--ds-*` tokens.
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import DsIconButton from './DsIconButton.vue'
import { focusRing } from '../utils/dsSemantics'
import { formatZonedWhen, parseWhen } from '../utils/parseWhen'

const props = withDefaults(
  defineProps<{
    /** IANA timezone the text is read in, e.g. the person's `America/Chicago`. */
    timezone: string
    /** Accessible name for the field. */
    label?: string
    placeholder?: string
    disabled?: boolean
    /** Ids for the field's `aria-describedby`, such as the host's error text. */
    describedby?: string
    /** The host refuses the value: the field is marked invalid, as it is for text it cannot read. */
    invalid?: boolean
  }>(),
  {
    label: 'When',
    placeholder: 'now, -1d, yesterday 7pm, 19:30',
    disabled: false,
    describedby: undefined,
    invalid: false,
  },
)

/** ISO8601 UTC to the second, or `null` when unset. */
const model = defineModel<string | null>({ default: null })

const emit = defineEmits<{
  /**
   * On each commit: whether the field keeps text that reads as no time, which is not written. Also
   * `false` when "Set to now" or a new `modelValue` replaces such text, or the field is removed
   * with it.
   */
  unreadable: [unreadable: boolean]
}>()

const text = ref('')
/** The field holds text that reads as no time: the last `unreadable` sent. */
const isUnreadable = ref(false)
function reportUnreadable(value: boolean): void {
  isUnreadable.value = value
  emit('unreadable', value)
}
/** The field is being removed. */
let gone = false
// The text goes with the field, so a parent must not go on refusing it.
onBeforeUnmount(() => {
  gone = true
  if (isUnreadable.value) emit('unreadable', false)
})
/**
 * Whether the person has typed since the field was last written from the
 * model. Untouched text is not read back: in the repeated fall-back hour the
 * wall clock it shows is ambiguous, and `parseWhen` would pick the first
 * occurrence, an hour before the stored instant.
 */
const edited = ref(false)

/**
 * The text last written from the model. Reading it back need not give the
 * same instant (see `edited`), so `commit` skips text left alone.
 */
let synced = ''

watch(
  [model, () => props.timezone],
  ([value, timezone], previous) => {
    const dirty = text.value !== synced
    synced = value ? formatZonedWhen(value, timezone) : ''
    // A zone-only change keeps uncommitted text; commit reads it in the new zone.
    if (dirty && previous && previous[0] === value) return
    text.value = synced
    if (isUnreadable.value) reportUnreadable(false)
    edited.value = false
  },
  { immediate: true },
)

/** Commit `text`. Unreadable text stays put and the field says so. */
function commit(): void {
  // Chrome blurs a focused field it removes. That is no commit: Escape may have closed the edit.
  if (gone) return
  // Text left as the model last wrote it is not read back (see `synced`).
  // Empty text is not that case: a stored value with no readable display
  // shows as empty, and blurring the empty field clears it.
  if (text.value.trim() && text.value === synced) {
    reportUnreadable(false)
    return
  }
  if (!text.value.trim()) {
    model.value = null
    reportUnreadable(false)
    return
  }
  if (!edited.value && model.value !== null) return
  const parsed = parseWhen(text.value, { timezone: props.timezone })
  if (parsed === null) {
    reportUnreadable(true)
    return
  }
  // Rewrites from the parsed instant, so `-1d` becomes the date it meant.
  write(parsed)
  reportUnreadable(false)
}

/** Set the model and show it. */
function write(iso: string): void {
  model.value = iso
  text.value = synced = formatZonedWhen(iso, props.timezone)
  edited.value = false
}

function setNow(): void {
  const now = parseWhen('now', { timezone: props.timezone })
  if (!now) return
  write(now)
  if (isUnreadable.value) reportUnreadable(false)
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter') {
    event.preventDefault()
    commit()
  }
}

/** The weekday the current value landed on — the half a date string hides. */
const weekday = computed<string>(() => {
  if (!model.value) return ''
  const instant = new Date(model.value)
  if (Number.isNaN(instant.getTime())) return ''
  return new Intl.DateTimeFormat('en-US', {
    timeZone: props.timezone,
    weekday: 'short',
  }).format(instant)
})

const hint = computed<string>(() => {
  if (isUnreadable.value)
    return 'Not a time. Try now, -1d, yesterday 7pm, 19:30 or 2026-09-07 07:30.'
  return weekday.value ? `${weekday.value} · ${props.timezone}` : props.timezone
})
</script>

<template>
  <div class="flex min-w-0 flex-col gap-1">
    <div
      class="flex h-(--ds-control-h-sm) items-center gap-1 rounded-(--ds-radius-sm) border bg-(--ds-bg-surface) pr-1 pl-2 focus-within:border-(--ds-accent)"
      :class="[
        isUnreadable || invalid ? 'border-(--ds-status-error)' : 'border-(--ds-border)',
        disabled ? 'opacity-50' : '',
      ]"
    >
      <UIcon name="i-lucide-calendar-clock" class="size-3.5 shrink-0 text-(--ds-text-muted)" />
      <input
        v-model="text"
        type="text"
        :aria-label="label"
        :aria-invalid="isUnreadable || invalid"
        :aria-describedby="describedby"
        class="min-w-0 flex-1 border-0 bg-transparent p-0 text-xs text-(--ds-text-primary) outline-none placeholder:text-(--ds-text-muted)"
        :class="focusRing"
        :placeholder="placeholder"
        :disabled="disabled"
        @input="edited = true"
        @keydown="onKeydown"
        @blur="commit"
      />
      <DsIconButton
        icon="i-lucide-clock"
        size="xs"
        ariaLabel="Set to now"
        :disabled="disabled"
        @click="setNow"
      />
    </div>
    <!-- Caption density and muted: the zone is chrome about how the text is
         read, not a second value competing with the field above it. -->
    <p
      class="ds-text-caption m-0"
      :class="isUnreadable ? 'text-(--ds-status-error-ink)' : 'text-(--ds-text-muted)'"
    >
      {{ hint }}
    </p>
  </div>
</template>
