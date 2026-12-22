/**
 * useDsConfirm — promise-based confirmation dialog for @osdlc/ui apps
 * (agentpants `useConfirmDialog` pattern, generalized onto `ActionIntent`).
 *
 * Store-free composable over a shared module-scope `ref`, mirroring
 * `useDsToast`. `confirm()` resolves `true`/`false` once the user answers;
 * `DsConfirmDialog` (mounted once near the app root) is the only component
 * that should read this state to render the modal — other call sites just
 * `await confirm(...)`.
 *
 * Plain Vue `ref` (module-scope, not Nuxt's `useState`) for the reason spelled
 * out in `useDsToast`.
 */

import { ref } from 'vue'
import { useDsConfirmPreference } from './useDsConfirmPreference'

export interface DsConfirmOptions {
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  /**
   * Confirm-button intent; defaults to 'danger' (agentpants' delete-confirm default).
   * 'warning' is for an action that overwrites something recoverable: amber, not red.
   * For 'warning' and 'danger' the dialog focuses Cancel, not the confirm button.
   */
  intent?: 'primary' | 'warning' | 'danger'
  /**
   * Groups this question with `DsConfirmDialog`'s "Hide this message in the
   * future" checkbox and `useDsConfirmPreference`'s stored hidden-key set.
   *
   * Absent (default): no checkbox renders, and `confirm()` always opens the
   * dialog.
   *
   * Present: once the user checks the box and confirms, every later
   * `confirm()` call sharing this key resolves `true` immediately, with no
   * dialog shown — until a settings surface calls
   * `useDsConfirmPreference().show(key)` or `.resetAll()` ("Show
   * confirmations again").
   */
  rememberKey?: string
}

interface DsConfirmState {
  open: boolean
  opts: DsConfirmOptions
  resolveFn: ((value: boolean) => void) | null
}

const DEFAULT_OPTS: DsConfirmOptions = { message: '' }

// Module-scope shared state: every `useDsConfirm()` call site reads/writes
// this same ref, so `DsConfirmDialog` (mounted once) renders whatever any
// other call site's `confirm()` queued.
const state = ref<DsConfirmState>({
  open: false,
  opts: { ...DEFAULT_OPTS },
  resolveFn: null,
})

function confirm(input: string | DsConfirmOptions): Promise<boolean> {
  const opts: DsConfirmOptions = typeof input === 'string' ? { message: input } : input
  // A previously hidden question skips the dialog entirely — this is the
  // whole point of `rememberKey`: the checkbox on a PAST confirm() already
  // stood in for the user's answer to this one.
  if (opts.rememberKey && useDsConfirmPreference().isHidden(opts.rememberKey)) {
    return Promise.resolve(true)
  }
  // A confirm() already in flight gets superseded, not orphaned: settle its
  // promise as cancelled before swapping in the new one, or the earlier
  // caller's `await` would hang forever.
  state.value.resolveFn?.(false)
  return new Promise<boolean>((resolve) => {
    state.value = { open: true, opts, resolveFn: resolve }
  })
}

function reset() {
  state.value = { open: false, opts: { ...DEFAULT_OPTS }, resolveFn: null }
}

/**
 * @param remember - The dialog's own checkbox state. When `true` and the
 * open question carries a `rememberKey`, that key is hidden for next time
 * before the promise settles.
 */
function handleConfirm(remember = false) {
  if (remember && state.value.opts.rememberKey) {
    useDsConfirmPreference().hide(state.value.opts.rememberKey)
  }
  state.value.resolveFn?.(true)
  reset()
}

function handleCancel() {
  state.value.resolveFn?.(false)
  reset()
}

export function useDsConfirm() {
  return {
    state,
    confirm,
    handleConfirm,
    handleCancel,
  }
}
