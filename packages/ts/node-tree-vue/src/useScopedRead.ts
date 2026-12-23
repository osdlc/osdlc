/**
 * `useScopedRead` — the fan-out seam.
 *
 * When the scope holds N scope items, *somebody* has to turn one logical read
 * into a result set. There are two places that can happen: in the client (N
 * calls against today's single-item handlers, merged here) or in the platform
 * (one call carrying the whole scope, iterated and merged by the backend).
 * This composable is the single place that knows which — every view calls it,
 * no view hand-rolls the loop, and the call site is identical either way.
 *
 * **Client-side fan-out is the live strategy.** A command graduates to
 * platform-side fan-out by growing a `readAll` on its descriptor; the view's
 * `useScopedRead(command, scope)` call site, row type and failure/pending
 * handling are unchanged, because both strategies return the same
 * already-tagged shape.
 *
 * # Domain-agnostic
 *
 * This layer says *scope item*. A {@link ScopeTarget} is an `id` plus an
 * optional `subpath`; a host projects whatever its domain keys on onto it. The
 * transport is injected, so this file imports no host client.
 *
 * # What it promises
 *
 * - **Tagged rows.** Every row carries the scope item it came from, in scope
 *   order — deterministic, not completion order.
 * - **Partial failure is partial.** One unreachable item does not blank the
 *   list; its error lands in `failures` and the other items' rows still render.
 * - **Stale results are dropped.** Each run holds a monotonic id; a run that
 *   resolves after the scope moved on writes nothing.
 * - **Empty scope reads nothing.** Zero calls, zero rows, `settled` true. It is
 *   not "everything" and not "the active item".
 *
 * # What it cannot promise
 *
 * An `AbortSignal` is passed to every read, but a call in flight that has no
 * cancel hook cannot actually be cancelled — the signal is there for commands that *can*
 * honour it (HTTP `fetch`) and for cooperative early-outs. Staleness is
 * therefore handled by discarding, not by preventing.
 */
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  ref,
  shallowRef,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'

/**
 * The minimum the read seam needs from a scope item: something to key the read
 * on, optionally narrowed.
 *
 * Deliberately small: a richer host type satisfies it structurally, and `Item`
 * is generic throughout, so the host's own fields survive onto every tagged row.
 *
 * `id` is opaque to this package: whatever the host keys its reads on.
 * `subpath` narrows within the item — a subtree pin.
 */
export interface ScopeTarget {
  id: string
  subpath?: string
}

/**
 * One result row, tagged with the scope item that produced it.
 *
 * @experimental
 */
export interface ScopedRow<Row, Item extends ScopeTarget = ScopeTarget> {
  /** The scope item this row came from. */
  item: Item
  /** Convenience mirror of `item.id`, for grouping without reaching in. */
  scopeId: string
  /** The row itself, exactly as the command produced it. */
  row: Row
}

/**
 * One scope item's read failed. The other items' rows are still in `rows`.
 *
 * @experimental
 */
export interface ScopedReadFailure<Item extends ScopeTarget = ScopeTarget> {
  item: Item
  scopeId: string
  error: Error
}

/**
 * What a strategy hands back: tagged rows, plus whatever failed.
 *
 * @experimental
 */
export interface ScopedReadResult<Row, Item extends ScopeTarget = ScopeTarget> {
  rows: ScopedRow<Row, Item>[]
  failures?: ScopedReadFailure<Item>[]
}

/**
 * Which side of the wire did the fan-out.
 *
 * @experimental
 */
export type FanOutStrategy = 'client' | 'platform'

/**
 * Context handed to a per-item (client-side) read.
 *
 * @experimental
 */
export interface ScopedReadContext<Item extends ScopeTarget, T> {
  /** The one scope item this call is for. */
  item: Item
  /** Its position in the scope, for callers that page or stagger. */
  index: number
  /** The injected transport. Typed by the host, never named by this package. */
  transport: T
  /** Aborts when the scope changes or the consumer unmounts. Best-effort. */
  signal: AbortSignal
}

/**
 * Context handed to a whole-scope (platform-side) read.
 *
 * @experimental
 */
export interface ScopedReadAllContext<Item extends ScopeTarget, T> {
  /** The entire scope, in the order the caller supplied it. */
  scope: readonly Item[]
  transport: T
  signal: AbortSignal
}

/**
 * A scoped command: what to read, and how it can be fanned out.
 *
 * `read` (per item) is the client-side strategy and is always required — it is
 * the fallback a graduated command keeps for hosts whose backend has not
 * graduated. `readAll` (whole scope) is the platform-side strategy and is
 * absent until the command graduates. Adding it is the entire graduation: no
 * view changes.
 *
 * @experimental
 */
export interface ScopedCommand<Row, Item extends ScopeTarget = ScopeTarget, T = unknown> {
  /** Stable id; the {@link FanOutPolicy} keys on it. */
  id: string
  /** Client-side strategy: one call per scope item. Always present. */
  read(ctx: ScopedReadContext<Item, T>): Promise<Row[]>
  /** Platform-side strategy: one call for the whole scope. Present once graduated. */
  readAll?(ctx: ScopedReadAllContext<Item, T>): Promise<ScopedReadResult<Row, Item>>
  /**
   * Pin the strategy for this command. Omitted = `readAll` if it exists, else
   * `client`. A pinned strategy that is unavailable falls back rather than
   * failing.
   */
  strategy?: FanOutStrategy
}

/**
 * App-level override of the per-command strategy, so a host can graduate,
 * measure, or roll back a command without editing it. Return `undefined` to
 * leave the command's own choice alone.
 *
 * @experimental
 */
export type FanOutPolicy = (
  commandId: string,
  available: { client: boolean; platform: boolean },
) => FanOutStrategy | undefined

let fanOutPolicy: FanOutPolicy | null = null

/**
 * Install (or clear, with `null`) the app-level fan-out policy.
 *
 * The policy is module state: it applies to every `useScopedRead` and
 * `useNodeTree` in the page or process that uses this copy of the package,
 * including those of other libraries, and a second call replaces the first. A
 * library that bundles its own copy has its own policy. Set it once, at
 * start-up. Tests that set it should clear it afterwards.
 *
 * @experimental
 */
export function setFanOutPolicy(next: FanOutPolicy | null): void {
  fanOutPolicy = next
}

/**
 * Resolve the strategy for a command: policy → command pin → availability.
 *
 * @experimental
 */
export function resolveFanOutStrategy<Row, Item extends ScopeTarget, T>(
  command: ScopedCommand<Row, Item, T>,
): FanOutStrategy {
  const available = { client: true, platform: typeof command.readAll === 'function' }
  const fromPolicy = fanOutPolicy?.(command.id, available)
  const wanted = fromPolicy ?? command.strategy
  if (wanted === 'platform' && available.platform) return 'platform'
  if (wanted === 'client') return 'client'
  if (wanted === undefined && available.platform) return 'platform'
  return 'client'
}

/**
 * Options for {@link useScopedRead}.
 *
 * @experimental
 */
export interface UseScopedReadOptions<T> {
  /**
   * The transport handed to the command. REQUIRED here — this package knows
   * no host; a host layer that owns an injected default wraps this
   * composable and supplies it. Read from the options object on every run, so
   * a getter can swap it.
   */
  transport: T
  /** Read on creation and on every scope change. Default `true`. */
  immediate?: boolean
}

/**
 * What {@link useScopedRead} returns: merged rows, failures and the state of the read.
 *
 * @experimental
 */
export interface UseScopedRead<Row, Item extends ScopeTarget = ScopeTarget> {
  /** Merged, tagged rows in scope order. */
  rows: Ref<ScopedRow<Row, Item>[]>
  /** The same rows grouped by `scopeId`, for per-item sections. */
  byScope: ComputedRef<Record<string, Row[]>>
  /** Scope items whose read failed on the last completed run. */
  failures: Ref<ScopedReadFailure<Item>[]>
  /** A read is in flight. */
  pending: Ref<boolean>
  /** At least one run has completed for the current scope. */
  settled: Ref<boolean>
  /** Some items answered and some failed. */
  partial: ComputedRef<boolean>
  /** Every item in a non-empty scope failed. */
  failed: ComputedRef<boolean>
  /** Which side fanned out the last run. */
  strategy: ComputedRef<FanOutStrategy>
  /** Transport calls the last completed run made — N client-side, 1 platform-side. */
  callCount: Ref<number>
  /** Wall time of the last completed run, ms. */
  durationMs: Ref<number>
  /** Re-read the current scope, cancelling any run in flight. */
  refresh(): Promise<void>
  /** Abandon the run in flight; state keeps whatever it last settled on. */
  cancel(): void
}

/**
 * Identity helper — gives TypeScript something to infer `Row`/`Item`/`T` from.
 *
 * @experimental
 */
export function defineScopedCommand<Row, Item extends ScopeTarget = ScopeTarget, T = unknown>(
  command: ScopedCommand<Row, Item, T>,
): ScopedCommand<Row, Item, T> {
  return command
}

/**
 * Identity of a scope, for change detection. The *ordered* list of
 * `(id, subpath)` pairs: this package does not know the host's set semantics, so
 * it does not reorder. Hosts that treat scope as a set should feed a canonical
 * order.
 *
 * @experimental
 */
export function scopeSignature(scope: readonly ScopeTarget[]): string {
  // Control characters as separators, written as escapes: an id or subpath
  // cannot contain them, so `{id:'a b'}` and `{id:'a', subpath:'b'}` can never
  // collide into one signature.
  return scope.map((item) => `${item.id}\u0000${item.subpath ?? ''}`).join('\u0001')
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

/**
 * Read `command` across `scope`, fanned out on whichever side the command has
 * graduated to. See the module docs for the guarantees.
 *
 * @experimental
 */
export function useScopedRead<Row, Item extends ScopeTarget = ScopeTarget, T = unknown>(
  command: ScopedCommand<Row, Item, T>,
  scope: MaybeRefOrGetter<readonly Item[]>,
  options: UseScopedReadOptions<T>,
): UseScopedRead<Row, Item> {
  const rows = shallowRef<ScopedRow<Row, Item>[]>([])
  const failures = shallowRef<ScopedReadFailure<Item>[]>([])
  const pending = ref(false)
  const settled = ref(false)
  const callCount = ref(0)
  const durationMs = ref(0)
  const lastStrategy = ref<FanOutStrategy>(resolveFanOutStrategy(command))
  // Size of the scope the last completed run read. `partial`/`failed` compare
  // against THIS, not against the live scope — the live scope may already have
  // moved on, and "half the items failed" must describe the run that produced
  // the rows on screen.
  const lastScopeSize = ref(0)

  // Every run gets an id and a controller. A run whose id is no longer current
  // writes nothing — that is the whole staleness story, since an in-flight IPC
  // call cannot truly be cancelled.
  let runId = 0
  // The scope the last run was started for; null once it is abandoned.
  let runSignature: string | null = null
  let controller: AbortController | null = null

  function cancel(): void {
    controller?.abort()
    controller = null
    runId += 1
    runSignature = null
    pending.value = false
  }

  function resolveTransport(): T {
    return options.transport
  }

  async function fanOutClient(
    items: readonly Item[],
    transport: T,
    signal: AbortSignal,
  ): Promise<ScopedReadResult<Row, Item>> {
    const settledCalls = await Promise.allSettled(
      items.map(async (item, index) => command.read({ item, index, transport, signal })),
    )

    const nextRows: ScopedRow<Row, Item>[] = []
    const nextFailures: ScopedReadFailure<Item>[] = []
    // Walk in scope order, not completion order, so the merged list is stable.
    settledCalls.forEach((outcome, index) => {
      const item = items[index]!
      if (outcome.status === 'fulfilled') {
        for (const row of outcome.value ?? []) {
          nextRows.push({ item, scopeId: item.id, row })
        }
      } else {
        nextFailures.push({ item, scopeId: item.id, error: asError(outcome.reason) })
      }
    })
    return { rows: nextRows, failures: nextFailures }
  }

  async function fanOutPlatform(
    items: readonly Item[],
    transport: T,
    signal: AbortSignal,
  ): Promise<ScopedReadResult<Row, Item>> {
    try {
      const result = await command.readAll!({ scope: items, transport, signal })
      return { rows: result.rows ?? [], failures: result.failures ?? [] }
    } catch (err) {
      // A whole-scope call is all-or-nothing, so its failure is recorded
      // against every item — the same shape a client-side total failure
      // produces, which is what keeps graduation invisible to views.
      const error = asError(err)
      return {
        rows: [],
        failures: items.map((item) => ({ item, scopeId: item.id, error })),
      }
    }
  }

  async function run(): Promise<void> {
    controller?.abort()
    const myController = new AbortController()
    controller = myController
    runId += 1
    const myRun = runId

    const items = [...toValue(scope)]
    runSignature = scopeSignature(items)
    const strategy = resolveFanOutStrategy(command)
    lastStrategy.value = strategy

    // Empty scope: no calls, no rows, settled immediately.
    if (items.length === 0) {
      rows.value = []
      failures.value = []
      callCount.value = 0
      durationMs.value = 0
      lastScopeSize.value = 0
      pending.value = false
      settled.value = true
      return
    }

    pending.value = true
    const startedAt = Date.now()
    const transport = resolveTransport()

    const result =
      strategy === 'platform'
        ? await fanOutPlatform(items, transport, myController.signal)
        : await fanOutClient(items, transport, myController.signal)

    // Stale: the scope moved on (or the consumer went away) while we waited.
    if (myRun !== runId) return

    rows.value = result.rows
    failures.value = result.failures ?? []
    callCount.value = strategy === 'platform' ? 1 : items.length
    durationMs.value = Date.now() - startedAt
    lastScopeSize.value = items.length
    pending.value = false
    settled.value = true
    controller = null
  }

  const stop = watch(
    () => scopeSignature(toValue(scope)),
    (signature) => {
      if (options.immediate !== false) {
        settled.value = false
        void run()
        return
      }
      // Without `immediate` no new run replaces the one in flight. One for the
      // scope that has gone is abandoned here. One for the new scope, from a
      // `refresh` in the tick that changed it, stands, landed or not.
      if (runSignature !== signature) cancel()
      else if (!pending.value) return
      settled.value = false
    },
    { immediate: options.immediate !== false },
  )

  if (getCurrentScope()) {
    onScopeDispose(() => {
      stop()
      cancel()
    })
  }

  return {
    rows,
    byScope: computed(() => {
      // No prototype: an id is opaque, and `constructor` may be one.
      const grouped: Record<string, Row[]> = Object.create(null)
      for (const tagged of rows.value) {
        ;(grouped[tagged.scopeId] ??= []).push(tagged.row)
      }
      return grouped
    }),
    failures,
    pending,
    settled,
    partial: computed(
      () => failures.value.length > 0 && failures.value.length < lastScopeSize.value,
    ),
    failed: computed(() => lastScopeSize.value > 0 && failures.value.length >= lastScopeSize.value),
    strategy: computed(() => lastStrategy.value),
    callCount,
    durationMs,
    refresh: run,
    cancel,
  }
}
