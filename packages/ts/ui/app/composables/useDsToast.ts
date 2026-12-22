/**
 * useDsToast — transient floating notifications for @osdlc/ui apps
 * (docs/guide/notifications.md is the design; StatusKind is design-system.md §6).
 *
 * Store-free composable over a shared module-scope `ref`, mirroring
 * `useDsOs`'s cross-call-site sharing: any component that calls
 * `useDsToast()` reads/writes the same queue, so `DsToast` (mounted once
 * near the app root) renders whatever any other component pushed.
 *
 * Plain Vue `ref` (module-scope, not Nuxt's `useState`) so this composable
 * has no Nuxt-specific imports and works the same under Nuxt and in the
 * package's plain-Vite Storybook rig. This layer declares no `ssr`
 * (nuxt.config.ts); in an SSR consumer the server holds one queue for every
 * request, so push toasts from the client only.
 *
 * `DsToast` is the only consumer that should render this state — other
 * call sites just call `show()`/`success()`/etc. and forget about it.
 *
 * @experimental
 */

import { ref } from 'vue'
import type { StatusKind } from '../utils/dsSemantics'

export interface DsToastAction {
  label: string
  onSelect: () => void
}

export interface DsToastItem {
  id: string
  status: StatusKind
  title?: string
  description?: string
  /** Auto-dismiss after this many ms; `0` means sticky (no auto-dismiss). */
  duration?: number
  /** Primary affordance (e.g. "Undo"), rendered as a `DsButton intent="primary"`. */
  action?: DsToastAction
  /** Secondary affordance (e.g. "Show details"), rendered `intent="neutral"`. */
  secondary?: DsToastAction
}

export type DsToastOptions = Omit<DsToastItem, 'id'>

/** Extra fields the `success`/`warning`/`error`/`info` shorthands accept
 * past their positional `title`/`description` — same shape `show()` takes
 * minus what the shorthand already fixes. */
export type DsToastShorthandOptions = Pick<DsToastOptions, 'duration' | 'action' | 'secondary'>

const DEFAULT_DURATION = 4000

// Module-scope: every `useDsToast()` shares this ref, so the one mounted
// `DsToast` renders what any call site pushed.
const items = ref<DsToastItem[]>([])

/** What is holding a toast's countdown: the pointer over it, focus inside it,
 * or a caller that named no source (the default, so `pause(id)` /
 * `resume(id)` pair up as one hold of their own). */
export type DsToastPauseSource = 'hover' | 'focus' | 'caller'

// Per-item timer bookkeeping, outside reactive state — not render inputs,
// just enough to pause/resume a countdown across hover/focus. `remaining`
// is the ms left the last time the timer was paused (or the full duration,
// before it ever started); `timeoutId` is non-null only while counting
// down. `holds` is every source currently pausing it: the sources are
// independent, so letting go of one must not restart a countdown another
// still holds.
interface TimerState {
  remaining: number
  startedAt: number
  timeoutId: ReturnType<typeof setTimeout> | null
  holds: Set<DsToastPauseSource>
}
const timers = new Map<string, TimerState>()

function nextId(): string {
  return `ds-toast-${Math.random().toString(36).slice(2, 10)}`
}

function dismiss(id: string) {
  const timer = timers.get(id)
  if (timer?.timeoutId) clearTimeout(timer.timeoutId)
  timers.delete(id)
  items.value = items.value.filter((item) => item.id !== id)
}

/** Dismiss the most recently shown toast — what Esc acts on. */
function dismissNewest() {
  const last = items.value.at(-1)
  if (last) dismiss(last.id)
}

function startTimer(id: string, duration: number) {
  // `typeof window`, not Nuxt's `import.meta.client`, which is undefined under
  // the plain-Vite Storybook rig. No timer starts outside a browser.
  if (duration <= 0 || typeof window === 'undefined') return
  timers.set(id, {
    remaining: duration,
    startedAt: Date.now(),
    timeoutId: setTimeout(() => dismiss(id), duration),
    holds: new Set(),
  })
}

/** Stop a toast's countdown on behalf of `source`, remembering the time
 * left. No-op if the toast is sticky; a second source only adds its hold.
 * Called on pointer-hover and focus-within. */
function pause(id: string, source: DsToastPauseSource = 'caller') {
  const timer = timers.get(id)
  if (!timer) return
  timer.holds.add(source)
  if (timer.timeoutId === null) return
  clearTimeout(timer.timeoutId)
  timer.remaining -= Date.now() - timer.startedAt
  timer.timeoutId = null
}

/** Release `source`'s hold and, once no source holds the toast, resume its
 * countdown with whatever time was left. No-op if the toast is sticky or
 * already counting down. */
function resume(id: string, source: DsToastPauseSource = 'caller') {
  const timer = timers.get(id)
  if (!timer) return
  timer.holds.delete(source)
  if (timer.holds.size > 0 || timer.timeoutId !== null) return
  if (timer.remaining <= 0) {
    dismiss(id)
    return
  }
  timer.startedAt = Date.now()
  timer.timeoutId = setTimeout(() => dismiss(id), timer.remaining)
}

function show(options: DsToastOptions): string {
  const id = nextId()
  // docs/guide/notifications.md § Timing: an error, or any item offering an
  // action, cannot auto-dismiss out from under the user — sticky wins over
  // whatever `duration` the caller passed.
  const forcedSticky = options.status === 'error' || Boolean(options.action)
  const duration = forcedSticky ? 0 : (options.duration ?? DEFAULT_DURATION)
  items.value = [...items.value, { ...options, id, duration }]
  startTimer(id, duration)
  return id
}

function success(title: string, description?: string, extra?: DsToastShorthandOptions) {
  return show({ status: 'success', title, description, ...extra })
}
function warning(title: string, description?: string, extra?: DsToastShorthandOptions) {
  return show({ status: 'warning', title, description, ...extra })
}
function error(title: string, description?: string, extra?: DsToastShorthandOptions) {
  return show({ status: 'error', title, description, ...extra })
}
function info(title: string, description?: string, extra?: DsToastShorthandOptions) {
  return show({ status: 'info', title, description, ...extra })
}

function clear() {
  for (const item of items.value) dismiss(item.id)
}

export function useDsToast() {
  return {
    items,
    show,
    dismiss,
    dismissNewest,
    pause,
    resume,
    success,
    warning,
    error,
    info,
    clear,
  }
}
