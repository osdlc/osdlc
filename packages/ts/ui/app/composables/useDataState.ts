/**
 * useDataState — the `data`, `status`, `error` and `load` that `DsDataState`
 * is drawn from, for one asynchronous read.
 *
 * ```ts
 * const { data, status, error, load } = useDataState(
 *   (signal) => fetchNotes(folder.value, signal),
 *   { sources: folder },
 * )
 * ```
 *
 * It holds four rules that are easy to leave out by hand:
 *
 * - **The newest call wins.** An older call that answers or fails later
 *   changes nothing.
 * - **A refresh keeps the last answer on screen.** `status` stays `success`
 *   and `refreshing` is true while `load` runs again. If that call fails,
 *   the answer stays and `error` says why.
 * - **A change of `sources` starts afresh.** The old answer belongs to
 *   another question, so it is dropped and `status` is `pending`.
 * - **Nothing happens after the component is gone.** The call under way is
 *   aborted and its answer ignored.
 *
 * Use it for one read. For reads across several roots, use `useScopedRead`
 * in `@osdlc/node-tree-vue`. It shares no answers between components, does
 * not retry, and does not read while a page is rendered on a server, where
 * `status` stays `pending`: in a Nuxt page `useAsyncData` does those.
 *
 * Needs only Vue.
 *
 * @experimental
 */
import {
  getCurrentScope,
  onScopeDispose,
  ref,
  shallowRef,
  watch,
  type Ref,
  type ShallowRef,
  type WatchSource,
} from 'vue'

export interface UseDataStateOptions {
  /** What the read depends on. When one changes, the state starts afresh and the read runs. */
  sources?: WatchSource | WatchSource[]
  /**
   * Run the read at once. With `false` it waits for `load` or a change of `sources`,
   * and `status` is `pending` until then: show something else in place of `DsDataState`.
   */
  immediate?: boolean
}

export interface DataState<T> {
  /** The last answer, or undefined when there is none for the present `sources`. */
  data: Readonly<ShallowRef<T | undefined>>
  /** For `DsDataState`. It is `error` only when there is no answer to show. */
  status: Readonly<Ref<'pending' | 'error' | 'success'>>
  /** Why the last call failed; undefined once a call starts. It can be set beside an answer. */
  error: Readonly<ShallowRef<unknown>>
  /** A call is under way and an earlier answer is still shown. */
  refreshing: Readonly<Ref<boolean>>
  /** Read again. It settles when this call does and never rejects: a failure is in `error`. */
  load: () => Promise<void>
}

/**
 * Keep the state of `read`. The signal it gets is aborted when its answer is
 * no longer wanted: a newer call started, or the component is gone.
 */
export function useDataState<T>(
  read: (signal: AbortSignal) => T | Promise<T>,
  options: UseDataStateOptions = {},
): DataState<T> {
  const data = shallowRef<T>()
  const status = ref<'pending' | 'error' | 'success'>('pending')
  const error = shallowRef<unknown>()
  const refreshing = ref(false)

  /** The call whose answer counts, or null once the scope is gone. */
  let current: AbortController | null = new AbortController()

  async function load(): Promise<void> {
    if (!current) return
    current.abort()
    const call = new AbortController()
    current = call
    error.value = undefined
    if (status.value === 'success') refreshing.value = true
    else status.value = 'pending'
    try {
      const answer = await read(call.signal)
      if (current !== call) return
      data.value = answer
      status.value = 'success'
    } catch (reason) {
      if (current !== call) return
      error.value = reason
      if (status.value !== 'success') status.value = 'error'
    }
    refreshing.value = false
  }

  function restart(): Promise<void> {
    data.value = undefined
    status.value = 'pending'
    refreshing.value = false
    return load()
  }

  const { sources, immediate = true } = options
  // Its answer would be thrown away: the browser starts with none and reads again.
  if (import.meta.server) return { data, status, error, refreshing, load }
  if (sources !== undefined) watch(sources, restart)
  if (immediate) void load()

  if (getCurrentScope()) {
    onScopeDispose(() => {
      current?.abort()
      current = null
    })
  }

  return { data, status, error, refreshing, load }
}
