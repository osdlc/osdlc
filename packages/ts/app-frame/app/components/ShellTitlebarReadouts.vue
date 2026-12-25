<script setup lang="ts">
// @experimental
/**
 * The one-experience title bar's right-hand readouts: the health pill, the
 * activity indicator and the settings button, each gated by
 * `useShellRegions()` and filled from what the experience registered
 * (`registerStatusItem`, `registerActivityItem`).
 *
 * The declarations' `use*` functions are called here, once, in this setup, so
 * their reactive reads belong to this component. A region with nothing
 * registered renders nothing rather than an empty shell.
 *
 * One visually hidden polite live region (`role="status"`) carries the pill's
 * label and the activity label, so a screen reader hears a change in health, in
 * whether anything runs, or in whether the count can be read. It does not
 * re-announce when only the running count changes.
 */
import { computed, ref, watch } from 'vue'
import {
  resolveShellRegions,
  useShellRegions,
  type ShellProfile,
} from '../composables/useShellChrome'
import { useActivityDecl, useStatusDecl } from '../composables/useStatusItems'
import type { ShellActivityItem, ShellStatusItem } from '../composables/useStatusItems'
import { SETTINGS_ROUTE } from '../utils/routes'
import ShellActivityIndicator from './ShellActivityIndicator.vue'
import ShellStatusPill from './ShellStatusPill.vue'

const props = defineProps<{
  /**
   * The profile to resolve, instead of `appConfig.shell.chrome.profile`. For a
   * host without a Nuxt app config (Storybook); the gate is the same.
   */
  profile?: ShellProfile
}>()
const regions = props.profile
  ? computed(() => resolveShellRegions(props.profile))
  : useShellRegions()
const router = useRouter()

// Regions are fixed for the life of the app (`appConfig` is settled before the
// first render), so a region that is off never calls its declaration: a
// workbench window that merely has a module with jobs starts no job watch for a
// pill it will not draw. A profile changed at runtime is ignored.
const statusDecl = regions.value.status ? useStatusDecl().value : null
const activityDecl = regions.value.activity ? useActivityDecl().value : null

const idle: ShellStatusItem = { level: 'idle', label: 'Checking…' }
const noActivity: ShellActivityItem = { running: 0, label: 'Nothing running' }

const status = statusDecl ? statusDecl.useStatus() : ref(idle)
const activity = activityDecl ? activityDecl.useActivity() : ref(noActivity)

// The count and the label wording stay out of the key: every job tick would
// re-announce. The text is read only when the key changes.
const key = computed(() =>
  [
    statusDecl ? status.value.level : '',
    activityDecl ? (activity.value.running > 0 ? 'running' : 'idle') : '',
    activityDecl && activity.value.problem ? 'problem' : '',
  ].join('|'),
)
const text = () =>
  [statusDecl ? status.value.label : '', activityDecl ? activity.value.label : '']
    .filter(Boolean)
    .join('. ')
const announcement = ref(text())
watch(key, () => {
  announcement.value = text()
})

function go(to: string | null | undefined) {
  if (to) void router.push(to)
}
</script>

<template>
  <ShellStatusPill
    v-if="statusDecl"
    :level="status.level"
    :label="status.label"
    :detail="status.detail"
    @open="go(status.to)"
  />
  <ShellActivityIndicator
    v-if="activityDecl"
    :running="activity.running"
    :label="activity.label"
    :problem="activity.problem"
    @open="go(activityDecl?.to)"
  />
  <button
    v-if="regions.settings"
    type="button"
    class="shell-titlebar-settings"
    title="Settings"
    aria-label="Settings"
    data-shell-titlebar-settings
    @click="go(SETTINGS_ROUTE)"
  >
    <UIcon name="i-lucide-settings" class="shell-titlebar-settings__icon" />
  </button>
  <span
    v-if="announcement"
    class="shell-titlebar-readouts__live"
    role="status"
    aria-live="polite"
    data-shell-readouts-live
  >
    {{ announcement }}
  </span>
</template>

<style scoped>
.shell-titlebar-settings {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: var(--shell-titlebar-control-h, 24px);
  height: var(--shell-titlebar-control-h, 24px);
  border: 1px solid transparent;
  border-radius: var(--ds-radius-control);
  background: none;
  color: var(--ds-text-label);
  cursor: pointer;
}

.shell-titlebar-settings:hover {
  background: var(--ds-bg-hover, transparent);
  border-color: var(--ds-border);
}

.shell-titlebar-settings:focus-visible {
  outline: 2px solid var(--ds-accent);
  outline-offset: 1px;
}

.shell-titlebar-settings__icon {
  width: 14px;
  height: 14px;
}

.shell-titlebar-readouts__live {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
