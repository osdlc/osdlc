<script setup lang="ts">
// @experimental
/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * Containment for a provider-supplied component rendered inside frame chrome.
 *
 * The frame renders code it does not own — a capability's panel, a lens, a
 * contributed component — through `<component :is>`. Without a boundary a
 * throw in any one of them unmounts whatever ancestor first has no handler,
 * which in practice is the whole screen. This is the same rule
 * `ShellContextDock` already applies to a provider's `badge()`: a throwing
 * contribution costs its own slot, not the chrome around it.
 *
 * `onErrorCaptured` returning false stops propagation, so the frame's own
 * render tree above this point never sees the error. It is reported once, to
 * the console, because a provider bug is a developer's problem and the user's
 * half of it is the line rendered in place of the slot.
 *
 * Only a failure to render or mount replaces the slot. An error from an event
 * handler, a watcher or a later hook is logged and contained, but the panel
 * stays mounted with its state, as it would without a boundary.
 *
 * One instance holds one verdict: once a slot has failed, this component keeps
 * showing the failure until its `resetKey` changes. Callers that swap the
 * wrapped component (the dock's tab strip) give the boundary a `:key` so a new
 * contribution gets a fresh verdict rather than inheriting the previous one's.
 * Callers that keep the boundary but change what it wraps pass that as
 * `resetKey`: the dock panel's, a stage tile's or a split lens's context
 * (`capabilityContextKey`), or a panel region's contributed component itself.
 * A panel that failed for one file is then tried again for the next instead of
 * staying broken. Any change counts, by `Object.is`, so the key may be a string
 * or an object. A change clears only a failure; a panel that rendered stays
 * mounted with its state.
 */
import { onErrorCaptured, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    /** What failed, in the message and the log line (e.g. a panel's title). */
    label: string
    /** Log prefix naming the chrome that hosts the slot. */
    source?: string
    /** The wrapped slot's input. A change clears a failure and re-renders the slot. */
    resetKey?: unknown
  }>(),
  { source: 'shell-dock', resetKey: undefined },
)

const failure = ref<string | null>(null)

watch(
  () => props.resetKey,
  () => {
    failure.value = null
  },
)

// Vue's error sources for setup, render, async component load and the
// create/mount hooks. `info` is the readable name in a development build and an
// error-reference URL ending in `#runtime-<code>` in a production build.
const RENDER_CODES = new Set(['0', '1', '13', 'bc', 'c', 'bm', 'm'])
const RENDER_NAMES = new Set([
  'setup function',
  'render function',
  'async component loader',
  'beforeCreate hook',
  'created hook',
  'beforeMount hook',
  'mounted hook',
])

function failedToRender(info: string): boolean {
  const code = /#runtime-(\w+)$/.exec(info)?.[1]
  return code === undefined ? RENDER_NAMES.has(info) : RENDER_CODES.has(code)
}

onErrorCaptured((error, _instance, info) => {
  if (!failedToRender(info)) {
    console.error(`[${props.source}] ${props.label} threw in ${info}`, error)
    return false
  }
  failure.value = error instanceof Error ? error.message : String(error)
  console.error(`[${props.source}] ${props.label} failed to render`, error)
  return false
})
</script>

<template>
  <p v-if="failure !== null" class="shell-slot-boundary" data-shell-slot-failed>
    This panel failed — {{ failure }}
  </p>
  <slot v-else />
</template>

<style scoped>
.shell-slot-boundary {
  margin: 0;
  color: var(--ds-text-muted);
  font-size: 11.5px;
}
</style>
