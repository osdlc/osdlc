<script setup lang="ts">
// @experimental
// `DsConfirmDialog` — the promise-based confirmation modal. Mount this ONCE near the app root; it renders
// whatever `useDsConfirm()`'s `confirm()` call queued from anywhere else
// in the app. Call sites never render this directly — they
// `await confirm({ message, intent })` and branch on the boolean.
//
// Do NOT use for non-blocking notices — that's `DsToast`. Do NOT mount
// more than one `DsConfirmDialog` per app (they'd race the same shared
// state).
//
// A question carrying `rememberKey` also renders a "Hide this message in the
// future" checkbox at the footer's start; `DsConfirmOptions.rememberKey` in
// ../composables/useDsConfirm.ts says what checking it does.
//
// Consumes: useDsConfirm, useCloseWatcher, actionButtonProps, `--ds-status-error`,
// `--ds-status-warning`, `--ds-text-primary`, `--ds-text-secondary`, `--ds-accent`.
import { computed, ref, watch, type ComponentPublicInstance } from 'vue'
import { actionButtonProps } from '../utils/dsSemantics'
import { useCloseWatcher } from '../composables/useCloseWatcher'
import { useDialogMount } from '../composables/useDialogMount'
import { useDsConfirm, type DsConfirmOptions } from '../composables/useDsConfirm'
import { escapeToWatcher } from '../utils/overlay/escapeToWatcher'
import { keepOpenOnToastPress } from '../utils/overlay/toastPress'

const { state, handleConfirm, handleCancel } = useDsConfirm()

const open = computed({
  get: () => state.value.open,
  set: (value: boolean) => {
    if (value || escape.leaveToWatcher()) return
    handleCancel()
  },
})

// The question on screen. `reset()` swaps `state.opts` back to the defaults the
// moment the dialog is answered, but the modal stays mounted for its leave
// animation, so rendering `state.opts` directly flashed an empty, danger-styled
// "Confirm" dialog while it closed. This keeps the last question until the next.
const shown = ref<DsConfirmOptions>(state.value.opts)
// The "Hide this message" tick. It belongs to one question, so each question starts unticked, one
// that replaces an open question included.
const remember = ref(false)
watch(
  () => state.value,
  (current) => {
    if (!current.open) return
    shown.value = current.opts
    remember.value = false
  },
)

const intent = computed(() => shown.value.intent ?? 'danger')
const confirmProps = computed(() => actionButtonProps(intent.value, 'sm'))
const cancelProps = computed(() => actionButtonProps('ghost', 'sm'))

// Android's back button or gesture answers "no"; Escape also reaches the watcher (see useCloseWatcher).
const backActive = useCloseWatcher(() => state.value.open, handleCancel)
const { mounted, afterLeave } = useDialogMount(() => state.value.open)

// So one Escape is not answered here and again by the dialog underneath.
const escape = escapeToWatcher(backActive)

// Cancel takes focus for a 'warning' or 'danger' question, so a stray Enter
// backs out. Otherwise the modal's open-auto-focus lands on the first tabbable
// control.
const cancelButton = ref<ComponentPublicInstance | null>(null)
function focusCancel(event: Event) {
  if (intent.value !== 'warning' && intent.value !== 'danger') return
  const el = cancelButton.value?.$el as HTMLElement | undefined
  if (!el) return
  event.preventDefault()
  el.focus()
}

// Cast: the modal's content prop type lists no listeners.
const content = {
  onOpenAutoFocus: focusCancel,
  onEscapeKeyDown: escape.onEscapeKeyDown,
  onPointerDownOutside: keepOpenOnToastPress,
} as never

function confirmClicked() {
  handleConfirm(remember.value)
}
</script>

<template>
  <!-- `title` names the dialog for assistive tech (the visible `<h3>` inside
       `#content` cannot), as in DsConflictDialog. -->
  <UModal
    v-if="mounted"
    v-model:open="open"
    :title="shown.title ?? 'Confirm'"
    :content="content"
    :ui="{ overlay: 'z-50', content: 'z-50 sm:max-w-sm' }"
    @after:leave="afterLeave"
  >
    <template #content>
      <div class="flex flex-col gap-4 p-4">
        <div class="flex items-start gap-3">
          <div
            v-if="intent === 'danger'"
            class="flex size-8 shrink-0 items-center justify-center rounded-full bg-(--ds-status-error)/10"
          >
            <span aria-hidden="true" class="text-sm font-semibold text-(--ds-status-error-ink)">
              !
            </span>
          </div>
          <div
            v-else-if="intent === 'warning'"
            class="flex size-8 shrink-0 items-center justify-center rounded-full bg-(--ds-status-warning)/10"
          >
            <span aria-hidden="true" class="text-sm font-semibold text-(--ds-status-warning-ink)">
              !
            </span>
          </div>
          <div class="min-w-0">
            <h3 class="text-sm font-semibold text-(--ds-text-primary)">
              {{ shown.title ?? 'Confirm' }}
            </h3>
            <p class="mt-1 text-xs text-(--ds-text-secondary)">
              {{ shown.message }}
            </p>
          </div>
        </div>
        <div class="flex items-center justify-end gap-2">
          <label
            v-if="shown.rememberKey"
            class="mr-auto flex cursor-pointer items-center gap-1.5 text-xs text-(--ds-text-secondary)"
          >
            <input v-model="remember" type="checkbox" class="accent-(--ds-accent)" />
            Hide this message in the future
          </label>
          <UButton ref="cancelButton" v-bind="cancelProps" @click="handleCancel">
            {{ shown.cancelLabel ?? 'Cancel' }}
          </UButton>
          <UButton v-bind="confirmProps" @click="confirmClicked">
            {{ shown.confirmLabel ?? 'Confirm' }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
