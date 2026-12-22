/* oxlint-disable no-console -- the frame reports host contract violations on the console */
import { useContextKeys } from '../composables/useContextKeys'
import { isDesktopRuntime } from '../utils/runtime'
import { parseWhen } from '../utils/when'

// Client-only boot plugin: receives native-menu clicks emitted by the
// Rust side's `on_menu_event` (`app.emit_to(<focused label>, "menu", id)`) and
// dispatches the matching command by id.
//
// No-ops entirely on web, behind the frame's one desktop probe (`isDesktopRuntime`).
//
// Three rules:
//
//   1. The lookup is `useWindowCommands()`, not the whole platform registry.
//      A native menu is app-global on macOS, so the SAME menu is on screen
//      whichever window is in front; a menu id that names a command this window
//      does not have must no-op here rather than reach past the window's own
//      boundary. That is the same rule the palette and the chords follow.
//   2. A command with a `when` runs only while it holds (e.g. File > New is
//      `notes.new`, gated to the notes experience); the native item stays enabled.
//      File > Close Tab (`shell.closeTab`) holds on the desktop whatever the tabs
//      are, so ⌘W reaches its close-the-window fallback.
//   3. The Rust side emits to the FOCUSED window (`emit_to`) instead of
//      broadcasting, so one menu click runs one command in one window. Without
//      that, "Command Palette" opened a palette in every open window at once.
//      That only holds for a listener scoped to THIS window: Tauri delivers an
//      `emit_to` to every handler registered with the global `listen` (target
//      `Any`), so the listener is `getCurrentWebviewWindow().listen`, the same
//      as `useFrameBus.ts`.
export default defineNuxtPlugin(() => {
  const isTauri = isDesktopRuntime()
  if (!isTauri) return

  // Resolved once, outside the listener: `useWindowCommands()` is a computed
  // over reactive registries, so the handle stays live while the read inside
  // the listener always sees the current answer.
  const commands = useWindowCommands()

  import('@tauri-apps/api/webviewWindow').then(({ getCurrentWebviewWindow }) => {
    void getCurrentWebviewWindow().listen<string>('menu', (event) => {
      const id = event.payload
      const command = commands.value.find((c) => c.id === id)
      if (command) {
        // A menu item is always enabled, so honour the command's `when` here,
        // as the chord dispatcher does; a failing clause is a no-op.
        if (command.when) {
          const contextKeys = useContextKeys()
          const editable = isEditableTarget(document.activeElement)
          const lookup = (key: string) => (key === 'inputFocus' ? editable : contextKeys.get(key))
          if (!parseWhen(command.when).evaluate(lookup)) return
        }
        command.run('menu')
      } else {
        console.debug(`[menu-bridge] no command registered for menu id: ${id}`)
      }
    })
  })
})
