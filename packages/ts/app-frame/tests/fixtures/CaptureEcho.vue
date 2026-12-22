<script setup lang="ts">
/**
 * The `shell:capture` provider the frame's own tests contribute: it echoes the
 * text and commits it. It interprets nothing, because the point of the
 * contract is that the frame never needs a provider to.
 *
 * It is the whole contract in one file — the three props in, the three events
 * out, and the exposed keys the bar reaches through — so a module author can
 * read it beside `docs/guide/shell-capture.md`.
 */
import type { CaptureCommit } from '../../app/composables/useCapture'

const props = defineProps<{
  text: string
  seed: string | null
  context?: unknown
}>()

const emit = defineEmits<{
  commit: [outcome: CaptureCommit]
  status: [status: { busy?: boolean; confidence?: number | null }]
  alternatives: [count: number]
}>()

function submit(options: { stay: boolean }): void {
  emit('commit', { stay: options.stay, summary: `Echoed ${props.text}` })
}

defineExpose({ submit })
</script>

<template>
  <p data-capture-echo>{{ text }}</p>
</template>
