<script setup lang="ts">
// @experimental
/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * The context dock — `h-perspective-dock.html`'s right dock, rendered from
 * `k-capability-system.html`'s resolution.
 *
 * One registry query drives the whole thing: `resolveCapabilities(subject,
 * 'panel', view)` (via `useCapabilityResolution`), where the subject comes from
 * the shell selection contract and the view comes from the route. Nothing here
 * knows a domain, a provider or a panel — the tab strip is the resolution
 * printed, and each tab's body is the provider's own component handed the
 * context it resolved against.
 *
 * Geometry is the mock's `.ibar` / `.itabs` / `.ibody`; the width is the `aux`
 * pane's, because the dock is a pane's content and not a pane.
 *
 * Both halves of a provider's contribution are contained the same way: its
 * `badge()` by the try/catch around the `badges` computed, its component by
 * `ShellSlotBoundary`. Keyed by panel id, so switching tabs after a failure
 * gives the incoming panel a boundary that has not already given up.
 *
 * # The remembered tab is per subject, not per dock
 *
 * The mock keeps `state.itab[shape]`, and that detail is worth porting: drilling
 * from a scope item into a file and back should not silently move you off the
 * tab you were reading, and the two subjects rarely offer the same tabs anyway.
 * A remembered id that no longer resolves falls through to the first — the same
 * degrade-don't-break rule the pane-indicator registry uses for a retired style.
 *
 * # `inspector` changes the header, not the resolution
 *
 * `appConfig.shell.chrome.aux: 'inspector'` heads the pane with a macOS
 * segmented control instead of the mock's folder tabs. It is the
 * same resolution, the same remembered tab and the same bodies — only the row
 * that switches between them is drawn differently, which is why it is a class
 * on this component rather than a second dock.
 */
import { computed, reactive } from 'vue'
import {
  capabilityContextKey,
  useCapabilityContext,
  useCapabilityResolution,
  type CapabilityBadge,
  type RegisteredCapability,
} from '../composables/useCapabilities'
import { isQuerySelection, isScopeItemSelection } from '../composables/useShellSelection'
import ShellSlotBoundary from './ShellSlotBoundary.vue'

withDefaults(defineProps<{ inspector?: boolean }>(), { inspector: false })

const context = useCapabilityContext()
const panels = useCapabilityResolution('panel')

/** Remembered tab per subject shape — the mock's `state.itab[shape]`. */
const remembered = reactive<Record<string, string>>({})

const activeId = computed(() => {
  const wanted = remembered[context.value.subject]
  if (wanted && panels.value.some((panel) => panel.id === wanted)) return wanted
  return panels.value[0]?.id
})

const active = computed(() => panels.value.find((panel) => panel.id === activeId.value))

function selectPanel(panel: RegisteredCapability) {
  remembered[context.value.subject] = panel.id
}

/**
 * Every tab's badge, computed in one place so a provider's `badge` runs inside
 * a computed (which is what makes a reactive count track) and exactly once per
 * resolution. Guarded: a badge is provider code running in frame chrome, and a
 * throwing count must cost its own number, not the whole dock.
 */
const badges = computed<Record<string, CapabilityBadge>>(() => {
  const out: Record<string, CapabilityBadge> = {}
  for (const panel of panels.value) {
    if (!panel.badge) continue
    try {
      out[panel.id] = panel.badge(context.value)
    } catch (error) {
      console.warn(`[frame] capability badge failed: ${panel.slot}/${panel.id}`, error)
    }
  }
  return out
})

function hasBadge(id: string): boolean {
  const value = badges.value[id]
  return value !== null && value !== undefined && value !== ''
}

/**
 * What the dock is describing, in one line. The mock puts the subject in a
 * breadcrumb bar across the whole window; the shell already has one (the
 * titlebar context path), so this is the dock's own local restatement — the
 * answer to "these tabs are about WHAT?" without leaving the pane.
 */
const subjectLabel = computed(() => {
  const { subject, selection, scope } = context.value
  if (subject === 'search' && isQuerySelection(selection)) return `“${selection.query}”`
  if (isScopeItemSelection(selection)) {
    const item = scope.find((entry) => entry.id === selection.scopeItem)
    const owner = item?.label ?? selection.scopeItem
    return selection.path === undefined ? owner : `${selection.path} · ${owner}`
  }
  if (scope.length === 0) return 'nothing in scope'
  return scope.length === 1 ? (scope[0]?.label ?? '1 in scope') : `${scope.length} in scope`
})

/**
 * The panel's input, for its boundary. The boundary is keyed on the panel id,
 * so selecting another file (or any other change to the context) keeps the
 * same instance; this is what tells it a failure for the last file is not a
 * verdict on this one.
 */
const boundaryResetKey = computed(() => capabilityContextKey(context.value))
</script>

<template>
  <div
    v-if="panels.length"
    class="shell-dock"
    :class="{ 'shell-dock--inspector': inspector }"
    data-shell-dock
    :data-shell-dock-subject="context.subject"
    :data-shell-dock-inspector="inspector ? '' : undefined"
  >
    <nav
      class="shell-dock__tabs"
      :class="{ 'shell-dock__tabs--segmented': inspector }"
      data-shell-dock-tabs
      aria-label="Context panels"
    >
      <button
        v-for="panel in panels"
        :key="panel.id"
        type="button"
        class="shell-dock__tab"
        :class="{ 'shell-dock__tab--on': panel.id === activeId }"
        :data-shell-dock-tab="panel.id"
        :data-shell-dock-tab-active="panel.id === activeId ? 'true' : 'false'"
        :data-shell-dock-tab-from="panel.from"
        :title="`${panel.title}${panel.from ? ` — from ${panel.from}` : ''}`"
        @click="selectPanel(panel)"
      >
        <UIcon v-if="panel.icon" :name="panel.icon" class="shell-dock__glyph" />
        <span>{{ panel.title }}</span>
        <span v-if="hasBadge(panel.id)" class="shell-dock__cap" :data-shell-dock-badge="panel.id">
          {{ badges[panel.id] }}
        </span>
      </button>
    </nav>

    <p class="shell-dock__subject" data-shell-dock-subject-label :title="subjectLabel">
      {{ subjectLabel }}
    </p>

    <div class="shell-dock__body" data-shell-dock-body :data-shell-dock-panel="activeId">
      <ShellSlotBoundary
        v-if="active?.component"
        :key="active.id"
        :label="active.title"
        :reset-key="boundaryResetKey"
        source="shell-dock"
      >
        <component :is="active.component" :context="context" />
      </ShellSlotBoundary>
      <p v-else-if="active" class="shell-dock__empty">{{ active.title }} registered no renderer.</p>
    </div>
  </div>
</template>

<style scoped>
/* `.ibar{width:252px;background:#f4f4f6;border-left:1px solid var(--line);
   display:flex;flex-direction:column;min-height:0}` — minus the width and the
   border, which belong to the pane this renders inside. */
.shell-dock {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

/* `.itabs{display:flex;gap:2px;padding:8px 10px 0;border-bottom:1px solid
   var(--line);flex:0 0 auto;flex-wrap:wrap}` */
.shell-dock__tabs {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  gap: 2px;
  padding: 8px 10px 0;
  border-bottom: 1px solid var(--ds-border);
}

/* `.itabs button{gap:5px;padding:5px 10px;font-size:11.5px;color:var(--fg2);
   border-radius:7px 7px 0 0;border:1px solid transparent;border-bottom:0;
   margin-bottom:-1px}` */
.shell-dock__tab {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: -1px;
  padding: 5px 10px;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: var(--ds-radius-surface) var(--ds-radius-surface) 0 0;
  color: var(--ds-text-secondary);
  font-size: 11.5px;
  white-space: nowrap;
}

.shell-dock__tab:hover {
  color: var(--ds-text-primary);
  background: var(--ds-bg-hover);
}

/* `.itabs button.on{background:#f4f4f6;border-color:var(--line);color:var(--fg);
   font-weight:600}` — the active tab reads as the body it opens onto. */
.shell-dock__tab--on {
  background: var(--ds-bg-surface);
  border-color: var(--ds-border);
  color: var(--ds-text-primary);
  font-weight: 600;
}

/* ── The inspector header (`appConfig.shell.chrome.aux: 'inspector'`).
   The study's `.fx-segmented`: a chip-ground track with equal-width segments
   and the active one lifted onto the elevated tier, in place of the folder
   tabs that hang off a border. The tabs keep every attribute above, so the
   dock's e2e hooks read the same either way. */
.shell-dock__tabs--segmented {
  flex-wrap: nowrap;
  gap: 0;
  margin: 8px 10px 6px;
  padding: 2px;
  border-bottom: 0;
  border-radius: var(--ds-radius-control);
  background: var(--ds-bg-chip);
}

.shell-dock__tabs--segmented .shell-dock__tab {
  flex: 1 1 0;
  justify-content: center;
  min-width: 0;
  margin-bottom: 0;
  padding: 3px 0;
  border: 0;
  border-radius: calc(var(--ds-radius-control) - 2px);
}

.shell-dock__tabs--segmented .shell-dock__tab--on {
  background: var(--ds-bg-elevated);
  box-shadow: var(--ds-shadow-control);
  color: var(--ds-text-primary);
  font-weight: 500;
}

.shell-dock__glyph {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
}

/* `.itabs button .cap{font-size:8.5px;background:#0a60ff18;color:#0a53d8;
   border-radius:4px;padding:0 4px;font-weight:700}` — the live count. */
.shell-dock__cap {
  padding: 0 4px;
  border-radius: var(--ds-radius-xs);
  background: color-mix(in srgb, var(--ds-accent) 13%, transparent);
  color: var(--ds-accent-text, var(--ds-accent));
  font-size: 8.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.shell-dock__subject {
  flex: 0 0 auto;
  margin: 0;
  overflow: hidden;
  padding: 7px 12px 0;
  color: var(--ds-text-muted);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* `.ibody{flex:1;overflow:auto;padding:12px}` */
.shell-dock__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 12px;
}

.shell-dock__empty {
  margin: 0;
  color: var(--ds-text-muted);
  font-size: 11.5px;
}
</style>
