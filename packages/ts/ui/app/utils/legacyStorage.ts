/**
 * Moves stored preferences from an old key namespace to the current one, for
 * a host that renamed its keys. The layer's own keys live under `osdlc-ui.`.
 * A host that saved preferences under another prefix before it adopted this
 * layer calls `setLegacyStoragePrefix('<old prefix>')` once, from a client
 * plugin, before the first `useAppearance()` or `useDsConfirmPreference()`.
 * From then on a value under the old key is read once and copied to the new
 * key. The old key is left in place. With no prefix set, which is the
 * default, nothing is read from or copied between keys.
 *
 * @experimental
 */

/** The namespace of the current keys. */
export const STORAGE_PREFIX = 'osdlc-ui.'

let legacyPrefix: string | null = null

/** Sets the old namespace to migrate from, or `null` to stop migrating. */
export function setLegacyStoragePrefix(prefix: string | null): void {
  legacyPrefix = prefix
}

/**
 * Reads `prefix + name` from `storage`. When it is absent, `prefix` is the
 * current namespace and a legacy prefix is set, reads the old key and copies
 * its value to the new one.
 */
export function readWithLegacy(storage: Storage, prefix: string, name: string): string | null {
  const current = storage.getItem(prefix + name)
  if (current || prefix !== STORAGE_PREFIX || legacyPrefix === null) return current
  const legacy = storage.getItem(legacyPrefix + name)
  if (!legacy) return null
  try {
    storage.setItem(prefix + name, legacy)
  } catch {
    // Quota or a locked-down store: the value is still returned for this read.
  }
  return legacy
}
