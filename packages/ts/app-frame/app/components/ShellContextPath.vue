<script setup lang="ts">
// @experimental
/**
 * The context path — the titlebar's breadcrumb, rendered from whatever the
 * path-segment registry composed (`useContextPath`).
 *
 * The default is V2 — breadcrumb, no boxes: text WEIGHT carries the hierarchy
 * (app bold → middle muted → current semi-bold), hover reveals clickability,
 * and the scope segment absorbs the identity dots at zero extra width. Boxed
 * segments read as separate controls rather than one path, cost ~8px of chrome
 * each, and compete with the real controls beside them. `chips` and `fused`
 * stay selectable, but are not the recommended look.
 *
 * `variant` resolves as prop → root appearance (`data-path`) → `crumb`, and
 * the RESOLVED value is stamped back on this element as `data-path-variant`.
 * All three treatments are therefore renderable side by side in a lab while
 * the document root still carries the user's own choice — the same
 * subtree-vs-root shape the theme matrix needs.
 */
import type { PathSegment, PathVariant } from '../composables/useContextPath'

const props = withDefaults(
  defineProps<{
    /** Explicit segments. Omit and the registry's composed path is used. */
    segments?: readonly PathSegment[]
    /** Explicit treatment. Omit and the root appearance axis decides. */
    variant?: PathVariant
    /** Accessible name for the nav landmark. */
    label?: string
  }>(),
  { segments: undefined, variant: undefined, label: 'Context path' },
)

const appearance = useAppearance()
const registered = useContextPath()
const regions = useShellRegions()

const items = computed<readonly PathSegment[]>(() => props.segments ?? registered.value)
const resolvedVariant = computed<PathVariant>(
  () => props.variant ?? (appearance.path.value as PathVariant),
)

/** The last segment gets the "you are here" weight — the mock's `:last-of-type`. */
function isLast(index: number) {
  return index === items.value.length - 1
}
</script>

<template>
  <nav
    class="shell-path"
    :data-path-variant="resolvedVariant"
    :aria-label="label"
    data-shell-context-path
  >
    <template v-for="(segment, index) in items" :key="segment.id">
      <span
        v-if="index > 0"
        class="shell-path__sep"
        :data-path-variant="resolvedVariant"
        aria-hidden="true"
      >
        ▸
      </span>
      <component
        :is="segment.onSelect ? 'button' : 'span'"
        :type="segment.onSelect ? 'button' : undefined"
        class="shell-path__seg touch-target"
        :class="{
          'shell-path__seg--app': segment.kind === 'app',
          'shell-path__seg--last': isLast(index),
          'shell-path__seg--active': Boolean(segment.onSelect),
        }"
        :data-shell-path-segment="segment.id"
        :data-shell-path-kind="segment.kind ?? 'plain'"
        :title="segment.title"
        v-bind="segment.attrs"
        @click="segment.onSelect?.()"
      >
        <UIcon v-if="segment.icon" :name="segment.icon" class="shell-path__icon" />
        <ShellScopeDots v-if="regions.scopeDots && segment.dots?.length" :dots="segment.dots" />
        <span class="shell-path__label">{{ segment.label }}</span>
      </component>
    </template>
  </nav>
</template>

<style scoped>
/* `.cpath{display:flex;align-items:center;gap:2px;font-size:12.5px;
   color:var(--fg2);white-space:nowrap}` */
.shell-path {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  font-size: 12.5px;
  color: var(--ds-text-secondary);
  white-space: nowrap;
}

/* `.cpath .seg{padding:2.5px 5px;border-radius:5px;gap:4px}` — 5px is the
   control radius one step down, so it rides `data-radius` with everything
   else rather than pinning a literal. */
.shell-path__seg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 2.5px 5px;
  border: 1px solid transparent;
  border-radius: var(--ds-radius-control);
  background: none;
  color: inherit;
  font: inherit;
  line-height: 1.2;
}

.shell-path__label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.shell-path__icon {
  width: 11px;
  height: 11px;
  flex: 0 0 auto;
}

.shell-path__seg--active {
  cursor: pointer;
}

/* Hover is the whole clickability affordance in the crumb treatment —
   `.cpath .seg:hover{background:#00000009;color:var(--fg)}`. */
.shell-path__seg--active:hover {
  background: var(--ds-bg-hover);
  color: var(--ds-text-primary);
}

/* `.cpath .seg.app{font-weight:700;color:var(--fg)}` */
.shell-path__seg--app {
  font-weight: 700;
  color: var(--ds-text-primary);
}

/* `.cpath .seg:last-of-type{color:var(--fg);font-weight:600}` */
.shell-path__seg--last {
  color: var(--ds-text-primary);
  font-weight: 600;
}

/* `.cpath .sepc{color:#c0c0c8;font-size:9px;padding:0 1px}` */
.shell-path__sep {
  flex: 0 0 auto;
  padding: 0 1px;
  font-size: 9px;
  color: var(--ds-text-dim);
}

/* ── chips (V1) ──────────────────────────────────────────────────────────
   `.cp-chips .cpath{gap:4px}` and
   `.cp-chips .cpath .seg{background:#e5e5ea;border:1px solid #cfcfd6;padding:2px 7px}` */
.shell-path[data-path-variant='chips'] {
  gap: 4px;
}
.shell-path[data-path-variant='chips'] .shell-path__seg {
  padding: 2px 7px;
  background: var(--ds-bg-chip);
  border-color: var(--ds-border-control);
}
.shell-path[data-path-variant='chips'] .shell-path__seg--active:hover {
  background: var(--ds-bg-hover);
}

/* ── fused (V3, one macOS-style path control) ────────────────────────────
   `.cp-fused .cpath{background:#00000007;border:1px solid #00000012;
   border-radius:7px;padding:1.5px;gap:0}` — the wash and the hairline are
   stated as mixes of the theme's own ink so they survive dark and Mono. */
.shell-path[data-path-variant='fused'] {
  gap: 0;
  padding: 1.5px;
  border: 1px solid color-mix(in srgb, var(--ds-text-primary) 7%, transparent);
  border-radius: var(--ds-radius-group);
  background: color-mix(in srgb, var(--ds-text-primary) 3%, transparent);
}
.shell-path[data-path-variant='fused'] .shell-path__seg {
  padding: 2px 8px;
  border-radius: calc(var(--ds-radius-group) - 1.5px);
}
/* `.cp-fused .cpath .sepc{width:1px;height:13px;background:#00000018;
   color:transparent;padding:0;margin:0 .5px}` */
.shell-path__sep[data-path-variant='fused'] {
  width: 1px;
  height: 13px;
  margin: 0 0.5px;
  padding: 0;
  overflow: hidden;
  color: transparent;
  background: color-mix(in srgb, var(--ds-text-primary) 9%, transparent);
}
</style>
