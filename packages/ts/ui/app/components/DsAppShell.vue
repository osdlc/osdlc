<script setup lang="ts">
// @experimental
/**
 * DsAppShell — pure-structure composition of the app-chrome regions: titlebar + sidebar + navbar + main +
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
 *
 * It is as high as the visible part of the screen (`dvh`), and stops above the
 * on-screen keyboard, which iOS lays over the page. Its regions keep clear of
 * the safe areas; those insets are 0 unless the head sets `viewport-fit=cover`.
 */
import { useVisualViewport } from '../composables/useVisualViewport'

const viewport = useVisualViewport(() => true)
</script>

<template>
  <div
    class="flex h-dvh w-screen flex-col overflow-hidden bg-(--ds-bg-base) pt-safe-0 pr-safe-0 pb-safe-0 pl-safe-0"
    :style="
      viewport.lift > 0
        ? { height: `calc(100dvh - ${viewport.lift}px)`, paddingBottom: '0px' }
        : undefined
    "
  >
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
