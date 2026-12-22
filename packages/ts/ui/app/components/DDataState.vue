<script setup lang="ts">
// `DDataState` — loading/error/empty/ready wrapper for async view content.
// Prop-only: pass `status` + `error` + `empty`, this component decides which branch
// renders, the caller's data-fetching stays entirely outside it. Success
// content goes in the default slot. The empty branch's one recovery action,
// if any, goes in the `empty-action` slot (it renders in DEmptyState's `action`).
//
// Emits `retry` on the error branch's retry action — the caller owns what
// retrying means (refetch, reset, navigate); DDataState never fetches.
//
// Do NOT reach for DDataState for synchronous, always-present content —
// it exists specifically to make "dead backend" and "nothing here yet"
// visible instead of a blank screen. For a bare empty list with no async
// lifecycle, use DEmptyState directly.
//
// Consumes: DEmptyState, actionButtonProps, tokens.css `--d-*`.
import { computed } from 'vue'
import { actionButtonProps } from '../utils/dSemantics'
// Explicit value import — keeps the empty branch renderable under
// plain-Vite hosts (Storybook); see DMenu.vue's note on portability.
import DEmptyState from './DEmptyState.vue'

const props = withDefaults(
  defineProps<{
    status: 'pending' | 'error' | 'success'
    error?: unknown
    empty?: boolean
    emptyTitle?: string
    emptyDescription?: string
    emptyIcon?: string
    /** Show Retry on the error branch. Pass false when repeating the read cannot help: the thing is gone, or nothing can re-run. */
    retryable?: boolean
  }>(),
  {
    error: undefined,
    empty: false,
    emptyTitle: 'Nothing here yet',
    emptyDescription: undefined,
    emptyIcon: undefined,
    retryable: true,
  },
)

const emit = defineEmits<{ retry: [] }>()

const errorMessage = computed(() => {
  const err = props.error
  if (err instanceof Error) return err.message
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message)
  }
  if (err !== undefined && err !== null) return String(err)
  return 'Something went wrong.'
})

// Primary, never danger: a retry repeats the action, it does not destroy anything.
const retryButtonProps = computed(() => actionButtonProps('primary', 'sm'))
</script>

<template>
  <div v-if="status === 'pending'" class="py-10 text-center text-xs text-(--d-text-muted)">
    Loading…
  </div>

  <div v-else-if="status === 'error'" class="flex flex-col items-start gap-2.5 py-6 px-4">
    <p class="text-xs text-(--d-status-error-ink) whitespace-pre-wrap">
      {{ errorMessage }}
    </p>
    <UButton v-if="retryable" v-bind="retryButtonProps" label="Retry" @click="emit('retry')" />
  </div>

  <DEmptyState
    v-else-if="empty"
    :title="emptyTitle"
    :description="emptyDescription"
    :icon="emptyIcon"
  >
    <template v-if="$slots['empty-action']" #action>
      <slot name="empty-action" />
    </template>
  </DEmptyState>

  <slot v-else />
</template>
