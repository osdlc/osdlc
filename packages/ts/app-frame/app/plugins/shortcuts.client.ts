// Client-only boot plugin: the shell verb behind the shortcuts panel
// (`ShellShortcuts.vue`), registered like the ⌘K verbs in
// `command-palette.client.ts`.
//
// No `when`, so ⌘/ works from anywhere, a text control included: it holds
// `mod`, and the markdown editor leaves `Mod-/` unbound for it.
//
// The context is captured HERE, before the panel opens: opening moves focus,
// which rewrites `inputFocus` and `panelFocus.*`, and the panel's "Active
// here" means where the person was, not the panel's own filter box. Chosen
// from the ⌘K palette, focus is already in the palette, so the context taken
// as that surface opened is used instead.
import { snapshotContext } from '../utils/shortcutSheet'

export default defineNuxtPlugin(() => {
  const commands = useWindowCommands()
  const keys = useContextKeys()
  const shortcuts = useShortcuts()
  const take = () => snapshotContext(commands.value, (key) => keys.get(key), shortcuts.value)
  const surface = trackSurfaceOpen(take)

  usePlatform().commands.push({
    id: 'shell.showShortcuts',
    title: 'Help: Keyboard shortcuts',
    keybinding: 'mod+/',
    run: () => toggleShortcutsPanel(take, surface.current()),
  })
})
