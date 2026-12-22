<script setup lang="ts">
// @experimental
// `DsListRow` — a single dense row inside a `DsRowList`: optional status dot
// or leading icon, a title, optional secondary meta text, and a trailing
// slot for actions/values. Use for flat scannable lists (queues, recent
// items, settings rows). Do NOT use for tabular/columnar data — reach for `DsTable`
// instead, and do NOT use for menu/command items — reach for a dedicated
// menu-row component.
// In a `divided` `DsRowList` the row is flush: no border, no radius and no
// surface of its own, and the panel's inset (`px-4`) as its padding.
// Consumes: focusRingCompact, `--ds-*` tokens. The dot rides the
// `--ds-status-*` tokens directly (see below), not the STATUS_COLORS map.
import { computed, inject, resolveComponent } from 'vue'
import { focusRingCompact, type StatusKind } from '../utils/dsSemantics'
import { DS_ROW_LIST_DIVIDED } from './DsRowList.vue'

const props = withDefaults(
  defineProps<{
    /** Row headline. Prefer this prop for plain text; use the default slot for markup. */
    title?: string
    /** Secondary text under the title (e.g. subtitle, path, timestamp). */
    subtitle?: string
    /** Renders a small status dot ahead of the title when set. */
    status?: StatusKind
    /** Right-aligned single-line meta text (e.g. "3m ago"). Prefer the `trailing` slot for richer content. */
    meta?: string
    /** Renders as a keyboard/mouse-interactive row (hover wash, focus ring, pointer cursor). */
    interactive?: boolean
    /**
     * Route target. When set and not `disabled`, the row IS a real anchor
     * (`<NuxtLink>`): the SSR HTML carries an `<a href>` covering the whole
     * row, so cmd/ctrl-click and middle-click open a new tab natively.
     * Interactive styling applies automatically; the manual tabindex/role/
     * keydown affordances stand down (the anchor is natively
     * focusable/activatable). The `<li>` stays the direct child of
     * `DsRowList`'s `<ul>`. Keep navigation out of the caller — this component
     * just declares the link.
     *
     * A `disabled` link row renders the plain `<li>` instead: there is no
     * `disabled` attribute for an anchor, and an anchor that stays in the DOM
     * still navigates on click, Enter and cmd-click whatever handlers say.
     */
    to?: string | object
    /** Marks the row as the current selection (accent wash, `aria-current`). */
    selected?: boolean
    disabled?: boolean
  }>(),
  {
    title: undefined,
    subtitle: undefined,
    status: undefined,
    meta: undefined,
    interactive: false,
    to: undefined,
    selected: false,
    disabled: false,
  },
)

const emit = defineEmits<{ click: [event: MouseEvent] }>()

// A caller's attributes (a `data-*` hook, a class) land on the row, not on a wrapping `<li>`.
defineOptions({ inheritAttrs: false })

const NuxtLink = resolveComponent('NuxtLink')

// A link row, or an interactive one, is an `<li>` wrapping the element that is
// the row: a `role` on the `<li>` itself would take away its `listitem` role, and
// a list may hold only list items.
const isLink = computed(() => props.to != null && !props.disabled)
const wrapped = computed(() => isLink.value || props.interactive)
const rowAttrs = computed(() =>
  isLink.value ? { to: props.to } : { role: 'button', tabindex: props.disabled ? undefined : 0 },
)

// A `role="button"` row activates on Enter and on Space. Only the row itself
// takes Space: on a control in the `trailing` slot it is that control's. An
// anchor activates itself.
function onKey(event: KeyboardEvent): void {
  if (isLink.value || event.target !== event.currentTarget) return
  if (event.key === ' ') event.preventDefault()
  if (!props.disabled) emit('click', event as unknown as MouseEvent)
}

// Status dot color rides the same --ds-status-* tokens as everything else;
// 'neutral' has no dedicated status token so it borrows the muted-text one.
const DOT_CLASS: Record<StatusKind, string> = {
  success: 'bg-(--ds-status-success)',
  warning: 'bg-(--ds-status-warning)',
  error: 'bg-(--ds-status-error)',
  info: 'bg-(--ds-status-info)',
  neutral: 'bg-(--ds-text-muted)',
}

const dotClass = computed(() => (props.status ? DOT_CLASS[props.status] : ''))

// A `to` link is interactive by construction; callers need not also pass `interactive`.
const isInteractive = computed(() => props.interactive || props.to != null)

// Outside a `DsRowList`, or in a plain one, the row draws its own border.
const dividedRef = inject(DS_ROW_LIST_DIVIDED, undefined)
const divided = computed(() => dividedRef?.value ?? false)

const surfaceClass = computed(() => {
  if (divided.value) return ['px-4 py-2.5', props.selected ? 'bg-(--ds-accent)/10' : '']
  return [
    'rounded-(--ds-radius-sm) border px-3 py-2',
    props.selected
      ? 'border-(--ds-accent)/40 bg-(--ds-accent)/10'
      : 'border-(--ds-border) bg-(--ds-bg-surface)',
  ]
})

const rootClass = computed(() => [
  'flex items-center gap-2.5 text-sm transition-colors',
  surfaceClass.value,
  props.to != null ? 'no-underline text-inherit' : '',
  isInteractive.value && !props.disabled ? 'cursor-pointer hover:bg-(--ds-bg-hover)' : '',
  props.disabled ? 'opacity-50' : '',
  isInteractive.value ? focusRingCompact : '',
])
</script>

<template>
  <!-- In a divided list the `<li>` is a block: the list's rule is its border, which a
       `contents` box does not draw. -->
  <li v-if="wrapped" :class="divided ? 'block' : 'contents'">
    <component
      :is="isLink ? NuxtLink : 'div'"
      v-bind="{ ...$attrs, ...rowAttrs }"
      :class="rootClass"
      :aria-disabled="disabled || undefined"
      :aria-current="selected || undefined"
      @click="!disabled && $emit('click', $event)"
      @keydown.enter="onKey"
      @keydown.space="onKey"
    >
      <span v-if="status" class="size-2 shrink-0 rounded-full" :class="dotClass" />
      <span v-if="$slots.leading" class="flex shrink-0 items-center text-(--ds-text-secondary)">
        <slot name="leading" />
      </span>

      <span class="min-w-0 flex-1">
        <span class="block truncate font-medium text-(--ds-text-primary)">
          <slot>{{ title }}</slot>
        </span>
        <span
          v-if="subtitle || $slots.subtitle"
          class="block truncate text-xs text-(--ds-text-secondary)"
        >
          <slot name="subtitle">{{ subtitle }}</slot>
        </span>
      </span>

      <span
        v-if="meta || $slots.meta"
        class="shrink-0 whitespace-nowrap text-xs text-(--ds-text-muted) tabular-nums"
      >
        <slot name="meta">{{ meta }}</slot>
      </span>
      <span v-if="$slots.trailing" class="flex shrink-0 items-center gap-1.5">
        <slot name="trailing" />
      </span>
    </component>
  </li>

  <li
    v-else
    v-bind="$attrs"
    :class="rootClass"
    :aria-disabled="disabled || undefined"
    :aria-current="selected || undefined"
    @click="!disabled && $emit('click', $event)"
  >
    <span v-if="status" class="size-2 shrink-0 rounded-full" :class="dotClass" />
    <span v-if="$slots.leading" class="flex shrink-0 items-center text-(--ds-text-secondary)">
      <slot name="leading" />
    </span>

    <span class="min-w-0 flex-1">
      <span class="block truncate font-medium text-(--ds-text-primary)">
        <slot>{{ title }}</slot>
      </span>
      <span
        v-if="subtitle || $slots.subtitle"
        class="block truncate text-xs text-(--ds-text-secondary)"
      >
        <slot name="subtitle">{{ subtitle }}</slot>
      </span>
    </span>

    <span
      v-if="meta || $slots.meta"
      class="shrink-0 whitespace-nowrap text-xs text-(--ds-text-muted) tabular-nums"
    >
      <slot name="meta">{{ meta }}</slot>
    </span>
    <span v-if="$slots.trailing" class="flex shrink-0 items-center gap-1.5">
      <slot name="trailing" />
    </span>
  </li>
</template>
