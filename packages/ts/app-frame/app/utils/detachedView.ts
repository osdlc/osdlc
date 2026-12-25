/**
 * The pure half of detachable frames: how a detached view is
 * named, what travels between windows, and which transport carries it.
 *
 * Kept free of Vue, Nuxt and Tauri so the whole protocol is unit-testable in
 * one realm. The stateful half is `composables/useDetachedViews.ts`.
 */

/**
 * Prefix of a detached view's window item: `view.<contributionId>.<instanceKey>`.
 *
 * @experimental
 */
export const VIEW_ITEM_PREFIX = 'view.'

/**
 * The instance key of a contribution that has exactly one instance, such as a panel.
 *
 * @experimental
 */
export const DEFAULT_INSTANCE_KEY = 'main'

/**
 * Query keys a detached window boots with, beside the window identity.
 *
 * @experimental
 */
export const VIEW_QUERY = {
  /** JSON of the `Record<string, string>` the source window serialized. */
  state: 'view.state',
  /** Epoch ms at which `view.detach` ran in the source window: the start of the detach-time measurement. */
  t0: 'view.t0',
} as const

/**
 * The window item for one view instance.
 *
 * Contribution ids are dotted (`demo.terminal`), so the instance key is the
 * segment after the LAST dot and may not itself contain one.
 *
 * @experimental
 */
export function viewItem(contribution: string, instanceKey = DEFAULT_INSTANCE_KEY): string {
  if (contribution === '') throw new Error('[view] contribution id is empty')
  if (instanceKey === '' || instanceKey.includes('.')) {
    throw new Error(
      `[view] instance key must be non-empty and contain no "." (got "${instanceKey}")`,
    )
  }
  return `${VIEW_ITEM_PREFIX}${contribution}.${instanceKey}`
}

/**
 * Names one detached view: the id of the contributed panel, and which instance
 * of it.
 *
 * @experimental
 */
export interface DetachedViewRef {
  contribution: string
  instanceKey: string
}

/**
 * Inverse of {@link viewItem}; undefined for an item that is not a view item.
 *
 * @experimental
 */
export function parseViewItem(item: string | undefined): DetachedViewRef | undefined {
  if (item === undefined || !item.startsWith(VIEW_ITEM_PREFIX)) return undefined
  const rest = item.slice(VIEW_ITEM_PREFIX.length)
  const dot = rest.lastIndexOf('.')
  if (dot <= 0 || dot === rest.length - 1) return undefined
  return { contribution: rest.slice(0, dot), instanceKey: rest.slice(dot + 1) }
}

/**
 * The route a detached view renders at.
 *
 * @experimental
 */
export function viewRoutePath(contribution: string): string {
  return `/view/${encodeURIComponent(contribution)}`
}

/**
 * What a closed detached window does to its frame (`PanelContribution.onWindowClose`).
 *
 * @experimental
 */
export type WindowClosePolicy = 'dock' | 'close'

/**
 * The policy when a contribution names none: closing a window must not lose the view.
 *
 * @experimental
 */
export const DEFAULT_WINDOW_CLOSE_POLICY: WindowClosePolicy = 'dock'

/**
 * Longest the detached window waits for a panel's `ready` before it reports
 * `detached`. On a timeout the report comes before the panel is ready.
 *
 * @experimental
 */
export const DETACH_READY_TIMEOUT_MS = 3000

/**
 * A panel's close policy now: a function is read at the moment the window closes.
 *
 * @experimental
 */
export function resolveWindowClose(
  policy: WindowClosePolicy | (() => WindowClosePolicy) | undefined,
): WindowClosePolicy {
  const value = typeof policy === 'function' ? policy() : policy
  return value ?? DEFAULT_WINDOW_CLOSE_POLICY
}

/**
 * What a detached window tells the main window: `detached`, the view is on
 * screen; `dock`, take the view back; `closed`, the window went away without
 * docking.
 *
 * @experimental
 */
export type FrameMessageType = 'detached' | 'dock' | 'closed'

/**
 * One message on the {@link FrameBus}.
 *
 * @experimental
 */
export interface FrameMessage {
  type: FrameMessageType
  contribution: string
  instanceKey: string
  /** Label of the detached window that sent it. */
  windowId: string
  /** Serialized state: carried by `dock` and `closed`. */
  params?: Record<string, string>
  /** `detached` only: epoch ms of the detached view's first paint. */
  firstPaintAt?: number
}

const MESSAGE_TYPES: readonly string[] = ['detached', 'dock', 'closed']

/**
 * Narrow an untrusted payload (a BroadcastChannel or Tauri event body) to a message.
 *
 * This checks shape only. BroadcastChannel reaches any same-origin context, so
 * what actually scopes a message is the host's entry lookup by `windowId`, and
 * `windowId` is a predictable label, not a secret. Receivers must treat `params`
 * as untrusted strings (see {@link sanitizeParams}).
 *
 * @experimental
 */
export function isFrameMessage(value: unknown): value is FrameMessage {
  if (typeof value !== 'object' || value === null) return false
  const m = value as Record<string, unknown>
  return (
    typeof m.type === 'string' &&
    MESSAGE_TYPES.includes(m.type) &&
    typeof m.contribution === 'string' &&
    typeof m.instanceKey === 'string' &&
    typeof m.windowId === 'string' &&
    (m.firstPaintAt === undefined ||
      (typeof m.firstPaintAt === 'number' && Number.isFinite(m.firstPaintAt))) &&
    (m.params === undefined || (typeof m.params === 'object' && m.params !== null))
  )
}

/**
 * What carries the messages between windows: Tauri events, a
 * `BroadcastChannel`, or nothing. {@link selectFrameBusTransport} chooses.
 *
 * @experimental
 */
export type FrameBusTransport = 'tauri' | 'broadcast' | 'none'

/**
 * Which transport a window uses. Desktop wins even when `BroadcastChannel`
 * exists: webviews of one app need not share a storage partition, and
 * `emitTo` is addressed.
 *
 * @experimental
 */
export function selectFrameBusTransport(input: {
  desktop: boolean
  broadcastChannel: boolean
}): FrameBusTransport {
  if (input.desktop) return 'tauri'
  return input.broadcastChannel ? 'broadcast' : 'none'
}

/**
 * Params are a flat string record; anything else in a payload is dropped.
 *
 * @experimental
 */
export function sanitizeParams(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(value)) if (typeof v === 'string') out[k] = v
  return out
}

/**
 * The state half of the boot query, tolerant of a missing or mangled value.
 *
 * @experimental
 */
export function parseViewState(raw: string | undefined): Record<string, string> {
  if (raw === undefined || raw === '') return {}
  try {
    return sanitizeParams(JSON.parse(raw))
  } catch {
    return {}
  }
}

/**
 * Run `fn` after the browser has PAINTED what was just mounted.
 *
 * One `requestAnimationFrame` callback runs before the frame's paint, so the
 * second one is the first moment the mounted view has been presented. Without
 * `requestAnimationFrame` (SSR, a test) it falls back to a macrotask.
 *
 * @experimental
 */
export function afterFirstPaint(
  fn: () => void,
  raf: ((callback: () => void) => unknown) | undefined = typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame
    : undefined,
): void {
  if (!raf) {
    setTimeout(fn, 0)
    return
  }
  raf(() => raf(fn))
}
