<script setup lang="ts">
// @experimental
/**
 * The status bar's trailing controls: open the command palette, and flip the
 * colour mode.
 *
 * Its own component for the same reason as `ShellModuleCount` — with
 * `appConfig.shell.chrome.statusbar: 'quiet'` there is no status bar and these
 * two render in the titlebar's trailing region instead. `aria-label="Toggle
 * theme"` is the handle capture and e2e specs reach for, so it travels with
 * the buttons rather than being restated at each mount point.
 *
 * Two roots on purpose: the caller decides the row, and a wrapper here would
 * add a box to whichever region hosts them.
 */
const paletteOpen = useCommandPaletteOpen()
const paletteHint = useCommandHint('shell.commandPalette')
const { toggleTheme } = useDsTheme()
</script>

<template>
  <button type="button" class="shell-status-action touch-target" @click="paletteOpen = true">
    {{ paletteHint ? `${paletteHint} commands` : 'Commands' }}
  </button>
  <button
    type="button"
    class="shell-status-action touch-target"
    aria-label="Toggle theme"
    @click="toggleTheme()"
  >
    <UIcon name="i-lucide-swatch-book" class="shell-status-action__glyph" />
  </button>
</template>

<style scoped>
/* Chrome-component geometry, in the chrome idiom (design-system.md §15b). */
.shell-status-action {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: var(--ds-radius-xs);
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.shell-status-action:hover {
  background: var(--ds-bg-hover);
}

/* `focusRingCompact` written out: a 1px ring in the focus-ring colour. */
.shell-status-action:focus {
  outline: none;
}

.shell-status-action:focus-visible {
  box-shadow: 0 0 0 1px var(--ds-focus-ring-color);
}

.shell-status-action__glyph {
  width: 14px;
  height: 14px;
}
</style>
