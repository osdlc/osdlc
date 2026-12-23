import { ref } from 'vue'
import { permittedPanels, type PanelContribution } from './useContributions'
import { storageKey } from '../utils/storagePrefix'

/**
 * Where each panel sits now. A contribution names its default
 * `location`; the user can move a panel between the left, right and bottom
 * regions, and the move persists here, apart from the contribution and apart
 * from detach. A detached panel keeps its entry, so docking returns it to the
 * region it left.
 *
 * Only moves away from the default are stored: moving a panel back to the
 * location its contribution names drops the entry.
 */

/**
 * @experimental
 */
export type PanelLocation = PanelContribution['location']

/**
 * @experimental
 */
export const PANEL_LOCATIONS: readonly PanelLocation[] = ['left', 'right', 'bottom']

/**
 * localStorage key of the `{ [panelId]: location }` map of moved panels.
 *
 * @experimental
 */
export function panelLocationStoreKey(): string {
  return storageKey('panel-locations')
}

function isLocation(value: unknown): value is PanelLocation {
  return PANEL_LOCATIONS.includes(value as PanelLocation)
}

function read(): Record<string, PanelLocation> {
  try {
    const raw =
      typeof window !== 'undefined' ? window.localStorage.getItem(panelLocationStoreKey()) : null
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => isLocation(v))) as Record<
      string,
      PanelLocation
    >
  } catch {
    return {}
  }
}

function write(moved: Record<string, PanelLocation>): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(panelLocationStoreKey(), JSON.stringify(moved))
    }
  } catch {
    // Storage is absent or full: the move still holds for this session.
  }
}

/** Panels the user moved off their default, by id. Module-level: one per window. */
const moved = ref<Record<string, PanelLocation>>(read())

/**
 * Where a panel sits now: the user's move if any, else its contribution's default.
 *
 * @experimental
 */
export function effectiveLocation(
  panel: Pick<PanelContribution, 'id' | 'location'>,
): PanelLocation {
  return moved.value[panel.id] ?? panel.location
}

/**
 * The location of a permitted panel by id, or undefined when none has that id. A panel the
 * viewer may not see answers like an unknown id.
 *
 * @experimental
 */
export function panelLocationOf(panelId: string): PanelLocation | undefined {
  const panel = permittedPanels().find((p) => p.id === panelId)
  return panel ? effectiveLocation(panel) : undefined
}

/**
 * Move a permitted panel to a region and persist it. False, with nothing written, when the id
 * is not contributed or the viewer may not see it.
 *
 * @experimental
 */
export function movePanel(panelId: string, location: PanelLocation): boolean {
  const panel = permittedPanels().find((p) => p.id === panelId)
  if (!panel) return false
  const next = { ...moved.value }
  if (location === panel.location) delete next[panelId]
  else next[panelId] = location
  moved.value = next
  write(next)
  return true
}

/**
 * Re-read the persisted moves, as a reload would. For tests.
 *
 * @experimental
 */
export function reloadPanelLocations(): void {
  moved.value = read()
}

/**
 * Forget every move and the stored copy; for tests, which share this module-level state.
 *
 * @experimental
 */
export function resetPanelLocations(): void {
  moved.value = {}
  try {
    if (typeof window !== 'undefined') window.localStorage.removeItem(panelLocationStoreKey())
  } catch {
    // Nothing stored to remove.
  }
}
