// Notifications API. A pure, dependency-injected core
// (`notifyWithDeps`/`resolveNotifyGate`, bun-testable without a DOM/Nuxt
// runtime) and a thin wrapper (`notify`) that supplies the real
// `useDsToast`/`useTransport`/Tauri-plugin dependencies.
//
// There is no `contributes.notifications` manifest key and no
// `NotificationContribution` type, deliberately: `notify(source, opts)` is
// imperative and auto-imported, like `navigateTo`.

import { isDesktopRuntime } from '../utils/runtime'

/**
 * What kind of news a notification is. It becomes the toast's status.
 *
 * @experimental
 */
export type NotifyLevel = 'success' | 'warning' | 'error' | 'info'

/**
 * A button on a notification: its label, and what a press runs.
 *
 * @experimental
 */
export interface NotifyAction {
  label: string
  run: () => void
}

/**
 * What {@link notify} shows. An operating-system notification carries the title
 * and the description only, without the actions.
 *
 * @experimental
 */
export interface NotifyOptions {
  level: NotifyLevel
  title: string
  description?: string
  /**
   * Renders as `DsToast`'s action row (docs/notifications.md, packages/ts/ui):
   * `actions[0]` is the primary button, `actions[1]` the secondary one.
   * `DsToast` allows at most two — a third entry is silently dropped. Any
   * `level` carrying at least one action is sticky until acted on or
   * dismissed (useDsToast's rule, not this file's).
   */
  actions?: NotifyAction[]
}

/**
 * A {@link NotifyAction} in the shape the toast takes.
 *
 * @experimental
 */
export interface NotifyToastAction {
  label: string
  onSelect: () => void
}

/**
 * What {@link notifyWithDeps} needs from its host: the toast, the runtime, the
 * user's setting for operating-system notifications, and a way to send one.
 *
 * @experimental
 */
export interface NotifyDeps {
  toastShow: (opts: {
    status: NotifyLevel
    title: string
    description?: string
    action?: NotifyToastAction
    secondary?: NotifyToastAction
  }) => void
  isTauri: boolean
  osEnabled: () => Promise<boolean>
  sendOsNotification: (opts: { title: string; body?: string }) => Promise<void>
}

/**
 * Pure master+per-source gate: an explicit `false` disables; anything else
 * (including absent) defaults ON.
 *
 * @experimental
 */
export function resolveNotifyGate(values: Record<string, unknown>, source: string): boolean {
  if (values['notify.os'] === false) return false
  if (values[`notify.${source}.os`] === false) return false
  return true
}

/**
 * Pure notification-routing core: always shows the in-app toast, and only
 * additionally sends a real OS notification when running under Tauri AND
 * the settings gate allows it for this source. Toast fires BEFORE any
 * `await`, so a slow/failing OS-notification path never delays the toast a
 * user is actually looking at.
 *
 * @experimental
 */
export async function notifyWithDeps(
  source: string,
  opts: NotifyOptions,
  deps: NotifyDeps,
): Promise<void> {
  const [primary, secondary] = opts.actions ?? []
  deps.toastShow({
    status: opts.level,
    title: opts.title,
    description: opts.description,
    ...(primary ? { action: { label: primary.label, onSelect: primary.run } } : {}),
    ...(secondary ? { secondary: { label: secondary.label, onSelect: secondary.run } } : {}),
  })
  if (!deps.isTauri) return
  if (!(await deps.osEnabled())) return
  await deps.sendOsNotification({ title: opts.title, body: opts.description })
}

// `'notify.os'` (master) must match the key `utils/shellNotifySettings.ts`
// declares; `'notify.<source>.os'` (per-source) is read
// from the same `shell` namespace.
async function osNotifyEnabled(source: string): Promise<boolean> {
  try {
    const raw = await useTransport().settingGetNamespace('shell')
    const values = raw.values_json ? JSON.parse(raw.values_json) : {}
    return resolveNotifyGate(values, source)
  } catch {
    // Never let a settings-read failure silently suppress a notification —
    // this is a defensive fallback for a genuine transport failure
    // (offline HTTP, IPC error), not the normal "namespace doesn't exist
    // yet" case (which a transport resolves as empty values, see
    // `SettingsGetResult` in useTransport.ts).
    return true
  }
}

/**
 * Show a notification: always an in-app toast, and (on desktop, gated by
 * the `shell` namespace's `notify.os`/`notify.<source>.os` settings) also a
 * real OS notification via `@tauri-apps/plugin-notification`.
 *
 * @experimental
 */
export async function notify(source: string, opts: NotifyOptions): Promise<void> {
  return notifyWithDeps(source, opts, {
    toastShow: (o) => useDsToast().show(o),
    isTauri: isDesktopRuntime(),
    osEnabled: () => osNotifyEnabled(source),
    sendOsNotification: async (o) => {
      const { isPermissionGranted, requestPermission, sendNotification } =
        await import('@tauri-apps/plugin-notification')
      let granted = await isPermissionGranted()
      if (!granted) {
        granted = (await requestPermission()) === 'granted'
      }
      if (granted) {
        sendNotification(o)
      }
    },
  })
}
