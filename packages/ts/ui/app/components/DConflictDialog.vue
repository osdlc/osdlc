<script setup lang="ts">
// `DConflictDialog` — the refusal/conflict modal for a write that could not
// proceed (`ok: false` plus a reason): a CAS mismatch, a name or path
// collision, a partial-failure report.
//
// Unlike `DConfirmDialog`, each caller mounts its own instance with
// `v-model:open` and supplies its way-forward buttons through the `actions`
// slot. A refusal never gets a `rememberKey`. ../../docs/confirmations.md
// ("DConflictDialog: a refusal is not a question") gives the reasons.
//
// `title` also goes to `UModal` itself: the visible `<h3>` inside `#content`
// cannot give the modal an accessible name.
//
// Consumes: STATUS_LABELS, STATUS_WASH, statusInkVar (`--d-status-*-wash`,
// `--d-status-*-ink`), `--d-text-*`, `--d-border`, `--d-bg-surface`,
// `--d-radius-sm`, DIconButton.
import { computed } from 'vue'
import { STATUS_LABELS, STATUS_WASH, statusInkVar, type StatusKind } from '../utils/dSemantics'
import DIconButton from './DIconButton.vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    title?: string
    /** What happened and why nothing was written. */
    reason: string
    /** Extra lines — a colliding path, the files a partial failure left
     * untouched, … — rendered as a monospace block below `reason`. */
    details?: string[]
    /** Defaults to 'error': every case this dialog exists for IS a refusal. */
    status?: StatusKind
  }>(),
  { title: undefined, details: () => [], status: 'error' },
)

const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
})

// design-system.md §2c's wash/ink pair, the same map `DToast` uses for its
// status glyph. `neutral` has no wash token in the system and is not a
// case this dialog is for, so it is left out rather than given a fallback
// that would look intentional.
const STATUS_ICON: Partial<Record<StatusKind, string>> = {
  success: 'i-lucide-check-circle',
  warning: 'i-lucide-triangle-alert',
  error: 'i-lucide-x-circle',
  info: 'i-lucide-info',
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :title="title ?? STATUS_LABELS[status]"
    :ui="{ content: 'sm:max-w-md' }"
  >
    <template #content>
      <div class="flex flex-col gap-4 p-4">
        <div class="flex items-start gap-3" role="alertdialog" aria-modal="true">
          <span
            v-if="STATUS_ICON[status]"
            class="flex size-8 shrink-0 items-center justify-center rounded-full"
            :style="{ backgroundColor: `var(${STATUS_WASH[status]})` }"
          >
            <UIcon
              :name="STATUS_ICON[status]!"
              class="size-4"
              :style="{ color: statusInkVar(status) }"
            />
          </span>
          <div class="min-w-0 flex-1">
            <h3 class="text-sm font-semibold text-(--d-text-primary)">
              {{ title ?? STATUS_LABELS[status] }}
            </h3>
            <p class="mt-1 text-xs text-(--d-text-secondary)">{{ reason }}</p>
            <div
              v-if="details.length"
              class="mt-2 rounded-(--d-radius-sm) border border-(--d-border) bg-(--d-bg-surface) p-2 font-mono text-xs text-(--d-text-secondary)"
            >
              <p v-for="line in details" :key="line" class="m-0">{{ line }}</p>
            </div>
          </div>
          <DIconButton
            icon="i-lucide-x"
            ariaLabel="Close"
            intent="ghost"
            size="xs"
            @click="isOpen = false"
          />
        </div>
        <div v-if="$slots.actions" class="flex justify-end gap-2">
          <slot name="actions" />
        </div>
      </div>
    </template>
  </UModal>
</template>
