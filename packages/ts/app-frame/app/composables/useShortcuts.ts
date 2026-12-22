/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * Display-only chords: the ones a keymap outside the dispatcher handles (an
 * editor's, a widget's own), declared so the shortcuts panel can list them
 * beside the commands. Nothing here runs: the palette and the keydown
 * dispatcher read commands only, so a row registered here reaches neither.
 *
 * A module registers rows from its `setup` (`ctx.registerShortcuts`) and they
 * leave with it; `registerShortcuts` is the same door outside a module.
 */
import { computed, reactive, ref, type ComputedRef, type Ref } from 'vue'
import type { ShortcutDecl } from './useContributions'
import type { ContextValue } from '../utils/when'

/**
 * A row plus the module it came from.
 *
 * @experimental
 */
export interface RegisteredShortcut extends ShortcutDecl {
  from: string
}

// SPA-only singleton (`ssr: false` everywhere), mirroring useDocs.ts.
const state = reactive<{ rows: RegisteredShortcut[] }>({ rows: [] })

/**
 * Register display-only rows for `from`. Returns a disposer that removes them.
 *
 * @experimental
 */
export function registerShortcuts(from: string, rows: readonly ShortcutDecl[]): () => void {
  const added: RegisteredShortcut[] = []
  for (const row of rows) {
    if (state.rows.some((r) => r.from === from && r.id === row.id)) {
      console.warn(`[shortcuts] duplicate shortcut id ignored: ${from}/${row.id}`)
      continue
    }
    const entry = { ...row, from }
    state.rows.push(entry)
    added.push(state.rows[state.rows.length - 1]!)
  }
  return () => {
    for (const entry of added) {
      const index = state.rows.indexOf(entry)
      if (index !== -1) state.rows.splice(index, 1)
    }
  }
}

/**
 * Every registered display-only row, in registration order.
 *
 * @experimental
 */
export function useShortcuts(): ComputedRef<readonly RegisteredShortcut[]> {
  return computed(() => state.rows)
}

/**
 * Drop every row. Test-only.
 *
 * @experimental
 */
export function resetShortcuts(): void {
  state.rows.splice(0)
}

/**
 * Context keys as they stood when the panel opened.
 *
 * @experimental
 */
export type ContextSnapshot = ReadonlyMap<string, ContextValue>

const open = ref(false)
const snapshot = ref<ContextSnapshot>(new Map())

/**
 * The shortcuts panel's open state and the context it was opened in.
 *
 * @experimental
 */
export function useShortcutsPanel(): { open: Ref<boolean>; snapshot: Ref<ContextSnapshot> } {
  return { open, snapshot }
}

/**
 * The ⌘/ verb: close the panel, or open it with the context where the person
 * was. `take` reads the context keys now. Run from the ⌘K palette, focus is in
 * the palette's input, so `surface` (the context taken as the surface opened)
 * stands in when given.
 *
 * @experimental
 */
export function toggleShortcutsPanel(
  take: () => ContextSnapshot,
  surface: ContextSnapshot | null = null,
): void {
  if (open.value) {
    open.value = false
    return
  }
  snapshot.value = surface ?? take()
  open.value = true
}
