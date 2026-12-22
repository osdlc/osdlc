<script setup lang="ts">
/**
 * DsAppShell — pure-structure composition of the app-chrome regions (zoo
 * `layouts/default.vue` idiom): titlebar + sidebar + navbar + main +
 * statusbar. It owns ONLY layout (flex/overflow), never fetching, state, or
 * which components live in each region — pass `DsSidebar`, `DsNavbar`,
 * `DsStatusBar`, and page content in via slots.
 *
 * `titlebar` is the one region ABOVE the sidebar/main row, so it spans the
 * whole window the way a real window titlebar does — unlike `navbar`, which
 * starts to the right of the sidebar.
 *
 * Do NOT put page content directly in this component's own markup, and do
 * NOT use it for anything other than the one outermost app frame — nested
 * panes/panels compose inside the `default` slot instead.
 *
 * Consumes: `--ds-bg-base` token (design-system.md §2). No SurfaceTier —
 * this is structure, not a surface.
 */
</script>

<template>
  <div class="flex h-screen w-screen flex-col overflow-hidden bg-(--ds-bg-base)">
    <slot name="titlebar" />
    <div class="flex flex-1 overflow-hidden">
      <slot name="sidebar" />
      <div class="flex flex-1 flex-col overflow-hidden">
        <slot name="navbar" />
        <main class="flex-1 overflow-hidden">
          <slot />
        </main>
      </div>
    </div>
    <slot name="statusbar" />
  </div>
</template>
