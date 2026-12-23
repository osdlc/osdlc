/**
 * The prefix of every localStorage key the frame writes: pane layouts, panel locations and the
 * experience strip. The default is `frame`. A host that already stores layouts under another
 * prefix sets `appConfig.shell.storagePrefix`, and the `storage-prefix` plugin passes it here
 * before anything reads a key, so no saved layout is lost.
 *
 * @experimental
 */
export const DEFAULT_STORAGE_PREFIX = 'frame'

let prefix = DEFAULT_STORAGE_PREFIX

/**
 * Set the storage prefix. An empty or missing value restores the default.
 *
 * @experimental
 */
export function setStoragePrefix(value: string | null | undefined): void {
  prefix = value === undefined || value === null || value === '' ? DEFAULT_STORAGE_PREFIX : value
}

/**
 * The key for `suffix` under the current prefix, for example `storageKey('panes.')`.
 *
 * @experimental
 */
export function storageKey(suffix: string): string {
  return `${prefix}.${suffix}`
}
