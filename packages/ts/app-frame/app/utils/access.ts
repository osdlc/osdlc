/**
 * What the current viewer may do here. `AccessContext` and `Grant` match the
 * `web-access` crate's serde forms; `Permission` and `AccessState` match the
 * host's `GET /api/access` body (`AccessStatus` in the host platform's
 * `host_access.rs`), so a provider can pass the response straight through.
 */

/**
 * Where the app is running relative to the person using it.
 *
 * @experimental
 */
export type AccessContext = 'desktop' | 'webLocal' | 'webRemote'

/**
 * What a web link allows: look only, look and change, or additionally run
 * commands on the host (the terminal). Ranked in that order.
 *
 * @experimental
 */
export type Grant = 'read' | 'full' | 'admin'

/**
 * One thing a viewer may be allowed to do.
 *
 * @experimental
 */
export type Permission =
  | 'write'
  | 'launchApps'
  | 'hostPaths'
  | 'manageSharing'
  | 'nativeUi'
  | 'osNotifications'
  | 'terminal'

/**
 * Every {@link Permission}. The desktop app grants its viewer all of them.
 *
 * @experimental
 */
export const ALL_PERMISSIONS: readonly Permission[] = [
  'write',
  'launchApps',
  'hostPaths',
  'manageSharing',
  'nativeUi',
  'osNotifications',
  'terminal',
]

/**
 * What one viewer may do: where they are, what they were granted, and the
 * permissions that follow. An {@link AccessProvider} loads it.
 *
 * @experimental
 */
export interface AccessState {
  context: AccessContext
  grant: Grant
  permissions: readonly Permission[]
}

/**
 * The host-supplied source of {@link AccessState} on the web; the desktop needs none.
 *
 * @experimental
 */
export interface AccessProvider {
  load(): Promise<AccessState>
}
