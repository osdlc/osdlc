/**
 * Whether the OS draws its traffic lights over this window's content: the
 * host asked for an overlay titlebar (`appConfig.shell.overlayTitlebar`, or
 * `chrome.titlebar: 'merged'`, which implies it) and this is the main
 * workbench window. A focused or surface window opens OS-decorated.
 *
 * `ShellTitlebar` reserves the lights' space and carries the drag region when
 * this is true. A page that hides the titlebar (`hideTitlebar`) takes both
 * jobs over: it keeps the lights' corner clear and marks its own top strip
 * `data-tauri-drag-region`.
 */
import { computed, type ComputedRef } from 'vue'
import { useOverlayTitlebar } from './useExperienceStrip'
import { useShellChrome } from './useShellChrome'
import { MAIN_SHELL_WINDOW_ID, useShellWindow } from './useShellWindow'

/**
 * True when the host's config asks for an overlay titlebar and this is the main
 * window. Whatever fills the top strip must then leave room for the traffic
 * lights and carry the drag region. It follows the config alone and does not
 * check which OS or runtime the app is in.
 *
 * @experimental
 */
export function useWindowOverlayTitlebar(): ComputedRef<boolean> {
  const overlay = useOverlayTitlebar()
  const chrome = useShellChrome()
  const shellWindow = useShellWindow()
  return computed(
    () =>
      (overlay.value || chrome.value.titlebar === 'merged') &&
      shellWindow.value.id === MAIN_SHELL_WINDOW_ID,
  )
}
