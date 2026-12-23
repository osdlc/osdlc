<script setup lang="ts">
// @experimental
// `DsConflictDialog` — the refusal/conflict modal for a write that could not
// proceed (`ok: false` plus a reason): a CAS mismatch, a name or path
// collision, a partial-failure report.
//
// Unlike `DsConfirmDialog`, each caller mounts its own instance with
// `v-model:open` and supplies its way-forward buttons through the `actions`
// slot. A refusal never gets a `rememberKey`. docs/guide/confirmations.md
// ("DsConflictDialog: a refusal is not a question") gives the reasons.
//
// Mounted from opening until its leave animation ends (useDialogMount), so it is above a dialog
// that was already open.
//
// `title` also goes to `UModal` itself: the visible `<h3>` inside `#content`
// cannot give the modal an accessible name.
//
// Consumes: STATUS_LABELS, STATUS_WASH, statusInkVar (`--ds-status-*-wash`,
// `--ds-status-*-ink`), `--ds-text-*`, `--ds-border`, `--ds-bg-surface`,
// `--ds-radius-sm`, DsIconButton, useCloseWatcher.
import { computed } from 'vue'
import { useCloseWatcher } from '../composables/useCloseWatcher'
import { useDialogMount } from '../composables/useDialogMount'
import { STATUS_LABELS, STATUS_WASH, statusInkVar, type StatusKind } from '../utils/dsSemantics'
import { escapeToWatcher } from '../utils/overlay/escapeToWatcher'
import { keepOpenOnToastPress } from '../utils/overlay/toastPress'
import DsIconButton from './DsIconButton.vue'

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
  set: (value: boolean) => {
    if (!value && escape.leaveToWatcher()) return
    emit('update:open', value)
  },
})
// Android's back button or gesture closes it, and not a dialog under it; Escape also reaches the
// watcher (see useCloseWatcher).
const escape = escapeToWatcher(
  useCloseWatcher(
    () => props.open,
    () => emit('update:open', false),
  ),
)
const { mounted, afterLeave } = useDialogMount(() => props.open)
// Cast: the modal's content prop type lists no listeners.
const content = {
  onEscapeKeyDown: escape.onEscapeKeyDown,
  onPointerDownOutside: keepOpenOnToastPress,
} as never

// design-system.md §2c's wash/ink pair, the same map `DsToast` uses for its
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
    v-if="mounted"
    v-model:open="isOpen"
    :title="title ?? STATUS_LABELS[status]"
    :content="content"
    :ui="{ overlay: 'z-50', content: 'z-50 sm:max-w-md' }"
    @after:leave="afterLeave"
  >
    <template #content>
      <div class="flex flex-col gap-4 p-4">
        <div class="flex items-start gap-3">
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
            <h3 class="text-sm font-semibold text-(--ds-text-primary)">
              {{ title ?? STATUS_LABELS[status] }}
            </h3>
            <p class="mt-1 text-xs text-(--ds-text-secondary)">{{ reason }}</p>
            <div
              v-if="details.length"
              class="mt-2 rounded-(--ds-radius-sm) border border-(--ds-border) bg-(--ds-bg-surface) p-2 font-mono text-xs text-(--ds-text-secondary)"
            >
              <p v-for="(line, i) in details" :key="i" class="m-0">{{ line }}</p>
            </div>
          </div>
          <DsIconButton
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
