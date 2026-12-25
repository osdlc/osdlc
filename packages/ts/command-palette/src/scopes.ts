import type { PaletteScope } from './types.ts'

/** The active chip: `scope` when a chip has that key, otherwise the first chip. */
export function activeScopeKey<K extends string>(
  scopes: readonly PaletteScope<K>[],
  scope: string | null | undefined,
): K | null {
  return (scopes.find((s) => s.key === scope) ?? scopes[0])?.key ?? null
}

/** The parts of a `beforeinput` event that {@link scopeForPrefix} reads. */
export interface TypedInput {
  inputType: string
  data: string | null
  isComposing: boolean
}

/**
 * The chip a keystroke selects, or `null` when it is text. A prefix counts only when typed as
 * the first character of an empty field: paste, IME composition and a prefix whose chip is
 * already active are text. That last rule is what lets `/usr` be typed under a `/` chip.
 */
export function scopeForPrefix<K extends string>(
  scopes: readonly PaletteScope<K>[],
  active: string | null,
  input: TypedInput,
  fieldValue: string,
): K | null {
  if (input.inputType !== 'insertText' || input.isComposing || !input.data) return null
  if (fieldValue !== '') return null
  const hit = scopes.find((s) => s.prefix === input.data)
  return hit && hit.key !== active ? hit.key : null
}

/**
 * The chip a key moves to from the active one: arrows step and wrap, Home and End jump. `null`
 * for any other key.
 */
export function stepScope<K extends string>(
  scopes: readonly PaletteScope<K>[],
  active: string | null,
  key: string,
): K | null {
  const count = scopes.length
  const at = Math.max(
    0,
    scopes.findIndex((s) => s.key === active),
  )
  const targets: Record<string, number> = {
    Home: 0,
    End: count - 1,
    ArrowRight: (at + 1) % count,
    ArrowDown: (at + 1) % count,
    ArrowLeft: (at - 1 + count) % count,
    ArrowUp: (at - 1 + count) % count,
  }
  return scopes[targets[key] ?? -1]?.key ?? null
}
