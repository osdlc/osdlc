<script setup lang="ts">
/**
 * `/view/[contribution]`: the page a detached frame's window IS.
 *
 * The window boots at `/` carrying `?win=surface&item=view.<id>.<key>` and the
 * serialized state, and `surface-presentation.global.ts` walks it here, exactly
 * as it walks a Settings window to `/settings`. Only the one contributed view
 * renders: the layout's surface-window branch mounts no stage, panes, status bar
 * or palette.
 *
 * Order matters and is the point of the sequence in `useDetachedViews.ts`:
 *
 *   1. `restore(params)` runs BEFORE the panel's component mounts, so it
 *      mounts into the state the source window serialized;
 *   2. after the first PAINT of that mount the window reports `detached`, and
 *      only then does the main window drop its copy.
 *
 * A reload is not a fresh detach. Its `pagehide` already reported `closed`, so
 * the main window has the panel back; the reloaded page finds that out
 * (`detached.released`), shows neither the panel nor its stale boot state, and
 * closes the window.
 */
import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue'
import {
  DETACH_READY_TIMEOUT_MS,
  afterFirstPaint,
  parseViewItem,
  parseViewState,
  VIEW_QUERY,
} from '../../utils/detachedView'
import { permittedPanels } from '../../composables/useContributions'
import { useDetachedView } from '../../composables/useDetachedViews'
import { VIEW_KEY_DETACHED } from '../../composables/useViewCommands'
import { setShellWindowTitle, useShellWindow } from '../../composables/useShellWindow'

const route = useRoute()
const windowContext = useShellWindow()
const keys = useContextKeys()

const routeContribution = [route.params.contribution].flat()[0] ?? ''
const view = parseViewItem(windowContext.value.item) ?? {
  contribution: routeContribution,
  instanceKey: 'main',
}
const stateQuery = route.query[VIEW_QUERY.state]
const t0Query = route.query[VIEW_QUERY.t0]
const detached = useDetachedView({
  windowId: windowContext.value.id,
  view,
  params: parseViewState(typeof stateQuery === 'string' ? stateQuery : undefined),
  detachedAt: typeof t0Query === 'string' ? t0Query : undefined,
})

// Only a panel the viewer may see: a detached-view URL is no way around the gate.
// None at all once this window has handed the view back to the main window.
const panel = computed(() =>
  detached.released ? undefined : permittedPanels().find((p) => p.id === view.contribution),
)

// Restore once, as soon as the contribution exists, and only then mount it.
const ready = ref(false)
watch(
  panel,
  (found) => {
    if (!found || ready.value) return
    detached.restore()
    ready.value = true
    void setShellWindowTitle(found.title)
  },
  { immediate: true },
)

// A released window holds no view, so the detached-only commands stay off even
// if `window.close()` is refused and the page stays up.
if (!detached.released) {
  keys.set(VIEW_KEY_DETACHED, true)
  onScopeDispose(() => keys.set(VIEW_KEY_DETACHED, undefined))
}

// Waits on the panel's `ready` (see `PanelContribution.ready` in useContributions.ts).
// A timeout reports `detached` BEFORE the panel is ready: the main window then
// drops its copy while this window may still be attaching (a late or empty
// terminal here). Nothing is lost, since the shells stay in the host.
const reportWhenReady = async () => {
  const ready = panel.value?.ready?.(view.instanceKey)
  if (ready) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, DETACH_READY_TIMEOUT_MS)
    })
    try {
      await Promise.race([ready.catch(() => {}), timeout])
    } finally {
      clearTimeout(timer)
    }
  }
  detached.reportPainted()
}
const reportWhenPainted = () => void nextTick(() => afterFirstPaint(() => void reportWhenReady()))
onMounted(() => {
  // Handed back already: nothing to show, so the window goes (see `dock`).
  if (detached.released) return detached.dock()
  if (ready.value) return reportWhenPainted()
  const stop = watch(ready, (isReady) => {
    if (!isReady) return
    stop()
    reportWhenPainted()
  })
})
</script>

<template>
  <DetachedViewFrame v-if="panel" :panel="panel" :ready="ready" @dock="detached.dock()" />
  <p v-else-if="detached.released" class="detached-view__missing" role="status">
    This view is back in the main window.
  </p>
  <p v-else class="detached-view__missing" role="alert">
    This view is not available in this window: {{ view.contribution }}
  </p>
</template>

<style scoped>
.detached-view__missing {
  padding: 24px;
  color: var(--pane-header-fg, #6b7280);
}
</style>
