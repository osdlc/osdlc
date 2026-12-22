<script setup lang="ts">
// @experimental
// `DsFieldRow` — a stacked form field: label (with an optional info
// popover) above, the caller's control below at full width, helper text
// last. For any entity-editing surface that shows a field backed by a
// named storage key.
//
// The row layout, not a bare label, because the info affordance, the
// required marker and the storage note all attach to the label — a
// caller composing those by hand ends up re-deriving this exact markup.
// `DsSettingRow` stays the settings-page layout (label left, control
// right, both truncating); this is the form-column layout (label above,
// control at full width, nothing truncates).
//
// Booleans stay out of this: a switch under a lone label reads as a
// broken row. A switch is a short label beside a small control, which a
// horizontal row (`DsSettingRow`) already fits.
//
// Do NOT bake in where the value is stored (frontmatter, a database
// column, …) — `storedAs` shows the literal key with generic wording
// ("Stored as `<key>`"). A caller needing its own sentence composes it
// into `help` or `note` instead.
//
// `docHref` is a plain route string, not a help-button component import: this
// package sits below any app frame in the layer stack and must not
// learn the word "help" or the `/help?doc=` addressing scheme. A caller
// that wants a deep link builds the address itself (`fieldSpec.ts`'s
// `fieldRowProps` is agent-pants' own builder) and hands over the result.
// Rendered as `NuxtLink` — the framework's own router-aware anchor, the
// same choice `DsListRow` makes for its own row-covering link — so the
// popover's link still produces a real `<a href>` without this component
// reaching for a host-specific router composable. Clicking it closes the
// popover: the destination is a full manual page, and leaving a transient
// popover open behind it reads as a stuck control rather than a finished
// interaction.
//
// The description is also the group's `aria-describedby`.
//
// Consumes: `--ds-*` tokens, `UPopover`/`UIcon` (Nuxt UI).
import { ref, useId } from 'vue'

withDefaults(
  defineProps<{
    /** Field label, the key's own spelling. */
    label: string
    /** Helper text under the control, always visible. */
    description?: string
    /** Help text for the info popover — what the field does. */
    help?: string
    /** The field's storage key, shown verbatim as "Stored as `<key>`". */
    storedAs?: string
    /** An extra popover line for a caller-local, non-shared field. */
    note?: string
    /** Marks the field required — a marker beside the label, not validation. */
    required?: boolean
    /** Route to a fuller reference page. Shown as a "Learn more" link in the popover. */
    docHref?: string
  }>(),
  {
    description: undefined,
    help: undefined,
    storedAs: undefined,
    note: undefined,
    required: false,
    docHref: undefined,
  },
)

defineSlots<{
  /**
   * The control, which has no name of its own in the row: `labelledBy` is the
   * label's id, for its `aria-labelledby`; `describedBy` the description's id,
   * or undefined, for its `aria-describedby`.
   */
  default?: (props: { labelledBy: string; describedBy: string | undefined }) => unknown
}>()

const popoverOpen = ref(false)
const labelId = useId()
const descriptionId = useId()
</script>

<template>
  <!--
    A labelled group, not a bare div. The label is a `span` rather than a
    `<label for>` because the slot may hold a composite control with no
    single focusable element to point at — a tag input, a three-mode
    selector — and a `for` naming the wrong one is worse than none.
    `role="group"` with the same text carries the association for a
    screen reader, and it is what lets a test address a field by the key
    it is editing rather than by its position.
  -->
  <div
    class="flex min-w-0 flex-col gap-1"
    role="group"
    :aria-label="required ? `${label} (required)` : label"
    :aria-describedby="description ? descriptionId : undefined"
  >
    <div class="flex items-center gap-1">
      <span :id="labelId" class="text-[13px] font-medium text-(--ds-text-primary)">
        {{ label }}
      </span>
      <span v-if="required" aria-hidden="true" class="text-(--ds-status-error-ink)">*</span>
      <UPopover
        v-if="help || storedAs || note || docHref"
        v-model:open="popoverOpen"
        :content="{ align: 'start' }"
      >
        <button
          type="button"
          class="flex shrink-0 items-center justify-center rounded p-0.5 text-(--ds-text-secondary) hover:bg-(--ds-bg-hover) hover:text-(--ds-text-primary)"
          :aria-label="`About ${label}`"
        >
          <UIcon name="i-lucide-info" class="size-3.5" />
        </button>

        <template #content>
          <div class="w-56 p-2" role="group" :aria-label="`About ${label}`">
            <p v-if="help" class="m-0 mb-1 text-xs text-(--ds-text-primary)">{{ help }}</p>
            <p v-if="storedAs" class="m-0 text-xs text-(--ds-text-secondary)">
              Stored as
              <code class="rounded bg-(--ds-bg-base) px-1 font-mono text-[11px]">
                {{ storedAs }}
              </code>
            </p>
            <p v-if="note" class="m-0 mt-1 text-xs text-(--ds-text-secondary)">{{ note }}</p>
            <NuxtLink
              v-if="docHref"
              :to="docHref"
              class="mt-1 inline-block text-xs text-(--ds-accent-text) hover:underline"
              @click="popoverOpen = false"
            >
              Learn more
            </NuxtLink>
          </div>
        </template>
      </UPopover>
    </div>
    <slot :labelled-by="labelId" :described-by="description ? descriptionId : undefined" />
    <p v-if="description" :id="descriptionId" class="m-0 text-xs text-(--ds-text-secondary)">
      {{ description }}
    </p>
  </div>
</template>
