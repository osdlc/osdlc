import { ref } from 'vue'
import { PANEL_PANE } from '@osdlc/app-frame/app/composables/usePanelRegion'
import { registerSettings } from '@osdlc/app-frame/app/composables/useSettings'
import { isAppChord, isEditableEvent, matchChord, parseChord } from '@osdlc/ui/app/utils/chords'

/**
 * The Nuxt auto-imports the frame and the terminal's key policy read, as
 * globals, for the stories that mount the module in the frame. Imported for
 * its side effect; each story adds its own `useWindowCommands`.
 */
Object.assign(globalThis, {
  registerSettings,
  registerContextMenu: () => () => {},
  registerDeepLink: () => () => {},
  matchChord,
  isAppChord,
  isEditableEvent,
  parseChord,
  useDsOs: () => ({ os: ref(navigator.platform.includes('Mac') ? 'mac' : 'windows') }),
})

/**
 * The panel region's store, saved collapsed, so a story starts with the panel
 * closed. The frame shows the region once a panel is in it, and the terminal's
 * panel arrives after access is granted, after mount, so collapsing on mount
 * is too early.
 */
export const collapsedStore = {
  get: () => ({ [PANEL_PANE]: { collapsed: true } }),
  set: () => {},
}
