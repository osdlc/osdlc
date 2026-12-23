/**
 * The element focus is in, followed through one `focusin`/`focusout` pair for
 * the whole app. Every focus-derived context key reads it: the frame's
 * `inputFocus` and `panelFocus.<id>`, the tab-source target, and a module's
 * own keys through `registerFocusKey` (`ctx.registerFocusKey` in a module).
 *
 * The target is the event's composed path, so focus inside a shadow root
 * reports the inner element. `null` means focus is on the body or has left
 * the document.
 */
import { getCurrentScope, onScopeDispose, shallowRef, watch, type ShallowRef } from 'vue'

import { useContextKeys } from './useContextKeys'

const focused = shallowRef<Element | null>(null)
let installed = false

function onFocusIn(e: FocusEvent): void {
  const target = e.composedPath()[0] ?? e.target
  focused.value = target instanceof Element ? target : null
}

function onFocusOut(e: FocusEvent): void {
  // Focus moving between elements fires `focusin` next; focus leaving the
  // document does not, so clear here.
  if (e.relatedTarget === null) focused.value = null
}

function install(): void {
  if (typeof document === 'undefined') return
  // A focused element that is removed from the page fires no `focusout`, so
  // a held element that has left the page is read again from the document.
  if (!focused.value?.isConnected) {
    const at = document.activeElement
    focused.value = at && at !== document.body ? at : null
  }
  if (installed) return
  installed = true
  document.addEventListener('focusin', onFocusIn)
  document.addEventListener('focusout', onFocusOut)
}

/**
 * The focused element, as a ref. Starts the listeners on first use. Call it
 * from setup, not from inside a computed: it may correct the ref.
 *
 * @experimental
 */
export function useFocusedElement(): Readonly<ShallowRef<Element | null>> {
  install()
  return focused
}

/**
 * Hold `key` true while focus is in an element `predicate` accepts, false
 * otherwise. The key is removed when the calling scope (a component) is
 * disposed, or by the returned function. A module uses `ctx.registerFocusKey`,
 * which also owns the key.
 *
 * @experimental
 */
export function registerFocusKey(key: string, predicate: (el: Element) => boolean): () => void {
  const keys = useContextKeys()
  const dispose = followFocusKey(
    predicate,
    (value) => keys.set(key, value),
    () => keys.set(key, undefined),
  )
  if (getCurrentScope()) onScopeDispose(dispose)
  return dispose
}

/**
 * Call `set` with whether focus is in an element `predicate` accepts, now and
 * on every focus move, until the returned function stops it and calls
 * `release`. The shared body of `registerFocusKey` and `ctx.registerFocusKey`.
 *
 * @experimental
 */
export function followFocusKey(
  predicate: (el: Element) => boolean,
  set: (value: boolean) => void,
  release: () => void,
): () => void {
  // Sync, so a key never lags the keystroke that follows a focus change.
  const stop = watch(useFocusedElement(), (el) => set(el !== null && predicate(el)), {
    immediate: true,
    flush: 'sync',
  })
  let done = false
  return () => {
    if (done) return
    done = true
    stop()
    release()
  }
}
