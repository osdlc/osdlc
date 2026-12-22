/**
 * useDsTheme — light/dark/system preference for @osdlc/ui apps
 * (docs/guide/design-system.md §4).
 *
 * Store-free composable over `@nuxtjs/color-mode` (bundled by @nuxt/ui,
 * `classSuffix: ''`), which owns persisting the preference and toggling
 * the `.dark` class on `<html>` — the ONLY dark-mode switch in this
 * system. "system" follows `prefers-color-scheme` but always lands as
 * the presence/absence of `.dark`; light is the no-class default.
 *
 * Components never call this — they consume `--ds-*` tokens, which IS
 * their dark-mode support. This is for app chrome (theme pickers,
 * settings panes) and for handing `isDark` to canvas/SVG surfaces that
 * pick per-mode colors.
 *
 * @experimental
 */

import { computed } from 'vue'
import { useColorMode } from '#imports'

export type DsThemePreference = 'light' | 'dark' | 'system'
export type DsResolvedTheme = 'light' | 'dark'

export function useDsTheme() {
  const colorMode = useColorMode()

  /** Two-way user preference: light / dark / system. */
  const preference = computed<DsThemePreference>({
    get() {
      const pref = colorMode.preference
      if (pref === 'light' || pref === 'dark' || pref === 'system') {
        return pref
      }
      return 'system'
    },
    set(value: DsThemePreference) {
      colorMode.preference = value
    },
  })

  /**
   * What's actually applied right now ('system' resolved to a mode). On the server `value` stays
   * 'system', so resolve from `preference`; an unresolved 'system' is light until the browser's
   * script runs.
   */
  const resolvedTheme = computed<DsResolvedTheme>(() => {
    const applied = colorMode.value === 'system' ? colorMode.preference : colorMode.value
    return applied === 'dark' ? 'dark' : 'light'
  })

  const isDark = computed(() => resolvedTheme.value === 'dark')

  function setTheme(value: DsThemePreference) {
    colorMode.preference = value
  }

  /** Flip between explicit light and dark (leaves 'system' behind). */
  function toggleTheme() {
    setTheme(isDark.value ? 'light' : 'dark')
  }

  return {
    preference,
    resolvedTheme,
    isDark,
    setTheme,
    toggleTheme,
  }
}
