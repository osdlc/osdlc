/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * The person's own shortcuts: chords that replace a command's declared ones, by
 * command id. They live in one settings namespace of the host's transport and
 * apply at once to everything that reads `useWindowCommands()`: the dispatcher,
 * the hints, the shortcuts panel and the terminal's key routing.
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { SETTINGS_SAVED_TOPIC } from './useSettingsSection'
import { publishShell } from './useShellChannel'
import { useTransport } from './useTransport'

/**
 * Chords by command id, each replacing the declared ones. An empty list leaves
 * the command unbound.
 *
 * @experimental
 */
export type KeybindingOverrides = Readonly<Record<string, readonly string[]>>

/**
 * The settings namespace the overrides are saved in, as `{ overrides }`.
 *
 * @experimental
 */
export const KEYBINDINGS_NAMESPACE = 'keybindings'

/**
 * The settings section where a person changes them: `/settings?section=<id>`.
 *
 * @experimental
 */
export const KEYBINDINGS_SECTION_ID = 'shell.keybindings'

/**
 * The overrides in a stored value. What the dispatcher cannot match is left
 * out, so a hand-edited file cannot break it: a chord that names no key, and an
 * entry with no other chord, whose command keeps its declared ones.
 *
 * @experimental
 */
export function parseKeybindingOverrides(values: unknown): KeybindingOverrides {
  return Object.fromEntries(
    Object.entries(storedOverrides(values)).flatMap(([id, chords]) => {
      if (!Array.isArray(chords)) return []
      const valid = chords.filter((c): c is string => typeof c === 'string' && isValidChord(c))
      return valid.length > 0 || chords.length === 0 ? [[id, valid]] : []
    }),
  )
}

/** The `overrides` object as stored, unreadable entries included. */
function storedOverrides(values: unknown): Record<string, unknown> {
  const stored = (values as { overrides?: unknown } | null | undefined)?.overrides
  return isObject(stored) ? stored : {}
}

// One per window (SPA only), as the other registries.
const overrides = ref<KeybindingOverrides>({})
const error = ref<unknown>(null)
/** Reads and writes run one after another, so a slow one cannot undo a later one. */
let queue: Promise<unknown> = Promise.resolve()

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Throws for a stored value of another shape, so that no change writes over it. */
async function read(): Promise<Record<string, unknown>> {
  const { values_json } = await useTransport().settingGetNamespace(KEYBINDINGS_NAMESPACE)
  const values: unknown = values_json ? JSON.parse(values_json) : {}
  if (!isObject(values) || !isObject(values.overrides ?? {})) {
    throw new Error('the saved shortcuts are not in a form this version can read')
  }
  return values
}

function enqueue(task: () => Promise<void>): Promise<boolean> {
  const done = queue.then(async () => {
    try {
      await task()
      error.value = null
      return true
    } catch (err) {
      error.value = err
      return false
    }
  })
  queue = done
  return done
}

/**
 * Read the saved overrides again. The frame's boot plugin calls it once the app
 * exists and after every save from another window. A failed read keeps what this
 * window has.
 *
 * @experimental
 */
export async function loadKeybindingOverrides(): Promise<boolean> {
  const didLoad = await enqueue(async () => {
    overrides.value = parseKeybindingOverrides(await read())
  })
  if (!didLoad) console.warn('[keybindings] could not load your shortcuts', error.value)
  return didLoad
}

/**
 * Save `change` on top of what the host holds now, then apply it in this window
 * and the others. Entries this version cannot read stay as they are.
 */
function update(
  change: (stored: Record<string, unknown>) => Record<string, unknown>,
): Promise<boolean> {
  return enqueue(async () => {
    const values = await read()
    const next = { ...values, overrides: change(storedOverrides(values)) }
    // Before the write, so nothing can fail between the save and telling the other windows.
    const applied = parseKeybindingOverrides(next)
    await useTransport().settingSetNamespace({
      namespace: KEYBINDINGS_NAMESPACE,
      values_json: JSON.stringify(next),
    })
    overrides.value = applied
    publishShell(SETTINGS_SAVED_TOPIC, KEYBINDINGS_NAMESPACE)
  })
}

/**
 * The person's own shortcuts and how to change them.
 *
 * - `overrides` holds the chords by command id, and `error` why the last read or
 *   write failed.
 * - `set(id, chords)` replaces a command's chords; an empty list unbinds it. A
 *   chord that names no key is refused.
 * - `reset(id)` goes back to the declared chords.
 *
 * `set` and `reset` apply once the host has saved, and resolve to `false` when
 * it could not, with the reason in `error`.
 *
 * @experimental
 */
export function useKeybindingOverrides(): {
  overrides: ComputedRef<KeybindingOverrides>
  error: Ref<unknown>
  set: (id: string, chords: readonly string[]) => Promise<boolean>
  reset: (id: string) => Promise<boolean>
} {
  return {
    overrides: computed(() => overrides.value),
    error,
    set: (id, chords) =>
      update((stored) => {
        const bad = chords.find((chord) => !isValidChord(chord))
        if (bad !== undefined) throw new Error(`not a keyboard shortcut: ${JSON.stringify(bad)}`)
        return { ...stored, [id]: [...chords] }
      }),
    reset: (id) =>
      update((stored) => Object.fromEntries(Object.entries(stored).filter(([k]) => k !== id))),
  }
}

/**
 * Forget the overrides this window holds, without touching the saved ones. Test-only.
 *
 * @experimental
 */
export function resetKeybindingOverrides(): void {
  overrides.value = {}
  error.value = null
  queue = Promise.resolve()
}
