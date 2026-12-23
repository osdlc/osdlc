<script setup lang="ts">
// @experimental
/**
 * How many experiences THIS window has — the status bar's leading readout.
 *
 * Its own component because a quiet window moves it: with
 * `appConfig.shell.chrome.statusbar: 'quiet'` there is no status bar, and the
 * count renders in the titlebar's trailing region instead. One readout with two
 * mount points has to be one piece of markup, or the two would drift and
 * `data-shell-module-count` would name two different numbers.
 *
 * The WINDOW's roster, not the whole registry: a module declaring
 * `windows: ['workbench']` contributes nothing to a focused window, and this
 * count must agree with the experience axis beside it.
 */
const windowModules = useWindowModules()
</script>

<template>
  <span data-shell-module-count>
    {{ windowModules.length }}
    experience{{ windowModules.length === 1 ? '' : 's' }}
  </span>
</template>
