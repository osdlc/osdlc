<script setup lang="ts">
// @experimental
// `DsSettingRow` — a label + description + trailing control row, meant to
// live inside `DsSurfaceSection` (primarily `layout="divided"`, where the
// section owns the divider lines and outer chrome; also works standalone
// or in `layout="padded"`, with `inset` false). The default slot renders the
// caller-supplied control (a Nuxt UI form control such as
// `USwitch`/`USelect`/`UButton`, or anything else) — `DsSettingRow` never
// imports Nuxt UI form controls itself, it only lays out
// label/description/control.
// Do NOT use for a generic list item — reach for `DsListRow` for that. Do
// NOT use as a form field with validation — this is presentational layout
// only; the control's own state/validation lives with the caller.
// Consumes: `--ds-*` tokens, `UIcon` (the busy spinner); no interactive
// affordance of its own, so no focusRing — the slotted control owns its own
// focus ring.
import { useId } from 'vue'

withDefaults(
  defineProps<{
    /** Row label (setting name). */
    label: string
    /** Secondary helper text under the label. */
    description?: string
    /**
     * Marks the row inactive: dims it and sets `aria-disabled` on the group (WCAG
     * 1.4.3 exempts inactive components from contrast). Disable the slotted control too.
     */
    disabled?: boolean
    /**
     * The row's own padding, a divided section's. False for a row in a body that is
     * padded already, such as `DsSurfaceSection`'s `layout="padded"`.
     */
    inset?: boolean
    /** Lets the label and the description wrap instead of truncating. */
    wrap?: boolean
    /**
     * A change is in flight: sets `aria-busy` on the group and draws a spinner before
     * the control. Keep the control enabled, so it keeps the keyboard's focus.
     */
    busy?: boolean
  }>(),
  { description: undefined, disabled: false, inset: true, wrap: false, busy: false },
)

defineSlots<{
  /**
   * The control. It takes its name from the row, which cannot name a control it
   * does not render: `labelledBy` is the label's id, for its `aria-labelledby`;
   * `describedBy` the description's id, or undefined, for its `aria-describedby`.
   */
  default?: (props: { labelledBy: string; describedBy: string | undefined }) => unknown
  /** Replaces the description's text; the description's id stays on it. */
  description?: () => unknown
  /** A line under the whole row, such as the error of the last change. */
  below?: () => unknown
}>()

const labelId = useId()
const descriptionId = useId()
</script>

<template>
  <div
    class="flex items-center"
    :class="[
      $slots.below ? 'flex-wrap gap-x-4 gap-y-1' : 'gap-4',
      { 'px-4 py-3': inset, 'opacity-50': disabled },
    ]"
    role="group"
    :aria-labelledby="labelId"
    :aria-disabled="disabled ? 'true' : undefined"
    :aria-busy="busy ? 'true' : undefined"
  >
    <div class="min-w-0 flex-1">
      <p
        :id="labelId"
        class="text-sm font-medium text-(--ds-text-primary)"
        :class="{ truncate: !wrap }"
      >
        {{ label }}
      </p>
      <p
        v-if="description || $slots.description"
        :id="descriptionId"
        class="mt-0.5 text-xs text-(--ds-text-secondary)"
        :class="{ truncate: !wrap }"
      >
        <slot name="description">{{ description }}</slot>
      </p>
    </div>

    <UIcon
      v-if="busy"
      name="i-lucide-loader-circle"
      class="size-4 shrink-0 animate-spin text-(--ds-text-muted)"
      aria-hidden="true"
    />
    <div class="flex shrink-0 items-center">
      <slot
        :labelled-by="labelId"
        :described-by="description || $slots.description ? descriptionId : undefined"
      />
    </div>

    <div v-if="$slots.below" class="basis-full">
      <slot name="below" />
    </div>
  </div>
</template>
