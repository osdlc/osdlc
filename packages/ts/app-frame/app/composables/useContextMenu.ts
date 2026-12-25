import { reactive, toRaw } from 'vue'
import {
  permitted,
  type ContextMenuGroupDecl,
  type ContextMenuItemDecl,
  type ContextMenuRow,
} from './useContributions'
import { keybindingEnv, resolveKeybinding, type KeybindingSpec } from '../utils/keybinding'

// Mirrors the `ui` layer's `DsMenu.vue` `DsMenuGroup`/`DsMenuItem` shape.
// Not imported across the package boundary — cross-layer type imports
// don't resolve the way component auto-imports do (see ShellPalette.vue's
// note on the same constraint); this registry only needs to match the
// shape `DsContextMenu`'s `groups` prop expects.
interface DMenuItemShape {
  key: string
  label: string
  disabled?: boolean
  intent?: 'neutral' | 'danger'
  trailingHint?: string
}

interface DMenuGroupShape {
  label?: string
  items: DMenuItemShape[]
}

// SPA-only singleton (ssr: false everywhere), like useSettings.ts. Keyed by targetType (a kebab string namespaced by
// whoever registers it, e.g. 'note'); each targetType APPENDS across
// calls rather than deduping by id — multiple experiences may legitimately
// contribute rows into the same targetType (closer to the extensions
// fan-out's accumulate-don't-overwrite behavior than commands/settings'
// dedupe-by-id).
const registry = reactive<Record<string, ContextMenuItemDecl[]>>({})

/** The same, for the groups resolved per open — see `ContextMenuGroupDecl`. */
const groupRegistry = reactive<Record<string, ContextMenuGroupDecl[]>>({})

interface OpenState {
  open: boolean
  x: number
  y: number
  groups: DMenuGroupShape[]
}

const state = reactive<OpenState>({
  open: false,
  x: 0,
  y: 0,
  groups: [],
})

// The currently-open menu's filtered/sorted raw items + captured subject,
// kept alongside `state` so `dispatch` can find the right `run` without
// re-deriving the filter (a fresh right-click could change eligibility).
let activeItems: ContextMenuItemDecl[] = []
let activeSubject: unknown = undefined

/**
 * The currently-open menu's DYNAMIC rows, key to what running one does. A map
 * rather than a second lookup through the decls: a group's rows are whatever
 * the host answered, so there is nothing left to re-derive them from.
 */
let activeGroupRows = new Map<string, () => void | Promise<void>>()

/**
 * Which open the rows belong to. Only `openFor` bumps it, so it tells one
 * right-click from the next, not an open menu from a closed one. A `list` that
 * settles after a second right-click opened a different menu writes nothing,
 * the same staleness rule the trees' reads use and for the same reason: the
 * probe behind it cannot actually be cancelled. One that settles after a plain
 * close still fills the closed menu's rows, which the next open replaces.
 * `dispatch` reads it the same way, so a slow row's late close cannot shut a
 * menu opened after it.
 */
let openToken = 0

/**
 * A group row's key: its group's id and its own, so a host's row id cannot
 * collide with a static item's id or with another group's rows. The
 * namespacing never leaves this module — `run` is handed back the bare row id.
 * NUL as the separator, written as its escape so it is visible here: it is the
 * one byte an id minted by a host cannot contain. The empty row id belongs to
 * the group's own placeholder rows, loading and empty.
 */
const ROW_SEPARATOR = '\u0000'

function rowKey(groupId: string, rowId: string): string {
  return `${groupId}${ROW_SEPARATOR}${rowId}`
}

/**
 * Imperative registration escape hatch, mirroring `registerSettings`. Returns a
 * disposer that withdraws exactly these rows, by identity, so a module's
 * unregister takes back what it added and nothing else.
 *
 * @experimental
 */
export function registerContextMenu(targetType: string, items: ContextMenuItemDecl[]): () => void {
  registry[targetType] ??= []
  registry[targetType]!.push(...items)
  return () => {
    const rows = registry[targetType]
    if (!rows) return
    registry[targetType] = rows.filter((row) => !items.includes(toRaw(row)))
  }
}

/**
 * The same, for groups whose rows are resolved per open.
 *
 * @experimental
 */
export function registerContextMenuGroup(
  targetType: string,
  groups: ContextMenuGroupDecl[],
): () => void {
  groupRegistry[targetType] ??= []
  groupRegistry[targetType]!.push(...groups)
  return () => {
    const current = groupRegistry[targetType]
    if (!current) return
    groupRegistry[targetType] = current.filter((group) => !groups.includes(toRaw(group)))
  }
}

/**
 * The shell's one context menu. `openFor(targetType, subject, x, y)` opens it
 * with the rows registered for that target type that the subject and the viewer
 * are eligible for. `dispatch(key)` runs a row and then closes the menu.
 * `state` is what the menu component draws.
 *
 * Add rows with {@link registerContextMenu} and
 * {@link registerContextMenuGroup}, which are returned here too.
 *
 * @experimental
 */
export function useContextMenu() {
  return { state, registerContextMenu, registerContextMenuGroup, openFor, dispatch }
}

/**
 * The static rows registered for `targetType` that `subject` and the viewer are eligible for.
 *
 * @experimental
 */
export function contextMenuItemsFor(targetType: string, subject: unknown): ContextMenuItemDecl[] {
  return (registry[targetType] ?? [])
    .filter((item) => permitted(item.requires) && (item.when ? item.when(subject) : true))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
}

/**
 * The dynamic groups registered for `targetType` that `subject` and the viewer are eligible for.
 *
 * @experimental
 */
export function contextMenuGroupsFor(targetType: string, subject: unknown): ContextMenuGroupDecl[] {
  return (groupRegistry[targetType] ?? [])
    .filter((group) => permitted(group.requires) && (group.when ? group.when(subject) : true))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
}

/**
 * What one group answers for `subject`. A rejection is the empty list: the
 * menu renders absence and failure the same way, which is the honest reading
 * of both — `useOpenIn`'s `listOpenIn` takes the same position.
 *
 * @experimental
 */
export async function resolveContextMenuGroup(
  group: ContextMenuGroupDecl,
  subject: unknown,
): Promise<ContextMenuRow[]> {
  try {
    return await group.list(subject)
  } catch {
    return []
  }
}

/** Opens the context menu for `targetType` against `subject` at (x, y). */
function openFor(targetType: string, subject: unknown, x: number, y: number) {
  const os = useDsOs().os.value
  const hintFor = (binding: KeybindingSpec | undefined) => {
    const chord = resolveKeybinding(binding, keybindingEnv(os))
    return chord ? chordHint(chord, os) : undefined
  }
  const items = contextMenuItemsFor(targetType, subject)
  // Read only for a row that names a command: the last registration is the one that runs.
  const commandChord = (id: string) => {
    const command = useWindowCommands().value.findLast((c) => c.id === id)
    return command && { hint: command.keybinding && chordHint(command.keybinding, os) }
  }
  const rowHint = (item: ContextMenuItemDecl) => {
    const bound = item.command === undefined ? undefined : commandChord(item.command)
    return bound ? bound.hint : hintFor(item.keybinding)
  }
  const groups = contextMenuGroupsFor(targetType, subject)

  activeItems = items
  activeSubject = subject
  activeGroupRows = new Map()
  openToken += 1
  const mine = openToken

  const drawn: DMenuGroupShape[] = []
  // Omitted rather than empty when nothing static is eligible: DsMenu draws a
  // divider after every group but the last, so an empty one is a bare rule.
  if (items.length > 0) {
    drawn.push({
      items: items.map((item) => ({
        key: item.id,
        label: typeof item.label === 'function' ? item.label(subject) : item.label,
        intent: item.intent,
        trailingHint: rowHint(item),
      })),
    })
  }
  /** Where each group's rows land once they arrive. */
  const slots = groups.map((group) => {
    const index = drawn.length
    drawn.push({
      label: group.label,
      items: [{ key: rowKey(group.id, ''), label: 'Loading…', disabled: true }],
    })
    return index
  })

  state.groups = drawn
  state.x = x
  state.y = y
  state.open = true

  // Asked only once the menu is already on screen: a right-click that drew
  // nothing until a probe returned would read as one that failed to open.
  groups.forEach((group, position) => {
    void resolveContextMenuGroup(group, subject).then((rows) => {
      if (mine !== openToken) return
      const slot = state.groups[slots[position]!]
      if (!slot) return
      for (const row of rows) {
        activeGroupRows.set(rowKey(group.id, row.id), () => group.run(subject, row.id))
      }
      slot.items =
        rows.length > 0
          ? rows.map((row) => ({
              key: rowKey(group.id, row.id),
              label: row.label,
              intent: row.intent,
            }))
          : [
              {
                key: rowKey(group.id, ''),
                label: group.emptyLabel ?? 'Nothing available',
                disabled: true,
              },
            ]
    })
  })
}

/**
 * Dispatches the item matching `key` among the currently-open list, then
 * closes — unless a newer right-click opened another menu while the row ran,
 * which is that menu's to close, not this one's.
 */
async function dispatch(key: string) {
  const mine = openToken
  const item = activeItems.find((i) => i.id === key)
  if (item) {
    await item.run(activeSubject)
  } else {
    await activeGroupRows.get(key)?.()
  }
  if (mine === openToken) state.open = false
}
