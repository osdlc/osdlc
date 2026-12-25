/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * The viewer's access context, grant and permissions, matching the server.
 * Not `useCapabilities`: that registers what a module provides, this says what
 * the viewer may do.
 *
 * The desktop is synchronous: its own context, full grant, every permission.
 * Elsewhere the state loads lazily, once, from the injected
 * {@link AccessProvider}, shared by every caller; everything is denied until
 * it arrives.
 */
import { computed, shallowRef, type ComputedRef } from 'vue'
import {
  ALL_PERMISSIONS,
  type AccessContext,
  type AccessProvider,
  type AccessState,
  type Grant,
  type Permission,
} from '../utils/access'
import { isDesktopRuntime } from '../utils/runtime'

const DESKTOP: AccessState = { context: 'desktop', grant: 'full', permissions: ALL_PERMISSIONS }
const DENIED: AccessState = { context: 'webRemote', grant: 'read', permissions: [] }

let provider: AccessProvider | null = null
let started = false
const loaded = shallowRef<AccessState | null>(null)

/**
 * Host injection point. Call once from a host boot plugin; resets any loaded
 * state so a later re-provide (tests, hot-swap) takes effect.
 *
 * @experimental
 */
export function provideAccess(next: AccessProvider | null): void {
  // TODO: Readers that already evaluated never see a provider set or replaced after their first
  // read, because nothing reactive changes when `loaded` is already null. Track the provider in a ref.
  provider = next
  started = false
  loaded.value = null
}

/** Start the one shared load, on first need. A replaced provider's late answer is dropped. */
function ensureLoaded(): void {
  const mine = provider
  if (started || !mine) return
  started = true
  mine.load().then(
    (state) => {
      if (provider !== mine) return
      // A provider may pass a response body straight through, an error body included.
      if (!Array.isArray(state?.permissions)) {
        console.warn('[access] load gave no permissions; staying denied')
        return
      }
      loaded.value = state
    },
    (error) => console.warn('[access] load failed; staying denied:', error),
  )
}

function current(): AccessState {
  if (isDesktopRuntime()) return DESKTOP
  ensureLoaded()
  return loaded.value ?? DENIED
}

/**
 * Does the viewer hold `permission`? Reactive; false until loaded.
 *
 * @experimental
 */
export function can(permission: Permission): boolean {
  return current().permissions.includes(permission)
}

/**
 * What {@link useAccess} returns: where the viewer is, what they were granted
 * and what they may do, as reactive reads.
 *
 * @experimental
 */
export interface Access {
  context: ComputedRef<AccessContext>
  grant: ComputedRef<Grant>
  /** The viewer lacks `write`; true while loading too. */
  readOnly: ComputedRef<boolean>
  can: (permission: Permission) => boolean
  /** True once the state is known; always true on the desktop. */
  ready: ComputedRef<boolean>
}

/**
 * The viewer's access, for a component that reads more than one permission or
 * tells "still loading" from "denied". On the desktop everything is allowed at
 * once. Elsewhere the first read starts the load from the {@link provideAccess}
 * provider, and everything is denied until it arrives. With no provider, or
 * after a failed load, it stays denied and `ready` stays false.
 *
 * It decides only what the UI offers. The host's server must check each request
 * itself.
 *
 * @experimental
 */
export function useAccess(): Access {
  const ready = computed(() => {
    ensureLoaded()
    return isDesktopRuntime() || loaded.value !== null
  })
  return {
    context: computed(() => current().context),
    grant: computed(() => current().grant),
    readOnly: computed(() => !can('write')),
    can,
    ready,
  }
}

/**
 * Test-only: forget the provider and anything loaded.
 *
 * @experimental
 */
export function resetAccess(): void {
  provideAccess(null)
}

const REASONS: Record<Permission, string> = {
  write: 'View-only link: ask for full access',
  launchApps: 'Only on the computer running this app',
  hostPaths: 'Only on the computer running this app',
  manageSharing: 'Desktop app only',
  nativeUi: 'Desktop app only',
  osNotifications: 'Desktop app only',
  terminal: 'Needs an admin link, or the computer running this app',
}

/**
 * What {@link useGate} returns: whether the viewer may use a control, and the
 * words for why not.
 *
 * @experimental
 */
export interface Gate {
  allowed: ComputedRef<boolean>
  /** Why a control is disabled; undefined when allowed. */
  reason: ComputedRef<string | undefined>
}

/**
 * Gate one control on `permission`: whether it is allowed, and the reason if not.
 *
 * @experimental
 */
export function useGate(permission: Permission): Gate {
  const allowed = computed(() => can(permission))
  return { allowed, reason: computed(() => (allowed.value ? undefined : REASONS[permission])) }
}
