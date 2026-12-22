<script setup lang="ts">
// @experimental
// Card for a long-running backend job: state badge, run/refresh actions,
// progress bar, and a collapsible log tail. Presentational — the experience
// owns the transport and passes job state down.
//
// Styling uses `--ds-*` tokens plus Nuxt UI components (UBadge/UButton/UProgress)
// directly, rather than the design-system ui layer's
// `DsSurface`/`DsStatusDot`/`actionButtonProps` (from dsSemantics).
//
// The `job` prop is `JobCardInfo` from `../utils/jobCard` — the shape that
// file's `toJobCardInfo()` produces — never a local restatement of it, which
// would drift from what call sites pass.
import type { JobCardInfo } from '../utils/jobCard'

const props = defineProps<{
  title: string
  job?: JobCardInfo
  log?: string[]
  runLabel?: string
  disabled?: boolean
  /** Show a Cancel button while running. Off unless the caller opts in. */
  cancellable?: boolean
}>()

// `cancel` is opt-in: an unlistened emit is a no-op, so a call site with
// nothing to cancel need not handle it. `cancellable` gates the button rather
// than inferring it from `running`, because in-process jobs run and cannot be
// stopped — offering the button there would produce a refusal rather than a
// cancellation.
const emit = defineEmits<{ run: []; refresh: []; cancel: [] }>()

const TAIL_LINES = 30

const state = computed(() => props.job?.state ?? 'idle')
const running = computed(() => state.value === 'running')

const badgeColor = computed(
  () =>
    ({
      idle: 'neutral',
      running: 'info',
      ok: 'success',
      error: 'error',
      // Warning, not error: the job did what it was told. Colouring a
      // deliberate stop the same red as a crash reads as something going
      // wrong when nothing did.
      cancelled: 'warning',
    }) as const,
)

const tail = computed(() => (props.log ?? []).slice(-TAIL_LINES))

const percent = computed(() => {
  const p = props.job?.progress
  if (!p?.total) return null
  return Math.min(100, Math.round((p.done / p.total) * 100))
})

function stamp(value?: string): string {
  if (!value) return ''
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? value : d.toLocaleTimeString()
}
</script>

<template>
  <section class="job-card">
    <header class="job-head">
      <strong>{{ title }}</strong>
      <UBadge :color="badgeColor[state]" variant="subtle" size="sm">{{ state }}</UBadge>
      <span class="job-actions">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          label="Refresh"
          @click="emit('refresh')"
        />
        <UButton
          v-if="running && cancellable"
          size="xs"
          color="error"
          variant="soft"
          label="Cancel"
          @click="emit('cancel')"
        />
        <UButton
          size="xs"
          :label="runLabel ?? 'Run'"
          :loading="running"
          :disabled="disabled || running"
          @click="emit('run')"
        />
      </span>
    </header>

    <p
      v-if="job?.startedAt || job?.finishedAt || job?.exitCode != null"
      class="job-meta text-(--ds-text-secondary)"
    >
      <span v-if="job?.startedAt">started {{ stamp(job.startedAt) }}</span>
      <span v-if="job?.finishedAt">· finished {{ stamp(job.finishedAt) }}</span>
      <span v-if="job?.exitCode != null">· exit {{ job.exitCode }}</span>
    </p>

    <div v-if="job?.progress?.total" class="job-progress">
      <UProgress :model-value="job.progress.done" :max="job.progress.total" size="sm" />
      <span class="job-progress-text text-(--ds-text-secondary)">
        {{ job.progress.done }}/{{ job.progress.total }}
        <template v-if="percent != null">({{ percent }}%)</template>
        <template v-if="job.progress.msg">— {{ job.progress.msg }}</template>
      </span>
    </div>
    <p v-else-if="job?.progress?.msg" class="job-meta text-(--ds-text-secondary)">
      {{ job.progress.msg }}
    </p>

    <p v-if="job?.error" class="job-error">{{ job.error }}</p>

    <details v-if="tail.length" class="job-log">
      <summary class="text-(--ds-text-secondary)">
        log — last {{ tail.length }} line{{ tail.length === 1 ? '' : 's' }}
      </summary>
      <pre>{{ tail.join('\n') }}</pre>
    </details>
  </section>
</template>

<style scoped>
.job-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--ds-bg-surface);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  padding: 14px 16px;
}
.job-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.job-actions {
  margin-left: auto;
  display: flex;
  gap: 6px;
}
.job-meta {
  margin: 0;
  font-size: 12.5px;
}
.job-progress {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.job-progress-text {
  font-size: 12px;
}
.job-error {
  margin: 0;
  color: #f7768e;
  font-size: 12.5px;
  white-space: pre-wrap;
}
.job-log summary {
  cursor: pointer;
  font-size: 12px;
}
.job-log pre {
  margin: 6px 0 0;
  padding: 10px;
  background: var(--ds-bg-base);
  border: 1px solid var(--ds-border);
  border-radius: 8px;
  font:
    11.5px/1.45 ui-monospace,
    SFMono-Regular,
    Menlo,
    monospace;
  max-height: 240px;
  overflow: auto;
  white-space: pre-wrap;
}
</style>
