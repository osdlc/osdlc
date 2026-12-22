/**
 * The storage keys this layer used before it was renamed. For one release a
 * stored preference under an old key is read once and copied to the new key,
 * so nobody's saved theme or hidden confirmations reset. The old key is left
 * in place. The next release deletes this file.
 */

/** The namespace of the old keys, as `<prefix><name>`. */
export const LEGACY_STORAGE_PREFIX = 'determined.'

/** The namespace of the current keys. */
export const STORAGE_PREFIX = 'osdlc-ui.'

/**
 * Reads `prefix + name` from `storage`. When it is absent and `prefix` is the
 * current namespace, reads the old key and copies its value to the new one.
 */
export function readWithLegacy(storage: Storage, prefix: string, name: string): string | null {
  const current = storage.getItem(prefix + name)
  if (current || prefix !== STORAGE_PREFIX) return current
  const legacy = storage.getItem(LEGACY_STORAGE_PREFIX + name)
  if (!legacy) return null
  try {
    storage.setItem(prefix + name, legacy)
  } catch {
    // Quota or a locked-down store: the value is still returned for this read.
  }
  return legacy
}
