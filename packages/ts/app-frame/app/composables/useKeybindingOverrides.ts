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
 * The overrides in a stored value. Anything that is not a list of chords the
 * dispatcher can match is left out, so a hand-edited file cannot break it.
 *
 * @experimental
 */
export function parseKeybindingOverrides(values: unknown): KeybindingOverrides {
  const stored = (values as { overrides?: unknown } | null | undefined)?.overrides
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {}
  return Object.fromEntries(
    Object.entries(stored).filter(
      ([, chords]) =>
        Array.isArray(chords) && chords.every((c) => typeof c === 'string' && isValidChord(c)),
    ),
  )
}

// One per window (SPA only), as the other registries.
const overrides = ref<KeybindingOverrides>({})
const error = ref<unknown>(null)
/** Reads and writes run one after another, so a slow one cannot undo a later one. */
let queue: Promise<unknown> = Promise.resolve()

async function read(): Promise<Record<string, unknown>> {
  const { values_json } = await useTransport().settingGetNamespace(KEYBINDINGS_NAMESPACE)
  const values: unknown = values_json ? JSON.parse(values_json) : {}
  return typeof values === 'object' && values !== null && !Array.isArray(values)
    ? (values as Record<string, unknown>)
    : {}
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
  const ok = await enqueue(async () => {
    overrides.value = parseKeybindingOverrides(await read())
  })
  if (!ok) console.warn('[keybindings] could not load your shortcuts', error.value)
  return ok
}

/** Save `change` on top of what the host holds now, then apply it in this window and the others. */
function update(
  change: (current: KeybindingOverrides) => Record<string, readonly string[]>,
): Promise<boolean> {
  return enqueue(async () => {
    const values = await read()
    const next = change(parseKeybindingOverrides(values))
    await useTransport().settingSetNamespace({
      namespace: KEYBINDINGS_NAMESPACE,
      values_json: JSON.stringify({ ...values, overrides: next }),
    })
    overrides.value = next
    publishShell(SETTINGS_SAVED_TOPIC, KEYBINDINGS_NAMESPACE)
  })
}

/**
 * The person's own shortcuts and how to change them.
 *
 * - `overrides` holds the chords by command id, and `error` why the last read or
 *   write failed.
 * - `set(id, chords)` replaces a command's chords; an empty list unbinds it. It
 *   throws for a chord that names no key.
 * - `reset(id)` goes back to the declared chords.
 *
 * `set` and `reset` apply once the host has saved, and resolve to `false` when
 * it could not.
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
    set(id, chords) {
      const bad = chords.find((chord) => !isValidChord(chord))
      if (bad !== undefined) throw new Error(`not a keyboard shortcut: ${JSON.stringify(bad)}`)
      return update((current) => ({ ...current, [id]: [...chords] }))
    },
    reset: (id) =>
      update((current) => Object.fromEntries(Object.entries(current).filter(([k]) => k !== id))),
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
