import { nextTick, onScopeDispose, watch } from 'vue'
import { useContextKeys } from './useContextKeys'
import { registerContextMenu } from './useContextMenu'
import { usePlatform } from './useContributions'
import { currentDetachedView, useViewHost } from './useDetachedViews'
import {
  movePanel,
  panelLocationOf,
  PANEL_LOCATIONS,
  type PanelLocation,
} from './usePanelLocations'
import { forgetPanelSelection, selectPanelAt, useActivePanelRegion } from './usePanelRegion'
import { useShellWindow } from './useShellWindow'

/**
 * The commands, context keys and tab menu row of detachable frames.
 *
 *   view.detach  "View: Move to New Window". Moves the showing panel into its
 *                own window. Offered under `when: viewDetachable`, in the
 *                workbench window only.
 *   view.dock    "View: Move Back to Main Window". Runs inside a detached
 *                window, under `when: viewDetached`.
 *
 *   view.moveToLeft / view.moveToRight / view.moveToBottom
 *                "View: Move Panel to the Left / Right / Bottom". Offered under
 *                `when: viewMovableToLeft` etc., which is false while the target
 *                panel already sits there or is not one the viewer may see.
 *
 * The same `view.detach` and `view.moveTo*` are rows of the panel tab's context
 * menu (`panel-tab`), so the palette and the menu cannot disagree. The rows
 * repeat the commands' workbench-only gate themselves: a context menu row has
 * no `windows` field, and a focused or surface window that mounts a panel tab
 * would otherwise offer a detach whose window reports to the main window.
 *
 * The palette commands act on the TARGET panel: the one with focus if any
 * (`panelFocus.<id>`), else the showing tab of the bottom, left, then right region.
 */

/**
 * Context key: the panel the view commands act on can move to its own window.
 *
 * @experimental
 */
export const VIEW_KEY_DETACHABLE = 'viewDetachable'
/**
 * Context key: this window is a detached view, so it can be docked back.
 *
 * @experimental
 */
export const VIEW_KEY_DETACHED = 'viewDetached'

/**
 * The context menu target type the region's tabs open. The subject is the panel id.
 *
 * @experimental
 */
export const PANEL_TAB_TARGET = 'panel-tab'

/**
 * Context keys, one per destination: the target panel exists and is not already there.
 *
 * @experimental
 */
export const VIEW_KEY_MOVABLE: Record<PanelLocation, string> = {
  left: 'viewMovableToLeft',
  right: 'viewMovableToRight',
  bottom: 'viewMovableToBottom',
}

const MOVE_COMMANDS: Record<PanelLocation, { id: string; title: string; label: string }> = {
  left: { id: 'view.moveToLeft', title: 'View: Move Panel to the Left', label: 'Move to Left' },
  right: { id: 'view.moveToRight', title: 'View: Move Panel to the Right', label: 'Move to Right' },
  bottom: {
    id: 'view.moveToBottom',
    title: 'View: Move Panel to the Bottom',
    label: 'Move to Bottom',
  },
}

/**
 * The ids of the commands that {@link useViewCommands} registers.
 *
 * @experimental
 */
export const VIEW_COMMAND_IDS = [
  'view.detach',
  'view.dock',
  ...PANEL_LOCATIONS.map((l) => MOVE_COMMANDS[l].id),
] as const

/** Region precedence when no panel has focus. */
const TARGET_ORDER: readonly PanelLocation[] = ['bottom', 'left', 'right']

/**
 * The panel the palette's view commands act on, or undefined when no region shows one.
 *
 * @experimental
 */
export function currentPanelTarget(): string | undefined {
  const keys = useContextKeys()
  const showing = TARGET_ORDER.flatMap((l) => {
    // A region a page hid (`hidePanels`) or that is empty offers no panel.
    const region = useActivePanelRegion(l).value
    const id = region?.available.value ? region.activeId.value : undefined
    return id === undefined ? [] : [id]
  })
  return showing.find((id) => keys.get(`panelFocus.${id}`)) ?? showing[0]
}

/** Move a panel, make it the showing tab there, and open the region if it was collapsed. */
async function moveAndReveal(panelId: string, location: PanelLocation): Promise<void> {
  const from = panelLocationOf(panelId)
  if (!movePanel(panelId, location)) return
  if (from !== undefined) forgetPanelSelection(from, panelId)
  selectPanelAt(location, panelId)
  // The destination's pane is shown by a watcher on its `available`; let it run
  // before `reveal`, which does nothing to a pane that is still hidden.
  await nextTick()
  useActivePanelRegion(location).value?.reveal()
}

let registered = false

/**
 * Register the commands and the tab menu row once per session, like `usePanelCommands`.
 *
 * @experimental
 */
export function useViewCommands(): void {
  if (registered) return
  registered = true
  const platform = usePlatform()
  const shellWindow = useShellWindow()
  const inWorkbench = () => shellWindow.value.mode === 'workbench'
  const specs = [
    {
      id: 'view.detach',
      title: 'View: Move to New Window',
      when: VIEW_KEY_DETACHABLE,
      windows: ['workbench'] as const,
      run: () => {
        const id = currentPanelTarget()
        if (id && useViewHost().canDetach(id)) void useViewHost().detach(id)
      },
    },
    {
      id: 'view.dock',
      title: 'View: Move Back to Main Window',
      when: VIEW_KEY_DETACHED,
      windows: ['surface'] as const,
      run: () => currentDetachedView()?.dock(),
    },
    ...PANEL_LOCATIONS.map((location) => ({
      id: MOVE_COMMANDS[location].id,
      title: MOVE_COMMANDS[location].title,
      when: VIEW_KEY_MOVABLE[location],
      windows: ['workbench'] as const,
      run: () => {
        const id = currentPanelTarget()
        if (id) void moveAndReveal(id, location)
      },
    })),
  ]
  for (const spec of specs) {
    if (!platform.commands.some((c) => c.id === spec.id)) platform.commands.push(spec)
  }
  registerContextMenu(PANEL_TAB_TARGET, [
    {
      id: 'view.detach',
      label: 'Move to New Window',
      when: (panelId) => inWorkbench() && useViewHost().canDetach(String(panelId)),
      run: (panelId) => void useViewHost().detach(String(panelId)),
    },
    ...PANEL_LOCATIONS.map((location) => ({
      id: MOVE_COMMANDS[location].id,
      label: MOVE_COMMANDS[location].label,
      when: (panelId: unknown) => {
        if (!inWorkbench()) return false
        const at = panelLocationOf(String(panelId))
        return at !== undefined && at !== location
      },
      run: (panelId: unknown) => void moveAndReveal(String(panelId), location),
    })),
  ])
}

/**
 * Keep `viewDetachable` and the `viewMovableTo*` keys true while the target
 * panel can leave the window or move to that region. Call it from the layout
 * that owns the regions, inside its scope.
 *
 * @experimental
 */
export function useViewDetachKey(): void {
  const keys = useContextKeys()
  const host = useViewHost()
  // One `watch` callback rather than `watchEffect`: `keys.set` reads the key.
  watch(
    () => {
      const id = currentPanelTarget()
      const at = id === undefined ? undefined : panelLocationOf(id)
      return { detachable: id !== undefined && host.canDetach(id), at }
    },
    ({ detachable, at }) => {
      keys.set(VIEW_KEY_DETACHABLE, detachable)
      for (const location of PANEL_LOCATIONS) {
        keys.set(VIEW_KEY_MOVABLE[location], at !== undefined && at !== location)
      }
    },
    { immediate: true },
  )
  onScopeDispose(() => {
    keys.set(VIEW_KEY_DETACHABLE, undefined)
    for (const location of PANEL_LOCATIONS) keys.set(VIEW_KEY_MOVABLE[location], undefined)
  })
}
