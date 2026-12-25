/* oxlint-disable no-console -- the frame reports host contract violations on the console */
import { computed, reactive, type ComputedRef, type Ref } from 'vue'

/**
 * The title bar's two readouts a one-experience product can fill: a HEALTH
 * pill and an ACTIVITY indicator. The frame owns the pixels and the registry;
 * the experience supplies the words and facts.
 *
 * Both registries follow `useSettings`: `register*` returns a disposer that
 * removes by identity, and a duplicate id is ignored. Each declaration carries
 * a `use*` function the title bar calls in its own setup, so its reactive
 * reads are torn down with it.
 */

/**
 * How the health pill reads: dot colour and wording follow it.
 *
 * @experimental
 */
export type ShellStatusLevel = 'ok' | 'busy' | 'warn' | 'error' | 'idle'

/**
 * What the health pill in the title bar says now.
 *
 * @experimental
 */
export interface ShellStatusItem {
  level: ShellStatusLevel
  /**
   * Plain words: "All backed up", "Needs attention". REQUIREMENT: every level
   * an experience can report has its own label. The pill's dot colour is never
   * the only signal; the words are, so two levels sharing a label would leave
   * them indistinguishable without colour.
   */
  label: string
  /** Longer explanation: the hover title and screen-reader description. */
  detail?: string
  /** The route a click opens (the vault with the problem, or the overview). */
  to?: string
}

type Live<T> = Ref<T> | ComputedRef<T>

/**
 * A source for the health pill. Register it with {@link registerStatusItem}.
 *
 * @experimental
 */
export interface StatusItemDecl {
  id: string
  /** Higher wins when several contribute; the title bar shows one. */
  priority?: number
  /** Called once in the title bar's setup. The ref is the live status. */
  useStatus: () => Live<ShellStatusItem>
}

/**
 * What the activity indicator in the title bar says now.
 *
 * @experimental
 */
export interface ShellActivityItem {
  /** Jobs running now. 0 is idle. */
  running: number
  /** The accessible name and hover title: "2 jobs running", "Nothing running". */
  label: string
  /** The running count could not be read; the indicator shows a warning, not idle. */
  problem?: boolean
}

/**
 * A source for the activity indicator. Register it with
 * {@link registerActivityItem}.
 *
 * @experimental
 */
export interface ActivityItemDecl {
  id: string
  useActivity: () => Live<ShellActivityItem>
  /** The route a click opens: the Activity experience. */
  to: string
}

const state = reactive<{ status: StatusItemDecl[]; activity: ActivityItemDecl[] }>({
  status: [],
  activity: [],
})

function register<T extends { id: string }>(list: T[], decl: T, what: string): () => void {
  if (list.some((d) => d.id === decl.id)) {
    console.warn(`[${what}] duplicate id ignored: ${decl.id}`)
    return () => {}
  }
  list.push(decl)
  const registered = list[list.length - 1]!
  return () => {
    const index = list.indexOf(registered)
    if (index !== -1) list.splice(index, 1)
  }
}

/**
 * Add a source for the health pill. Register it before the layout mounts: the
 * title bar picks its source then, and a later change does not reach it. Of
 * several, the highest `priority` wins, and the first registered on a tie.
 *
 * The pill shows only where the shell profile's `status` region is on, as in the
 * `single-experience` preset. Returns a function that removes the source. A
 * second source with the same id is ignored, with a warning.
 *
 * @experimental
 */
export function registerStatusItem(decl: StatusItemDecl): () => void {
  return register(state.status, decl, 'status')
}

/**
 * Add a source for the activity indicator. Register it before the layout mounts:
 * the title bar picks its source then, and a later change does not reach it. Of
 * several, the first registered wins.
 *
 * The indicator shows only where the shell profile's `activity` region is on, as
 * in the `single-experience` preset. Returns a function that removes the source.
 * A second source with the same id is ignored, with a warning.
 *
 * @experimental
 */
export function registerActivityItem(decl: ActivityItemDecl): () => void {
  return register(state.activity, decl, 'activity')
}

/**
 * The winning health declaration (highest priority, first registered on a tie), or null.
 *
 * @experimental
 */
export function useStatusDecl(): ComputedRef<StatusItemDecl | null> {
  return computed(() => {
    let best: StatusItemDecl | null = null
    for (const d of state.status) if (!best || (d.priority ?? 0) > (best.priority ?? 0)) best = d
    return best
  })
}

/**
 * The first registered activity declaration, or null.
 *
 * @experimental
 */
export function useActivityDecl(): ComputedRef<ActivityItemDecl | null> {
  return computed(() => state.activity[0] ?? null)
}
