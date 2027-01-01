import { onScopeDispose, shallowRef, toValue, watchEffect, type MaybeRefOrGetter } from 'vue'
import type { PaneGroupController } from '@osdlc/panes-vue'

/**
 * Registers the shell's pane toggle/focus commands into the platform command
 * registry (`usePlatform().commands`), so `useKeybindings` — the single global
 * keydown dispatcher — drives them through the SAME chord machinery as every
 * other command. No second `window` listener is added here.
 *
 * The commands live for the app session (pushed once, like
 * `command-palette.client.ts`) but only *do* anything while a pane group is
 * mounted: every handler reads the module-scoped `activeController` below, so
 * with no group mounted (ref null) each command is a no-op and the palette
 * still lists them without effect. Binding the live controller through
 * a module ref — rather than closing over the arg directly — keeps the handlers
 * correct across a layout remount (a fresh controller re-binds; the old one
 * clears on scope dispose).
 *
 * Chords use the `mod+` convention (⌘ on macOS, Ctrl elsewhere, per
 * `@osdlc/ui`'s `chords.ts`). `mod+1..4` map to the four regions.
 *
 * The numbers follow the order these commands were added, not the panes' left-
 * to-right order: `mod+1..3` are what a user's hands already know, and the
 * scope rail — the last region to get one — takes `mod+4` rather than renumber
 * three existing bindings. Every keybinding is published through the command
 * registry, which is what the palette's chord hints read.
 */

// The pane group currently mounted, or null. Commands read this so they stay
// inert when no group is mounted and always target the live controller.
const activeController = shallowRef<PaneGroupController | null>(null)

/**
 * The live pane-group controller, or null when none is mounted.
 *
 * Exposed so shell chrome that OFFERS panel toggles — the titlebar's ◫ layout
 * control — drives the same controller the commands and the keybindings drive.
 * There is exactly one pane state; a menu that kept its own booleans would be
 * a second source of truth that silently disagrees the moment a pane is
 * collapsed by dragging its divider.
 *
 * Read-only by contract: callers toggle through the controller's own methods,
 * they do not reassign this ref (`usePaneCommands` owns the binding).
 *
 * @experimental
 */
export function useActivePaneController() {
  return activeController
}

/**
 * Close the side pane that is open as a drawer, if one is. The layout opens side
 * panes as drawers in a narrow window (`useNarrowWindow`) and closes them after
 * a navigation. Call this where the user picks something in a side pane and no
 * navigation follows, e.g. the note that is already open.
 *
 * @experimental
 */
export function closePaneDrawer(): void {
  const controller = activeController.value
  if (controller?.drawers?.value) controller.setPeeking(null)
}

interface PaneCommandSpec {
  id: string
  title: string
  keybinding: string
  run: () => void
}

// `main` is a non-collapsible flex pane, so it gets `focus`; the collapsible
// `scope`/`secondary`/`aux` rails get `toggle` (which also focuses — see the
// controller's `toggle`). Every handler no-ops when `activeController` is null,
// and so does one naming a region the mounted group does not have — a layout
// without a scope rail simply has an inert command. That second guard is ours,
// not the controller's: its `focus` of an unknown id unfocuses every pane.
function onPane(id: string, verb: 'toggle' | 'focus'): void {
  const controller = activeController.value
  if (controller?.state[id]) controller[verb](id)
}

const PANE_COMMANDS: PaneCommandSpec[] = [
  {
    id: 'shell.togglePane.secondary',
    title: 'View: Toggle Navigation Pane',
    keybinding: 'mod+1',
    run: () => onPane('secondary', 'toggle'),
  },
  {
    id: 'shell.focusPane.main',
    title: 'View: Focus Main Pane',
    keybinding: 'mod+2',
    run: () => onPane('main', 'focus'),
  },
  {
    id: 'shell.togglePane.aux',
    title: 'View: Toggle Details Pane',
    keybinding: 'mod+3',
    run: () => onPane('aux', 'toggle'),
  },
  {
    id: 'shell.togglePane.scope',
    title: 'View: Toggle Scope Pane',
    keybinding: 'mod+4',
    run: () => onPane('scope', 'toggle'),
  },
]

// Push the command set into the shared registry at most once per app session,
// even if the shell layout's setup re-runs across a remount (mirrors
// `command-palette.client.ts`'s "must not double-push" concern).
let registered = false

/**
 * Register the frame's pane commands (`mod+1` to `mod+4`) and point them at one
 * pane group. Call it in the setup of the layout that hosts the group. The
 * commands are registered once and stay in the palette; with no group mounted
 * they do nothing.
 *
 * @param controller The layout-hosted `<PaneGroup>` controller (its exposed
 * `controller`), as a ref/getter that resolves to null before mount / after
 * unmount. Pass e.g. `computed(() => paneGroupRef.value?.controller ?? null)`.
 *
 * @experimental
 */
export function usePaneCommands(
  controller: MaybeRefOrGetter<PaneGroupController | null | undefined>,
) {
  const platform = usePlatform()

  if (!registered) {
    for (const spec of PANE_COMMANDS) {
      if (platform.commands.some((c) => c.id === spec.id)) continue
      platform.commands.push(spec)
    }
    registered = true
  }

  // Bind the live controller for as long as this scope (the layout) is mounted.
  watchEffect(() => {
    activeController.value = toValue(controller) ?? null
  })
  onScopeDispose(() => {
    activeController.value = null
  })
}
