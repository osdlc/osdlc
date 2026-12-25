// The `editor` settings section the editable markdown surfaces read from:
// whether the fixed toolbar shows, and whether vim modal editing is on.
// Registered by `settings.client.ts`. Editable `MdSurface` mounts read
// through here rather than `useSettingsSection('editor')` directly, so the
// defaults and the same-window refresh live in one place.
//
// `useSettingsSection`'s `model` alone misses a same-window save: the
// Settings surface renders as an in-page modal on the browser host (see
// `pages/settings.vue`), and its cross-window channel deliberately drops the
// sending realm's own message (`useSettingsSection.ts`'s header). The
// realm-local `settings:saved` hook is the other half of that split —
// listening for it here is what lets a toggle in that modal reach an
// already-mounted surface without a page reload.
import { computed, getCurrentScope, onScopeDispose } from 'vue'

/**
 * The id of the frame's Editor settings section, and the settings namespace its
 * values are saved in.
 *
 * @experimental
 */
export const EDITOR_SETTINGS_NAMESPACE = 'editor'

const EDITOR_SETTINGS_DEFAULTS = {
  vimMode: false,
  showToolbar: true,
} as const

/**
 * The saved editor preferences, for a component that mounts an editable
 * `MdSurface`: `vimMode`, `showToolbar`, and `toolbar`, which is `showToolbar`
 * as the surface's `toolbar` prop. They follow a save from this window or
 * another one. Until the settings load, vim mode is off and the toolbar shows.
 *
 * Call it in a component's `setup`.
 *
 * @experimental
 */
export function useEditorSettings() {
  const { model, load } = useSettingsSection(EDITOR_SETTINGS_NAMESPACE)

  const nuxtApp = useNuxtApp()
  const unhook = nuxtApp.hook(
    'settings:saved' as never,
    ((namespace: string) => {
      if (namespace === EDITOR_SETTINGS_NAMESPACE) void load()
    }) as never,
  )
  if (getCurrentScope()) onScopeDispose(() => unhook())

  const showToolbar = computed<boolean>(
    () => model.value.showToolbar ?? EDITOR_SETTINGS_DEFAULTS.showToolbar,
  )

  return {
    vimMode: computed<boolean>(() => model.value.vimMode ?? EDITOR_SETTINGS_DEFAULTS.vimMode),
    showToolbar,
    /** `MdSurface`'s `toolbar` prop for the setting. */
    toolbar: computed(() => (showToolbar.value ? 'fixed' : false) as 'fixed' | false),
  }
}
