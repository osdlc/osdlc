<script setup lang="ts">
// @experimental
/**
 * The stacked identity-dot cluster — the shell's one answer to "which items
 * are we looking at?".
 *
 * The mock draws this in three places (the path's scope segment, the search
 * launcher, the status bar) with three near-identical rules; here it is one
 * component so the three can never drift. Numbers are the mock's:
 *
 *   path segment   7px dots, -3px overlap   (`.cpath .seg.scope .vdot`)
 *   search control 6.5px dots, -2.5px       (`.slauncher .sscope .vdot`)
 *
 * The overlap ring is painted in the surface the cluster sits ON, so the dots
 * separate against chrome rather than against each other. That colour cannot
 * be derived — a token would have to know where the component was mounted — so
 * it arrives as `--shell-dot-ring`, set by the host chrome (the titlebar sets
 * its own background) and defaulting to the rail tier.
 *
 * Hue handling follows the token contract's rule: an element that sets only
 * `--ds-vault-hue` keeps painting the hue declared at `:root`, because a
 * `var()`-composed custom property resolves where it is DECLARED. So every dot
 * restates `--ds-vault-color` next to its hue.
 */
import type { PathSegmentDot } from '../composables/useContextPath'

const props = withDefaults(
  defineProps<{
    dots: readonly PathSegmentDot[]
    /** Dot diameter in px. 7 = the path segment; 6.5 = the search control. */
    size?: number
    /** How far each dot after the first slides under its predecessor, in px. */
    overlap?: number
  }>(),
  { size: 7, overlap: 3 },
)

function dotStyle(dot: PathSegmentDot, index: number) {
  const style: Record<string, string> = {
    width: `${props.size}px`,
    height: `${props.size}px`,
    '--ds-vault-color':
      'oklch(var(--ds-vault-lightness) var(--ds-vault-chroma) var(--ds-vault-hue))',
  }
  if (dot.hue !== undefined) style['--ds-vault-hue'] = String(dot.hue)
  if (index > 0) style.marginLeft = `-${props.overlap}px`
  return style
}
</script>

<template>
  <span v-if="dots.length > 0" class="shell-dots" data-shell-scope-dots aria-hidden="true">
    <span
      v-for="(dot, index) in dots"
      :key="dot.id"
      class="shell-dot"
      :class="{ 'shell-dot--stacked': index > 0 }"
      :data-shell-scope-dot="dot.id"
      :title="dot.label"
      :style="dotStyle(dot, index)"
    />
  </span>
</template>

<style scoped>
.shell-dots {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
}

/* `.vdot{box-shadow:inset 0 0 0 .5px #00000025}` — a hairline that keeps a
   pale dot legible on a pale ground, stated as a wash of `--ds-text-primary`
   rather than as a literal black so it survives dark mode and Mono. */
.shell-dot {
  border-radius: 50%;
  flex: 0 0 auto;
  background: var(--ds-vault-color);
  box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--ds-text-primary) 15%, transparent);
}

/* `.vdot+.vdot{margin-left:-3px;box-shadow:0 0 0 1.5px #fff}` — the ring is
   the chrome behind the cluster, so overlapping dots cut into each other. */
.shell-dot--stacked {
  box-shadow:
    0 0 0 1.5px var(--shell-dot-ring, var(--ds-bg-rail)),
    inset 0 0 0 0.5px color-mix(in srgb, var(--ds-text-primary) 15%, transparent);
}
</style>
