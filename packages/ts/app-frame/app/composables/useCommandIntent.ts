/**
 * Intents: how a command reaches a control that lives in a page's own state.
 *
 * A palette command such as "Back up now" has no handle on the dialog that
 * does the work: the dialog is opened by a `ref` inside a page, and the page
 * may not be mounted yet. The command navigates to the page (that is its UI
 * location) and raises an intent with {@link requestIntent}; the page claims
 * it with {@link registerIntentHandler} and runs the same function its button runs.
 * One definition of the action, two ways to reach it.
 *
 * An intent raised before its page has mounted waits for the handler, then
 * runs once. It does not wait forever: past {@link INTENT_TTL_MS} it is
 * dropped, so a request that never found its page cannot fire later, when
 * someone happens to open that page.
 *
 * A module singleton rather than `useState`, like `useCommandPaletteContribution`,
 * so the core runs without Nuxt.
 */
import { getCurrentScope, onScopeDispose } from 'vue'

/**
 * How long an intent waits for a handler to mount.
 *
 * @experimental
 */
export const INTENT_TTL_MS = 5000

/**
 * What a page runs when its intent arrives, called with the payload that
 * {@link requestIntent} was given. Register it with
 * {@link registerIntentHandler}.
 *
 * @experimental
 */
export type IntentHandler = (payload?: unknown) => void | Promise<void>

interface Pending {
  id: string
  payload: unknown
  at: number
}

const handlers = new Map<string, IntentHandler[]>()
let pending: Pending | null = null
let clock: () => number = () => Date.now()

/**
 * Raise an intent. The newest claimed handler for `id` runs now; with none
 * mounted, the intent waits for one. Returns whether a handler took it now.
 * Only the latest unclaimed intent is kept.
 *
 * @experimental
 */
export function requestIntent(id: string, payload?: unknown): boolean {
  const list = handlers.get(id)
  const handler = list?.[list.length - 1]
  if (handler) {
    pending = null
    void handler(payload)
    return true
  }
  pending = { id, payload, at: clock() }
  return false
}

/**
 * Claim `id` until the current effect scope is disposed (or the returned
 * disposer runs). A fresh intent already waiting for `id` runs right away.
 *
 * @experimental
 */
export function registerIntentHandler(id: string, handler: IntentHandler): () => void {
  const list = handlers.get(id) ?? []
  handlers.set(id, [...list, handler])
  let active = true
  const dispose = () => {
    if (!active) return
    active = false
    const rest = (handlers.get(id) ?? []).filter((h) => h !== handler)
    if (rest.length > 0) handlers.set(id, rest)
    else handlers.delete(id)
  }
  if (getCurrentScope()) onScopeDispose(dispose)
  if (pending?.id === id) {
    const { payload, at } = pending
    pending = null
    if (clock() - at <= INTENT_TTL_MS) void handler(payload)
  }
  return dispose
}

/**
 * Drop every handler and waiting intent, and optionally set the clock. Test-only.
 *
 * @experimental
 */
export function resetCommandIntents(now?: () => number): void {
  handlers.clear()
  pending = null
  clock = now ?? (() => Date.now())
}
