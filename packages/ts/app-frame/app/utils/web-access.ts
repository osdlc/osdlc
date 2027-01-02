import type { Grant } from './access'

/**
 * The transport-agnostic contract behind the "Web access" settings section
 * (`WebAccessSettings.vue`). An app supplies an adapter over its own transport
 * (Tauri IPC, HTTP, ...); the section never learns which. The shapes match the
 * `web-access` crate's serialized config, so an adapter can pass them through.
 */

/**
 * Where the web server listens: loopback only, every interface, or the IPs in
 * `interfaces`. The crate's serde form of its `Listen` enum.
 *
 * @experimental
 */
export type WebAccessListen = 'loopback' | 'allInterfaces' | { interfaces: string[] }

/**
 * The links to share, by the {@link Grant} each one carries. A URL holds its
 * token, so whoever has the URL has the access.
 *
 * @experimental
 */
export interface WebAccessShareUrls {
  read: string[]
  full: string[]
  /** Empty while admin access or the admin link is off. */
  admin: string[]
}

/**
 * The state of the host's web server: what the user set, whether it runs, and
 * the links to share.
 *
 * @experimental
 */
export interface WebAccessStatus {
  /** The user's switch: whether web access is turned on. */
  enabled: boolean
  listen: WebAccessListen
  port: number
  /**
   * The admin-access switch. Up to `web-access` 0.7 it also decides whether the
   * admin link exists; from 0.8 on that needs {@link adminLink} too.
   */
  admin: boolean
  /** The admin-link switch of `web-access` 0.8 and later. Absent on an older host. */
  adminLink?: boolean
  /** Whether the server is actually accepting connections right now. */
  running: boolean
  /**
   * Full URLs (token included) a peer can open, by what the link grants;
   * all empty while not running.
   */
  shareUrls: WebAccessShareUrls
  /** Why the server is not running, when it failed to start. */
  error?: string
}

/**
 * One network interface of the host, for the user to choose where the server
 * listens.
 *
 * @experimental
 */
export interface WebAccessInterface {
  name: string
  ip: string
  isLoopback: boolean
}

/**
 * What `set` accepts: the settings the user controls.
 *
 * @experimental
 */
export interface WebAccessConfig {
  enabled: boolean
  listen: WebAccessListen
  port: number
  /** Whether other devices may hold the admin grant (run commands on the host). */
  admin: boolean
  /**
   * Whether there is an admin link, from `web-access` 0.8 on. Left out, the host
   * turns it off, so pass on what `status` gave.
   */
  adminLink?: boolean
}

/**
 * A paired device. It has a token of its own, so it can be cut off alone.
 *
 * @experimental
 */
export interface WebAccessDevice {
  id: string
  /** What the device called itself: text from outside, so show it as text only. */
  name: string
  grant: Grant
  /** In seconds since the Unix epoch, as is `lastSeen`. */
  pairedAt: number
  /** `null` when the device was not used yet. */
  lastSeen: number | null
}

/**
 * An open one-time code. The URLs do not hold it.
 *
 * @experimental
 */
export interface WebAccessPairingCode {
  code: string
  grant: Grant
  /** In seconds since the Unix epoch. */
  expiresAt: number
  /** Where to type the code. */
  urls: string[]
}

/**
 * Pairing devices by a one-time code, as the `web-access` crate's
 * `SharingRuntime` does from 0.8 on.
 *
 * @experimental
 */
export interface WebAccessPairing {
  /** Open a code for a device with `grant`, in place of one opened before. */
  open(grant: Grant): Promise<WebAccessPairingCode>
  /** The open code; `null` once it was used, was cancelled or ran out. */
  current(): Promise<WebAccessPairingCode | null>
  /** Cancel the open code. */
  close(): Promise<void>
  devices(): Promise<WebAccessDevice[]>
  /** Sign the device out for good. False when there is no such device. */
  revoke(id: string): Promise<boolean>
}

/**
 * What the "Web access" settings section calls. {@link createWebAccessClient}
 * makes one over Tauri or HTTP; an app with another transport writes its own.
 *
 * @experimental
 */
export interface WebAccessClient {
  /** True when `set` and `rotateToken` always refuse, so the section shows no form. */
  readOnly?: boolean
  status(): Promise<WebAccessStatus>
  interfaces(): Promise<WebAccessInterface[]>
  /** Apply a config and return the resulting status. */
  set(cfg: WebAccessConfig): Promise<WebAccessStatus>
  /** Invalidate the `grant` link's token and return the status with new URLs. */
  rotateToken(grant: Grant): Promise<WebAccessStatus>
  /** Left out by a host that cannot pair devices; the section then shows nothing about them. */
  pairing?: WebAccessPairing
}

/**
 * Tauri's `invoke`, or any function with its shape.
 *
 * @experimental
 */
export type WebAccessInvoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>

/**
 * The slice of `fetch` the HTTP client uses.
 *
 * @experimental
 */
export type WebAccessFetch = (path: string) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>

/**
 * The transports {@link createWebAccessClient} chooses between.
 *
 * @experimental
 */
export interface CreateWebAccessClientOptions {
  /** Present on the desktop: the client drives the `web_access_*` IPC commands. */
  invoke?: WebAccessInvoke
  /**
   * Whether the desktop host has the pairing commands: `web_access_open_pairing`,
   * `web_access_pairing`, `web_access_close_pairing`, `web_access_devices` and
   * `web_access_revoke_device`. Off by default. Without `invoke` it does nothing.
   */
  pairing?: boolean
  /** Used when `invoke` is absent: reads the tokenless `/api/web-access/*` routes. */
  fetch: WebAccessFetch
}

/**
 * The shared {@link WebAccessClient}: full over Tauri IPC when `invoke` is
 * given, otherwise read-only over HTTP (changing anything is refused there).
 * Both speak the `web-access` crate's wire shapes, so values pass through
 * unchanged, except that the HTTP client drops `shareUrls`.
 *
 * Security: the host's `GET /api/web-access/status` route MUST return no
 * share-link tokens: the crate's `status.without_tokens()`, or an empty
 * `shareUrls`. A view-only grant can call any `GET`, so a route that returns
 * `SharingRuntime::status()` gives the admin token to view-only users. Hiding
 * links in the UI is not access control. The HTTP client empties `shareUrls`
 * itself so the UI shows no dead links, but that does not stop a leaking server.
 *
 * @experimental
 */
export function createWebAccessClient(options: CreateWebAccessClientOptions): WebAccessClient {
  const { invoke, fetch: fetchJson } = options
  if (invoke) {
    return {
      status: () => invoke<WebAccessStatus>('web_access_status'),
      interfaces: () => invoke<WebAccessInterface[]>('web_access_interfaces'),
      set: (cfg) =>
        invoke<WebAccessStatus>('web_access_set', {
          config: {
            enabled: cfg.enabled,
            listen: cfg.listen,
            port: cfg.port,
            admin: cfg.admin,
            ...(cfg.adminLink !== undefined && { adminLink: cfg.adminLink }),
          },
        }),
      rotateToken: (grant) => invoke<WebAccessStatus>('web_access_rotate_token', { grant }),
      ...(options.pairing && {
        pairing: {
          open: (grant) => invoke<WebAccessPairingCode>('web_access_open_pairing', { grant }),
          current: () => invoke<WebAccessPairingCode | null>('web_access_pairing'),
          close: () => invoke<void>('web_access_close_pairing'),
          devices: () => invoke<WebAccessDevice[]>('web_access_devices'),
          revoke: (id) => invoke<boolean>('web_access_revoke_device', { id }),
        } satisfies WebAccessPairing,
      }),
    }
  }
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetchJson(`/api/web-access/${path}`)
    if (!res.ok) throw new Error(`web access ${path}: HTTP ${res.status}`)
    return (await res.json()) as T
  }
  const desktopOnly = () =>
    Promise.reject(new Error('Web access can only be changed from the desktop app'))
  return {
    readOnly: true,
    status: async () => ({
      ...(await get<WebAccessStatus>('status')),
      shareUrls: { read: [], full: [], admin: [] },
    }),
    interfaces: () => get<WebAccessInterface[]>('interfaces'),
    set: desktopOnly,
    rotateToken: desktopOnly,
  }
}
