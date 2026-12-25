import {
  computed,
  effectScope,
  getCurrentScope,
  onScopeDispose,
  shallowReactive,
  shallowRef,
  watch,
  type ComputedRef,
  type EffectScope,
  type ShallowRef,
} from 'vue'

import { closeThisWindow, isDesktopRuntime } from '../utils/runtime'
import { parseWhen } from '../utils/when'
import { trackSurfaceOpen } from './useCapture'
import { useContextKeys } from './useContextKeys'
import { useFocusedElement } from './useFocusedElement'
import type { CommandContribution, CommandVia } from './useContributions'

/**
 * Tab sources: the strips the frame's peer-tab commands act on (next, previous,
 * close, reopen, move). An owner registers one per strip; the frame picks which
 * one a command means and publishes that as context keys, so the dispatcher,
 * the palette and anything listing shortcuts read one answer.
 *
 * Which source is the target:
 *
 *   1. The innermost eligible source whose `element` contains focus. While
 *      the ⌘K surface is open, focus is in the surface, so the element focus
 *      was in as it opened counts instead: a palette pick acts where the
 *      person was.
 *   2. Otherwise the most recently active eligible `main` source. A source
 *      becomes active when it registers, when focus enters its element and
 *      when its active tab changes.
 *
 * A source is eligible while its `when` holds and it has a tab, or something
 * to reopen.
 *
 * Context keys, unset when nothing is eligible:
 *
 *   tabSource          the target's id
 *   tabSource.close    it has a tab and can close one
 *   tabSource.reopen   it has a closed tab to reopen
 *   tabSource.move     it has two tabs and can reorder them
 *
 * Indexes are into the source's own order, left to right.
 *
 * @experimental
 */
export interface TabSource {
  /** Published as the `tabSource` context key. */
  id: string
  /** The region these tabs belong to. Focus inside it makes this the target. */
  element?: () => Element | null | undefined
  /** May be the target while focus is in no source's element. */
  main?: boolean
  /** A `when` clause the source applies under. Must not read the `tabSource` keys. */
  when?: string
  count(): number
  /** The active tab's index, or -1. */
  activeIndex(): number
  activate(index: number): void
  close?(index: number): unknown
  move?(from: number, to: number): void
  reopen?(): unknown
  /** Whether `reopen` has anything to reopen. Default: true when `reopen` exists. */
  canReopen?(): boolean
  /** For state Vue cannot track: call the listener when the tabs change. */
  subscribe?(listener: () => void): () => void
}

interface Entry {
  source: TabSource
  /** Bumped by `subscribe`, read before the getters. */
  version: ShallowRef<number>
  scope: EffectScope
  unsubscribe: (() => void) | undefined
}

const entries = shallowReactive<Entry[]>([])
const recency = shallowReactive(new Map<Entry, number>())
let clock = 0

function touch(entry: Entry): void {
  recency.set(entry, ++clock)
}

function read<T>(entry: Entry, get: () => T): T {
  void entry.version.value
  return get()
}

function eligible(entry: Entry): boolean {
  const { source } = entry
  if (source.when !== undefined) {
    const keys = useContextKeys()
    if (!parseWhen(source.when).evaluate((key) => keys.get(key))) return false
  }
  return read(entry, () => source.count() > 0 || canReopen(source))
}

function canReopen(source: TabSource): boolean {
  return source.reopen !== undefined && (source.canReopen?.() ?? true)
}

/** Set by `install`; undefined until the first registration. */
let focused: Readonly<ShallowRef<Element | null>> | undefined
/** The element focus was in as the ⌘K surface opened; `null` while it is closed. */
let beforeSurface: (() => Element | null) | undefined

function resolve(): Entry | undefined {
  const live = entries.filter(eligible)
  const at = beforeSurface?.() ?? focused?.value ?? null
  if (at) {
    let inner: { entry: Entry; el: Element } | undefined
    for (const entry of live) {
      const el = entry.source.element?.()
      if (!el?.contains(at)) continue
      if (!inner || inner.el.contains(el)) inner = { entry, el }
    }
    if (inner) return inner.entry
  }
  let best: Entry | undefined
  for (const entry of live) {
    if (!entry.source.main) continue
    if (!best || (recency.get(entry) ?? 0) > (recency.get(best) ?? 0)) best = entry
  }
  return best
}

const active = computed(resolve)

let installed: EffectScope | undefined

/** Follow focus and publish the keys; once, on the first registration. */
function install(): void {
  const at = useFocusedElement()
  focused = at
  if (installed) return
  installed = effectScope(true)
  installed.run(() => {
    const keys = useContextKeys()
    beforeSurface = trackSurfaceOpen(() => at.value).current
    // A `watch` callback: `keys.set` reads the key it writes. Sync, so a key
    // never lags the keystroke that follows a focus change.
    watch(
      () => {
        const entry = active.value
        if (!entry) return undefined
        const { source } = entry
        return read(entry, () => {
          const count = source.count()
          return {
            id: source.id,
            close: count > 0 && source.close !== undefined,
            reopen: canReopen(source),
            move: count > 1 && source.move !== undefined,
          }
        })
      },
      (next) => {
        keys.set('tabSource', next?.id)
        keys.set('tabSource.close', next?.close || undefined)
        keys.set('tabSource.reopen', next?.reopen || undefined)
        keys.set('tabSource.move', next?.move || undefined)
      },
      { immediate: true, flush: 'sync' },
    )
    // Focus inside a source's element makes it the most recent main source.
    watch(
      at,
      (target) => {
        if (!target) return
        for (const entry of entries) {
          if (entry.source.element?.()?.contains(target)) touch(entry)
        }
      },
      { flush: 'sync' },
    )
  })
}

/**
 * Register a tab source. Withdrawn when the calling scope (a component, a
 * module's `ctx.effect`) is disposed, or by the returned function.
 *
 * @experimental
 */
export function registerTabSource(source: TabSource): () => void {
  if (source.when !== undefined) parseWhen(source.when)
  install()
  const entry: Entry = {
    source,
    version: shallowRef(0),
    scope: effectScope(true),
    unsubscribe: undefined,
  }
  entry.unsubscribe = source.subscribe?.(() => entry.version.value++)
  entry.scope.run(() => {
    watch(
      () => read(entry, () => source.activeIndex()),
      () => touch(entry),
      { flush: 'sync' },
    )
  })
  entries.push(entry)
  touch(entry)
  let done = false
  const dispose = () => {
    if (done) return
    done = true
    entry.scope.stop()
    entry.unsubscribe?.()
    recency.delete(entry)
    const index = entries.indexOf(entry)
    if (index !== -1) entries.splice(index, 1)
  }
  if (getCurrentScope()) onScopeDispose(dispose)
  return dispose
}

/**
 * The source the tab commands act on now, or undefined.
 *
 * @experimental
 */
export function useActiveTabSource(): ComputedRef<TabSource | undefined> {
  return computed(() => active.value?.source)
}

/**
 * What {@link runTabVerb} can do to the tab strip that the tab commands act on.
 *
 * @experimental
 */
export type TabVerb = 'next' | 'previous' | 'close' | 'reopen' | 'moveLeft' | 'moveRight'

/**
 * Run a verb on the target source. Next and previous wrap at the ends; a move
 * does not, since a tab shoved off one end reappearing at the other is a move
 * nobody asked for.
 *
 * @experimental
 */
export function runTabVerb(verb: TabVerb): unknown {
  const entry = active.value
  if (!entry) return undefined
  const { source } = entry
  if (verb === 'reopen') return canReopen(source) ? source.reopen!() : undefined
  if (verb === 'close') {
    const at = closableIndex(entry)
    return at === undefined ? undefined : source.close!(at)
  }
  const count = read(entry, () => source.count())
  const from = read(entry, () => source.activeIndex())
  if (count === 0) return undefined
  if (verb === 'next' || verb === 'previous') {
    const step = verb === 'next' ? 1 : -1
    const to = from === -1 ? (step === 1 ? 0 : count - 1) : (from + step + count) % count
    if (to !== from) source.activate(to)
    return undefined
  }
  if (from === -1) return undefined
  const to = from + (verb === 'moveRight' ? 1 : -1)
  if (to >= 0 && to < count) source.move?.(from, to)
  return undefined
}

/** The target's active tab index when that tab can be closed, else undefined. */
function closableIndex(entry: Entry): number | undefined {
  const { source } = entry
  if (!source.close) return undefined
  const at = read(entry, () => (source.count() > 0 ? source.activeIndex() : -1))
  return at === -1 ? undefined : at
}

/**
 * Close the target's active tab. On the desktop, with no tab to close, ⌘W and
 * the native menu row close the window instead, so ⌘W keeps its macOS
 * meaning. A palette pick named Close Tab never closes the window.
 */
async function closeTabOrWindow(via?: CommandVia): Promise<void> {
  const entry = active.value
  if (entry && closableIndex(entry) !== undefined) await runTabVerb('close')
  else if (isDesktopRuntime() && (via === 'keybinding' || via === 'menu')) await closeThisWindow()
}

/**
 * A context key an input sets while it has focus when it does not edit text and
 * hands the app's chords to the app, as a terminal does. The move commands then
 * run from it, though their arrow chords would select text in a text control.
 *
 * @experimental
 */
export const APP_CHORDS_FOCUS_KEY = 'appChordsFocus'

const MOVE_WHEN = `tabSource.move && (!inputFocus || ${APP_CHORDS_FOCUS_KEY})`

/**
 * The frame's peer-tab commands.
 *
 * Close and reopen are bound on the desktop only: ⌘W, ⇧⌘W and ⇧⌘T never reach
 * a page, and the nearby chords are unsafe there (Safari's ⌥⌘W closes the
 * browser's other tabs; Ctrl+Alt is AltGr on Windows). The palette has both
 * everywhere. On the desktop `shell.closeTab` holds while `isDesktop` does, so
 * ⌘W or the menu's Close Tab with no tab to close falls back to closing the
 * window. A palette pick does not.
 *
 * A focused `DsTabStrip` handles `mod+shift+left/right` itself and stops the
 * event, so the move commands act only when focus is elsewhere. In a text
 * control those chords select text, so the move commands skip it, unless the
 * control sets {@link APP_CHORDS_FOCUS_KEY}.
 *
 * @experimental
 */
export const TAB_COMMANDS: readonly CommandContribution[] = [
  {
    // ⇧⌘] / ⇧⌘[, the macOS convention for peer tabs (Safari, VS Code).
    id: 'shell.nextTab',
    title: 'View: Next Tab',
    keybinding: 'mod+shift+]',
    when: 'tabSource',
    run: () => void runTabVerb('next'),
  },
  {
    id: 'shell.previousTab',
    title: 'View: Previous Tab',
    keybinding: 'mod+shift+[',
    when: 'tabSource',
    run: () => void runTabVerb('previous'),
  },
  {
    id: 'shell.closeTab',
    title: 'View: Close Tab',
    keybinding: { desktop: 'mod+w' },
    when: 'tabSource.close || isDesktop',
    run: closeTabOrWindow,
  },
  {
    id: 'shell.reopenClosedTab',
    title: 'View: Reopen Closed Tab',
    keybinding: { desktop: 'mod+shift+t' },
    when: 'tabSource.reopen',
    run: async () => void (await runTabVerb('reopen')),
  },
  {
    id: 'shell.moveTabLeft',
    title: 'View: Move Tab Left',
    keybinding: 'mod+shift+left',
    when: MOVE_WHEN,
    run: () => void runTabVerb('moveLeft'),
  },
  {
    id: 'shell.moveTabRight',
    title: 'View: Move Tab Right',
    keybinding: 'mod+shift+right',
    when: MOVE_WHEN,
    run: () => void runTabVerb('moveRight'),
  },
]

/**
 * Drop every source. Test-only.
 *
 * @experimental
 */
export function resetTabSources(): void {
  for (const entry of entries) {
    entry.scope.stop()
    entry.unsubscribe?.()
  }
  entries.splice(0, entries.length)
  recency.clear()
  installed?.stop()
  installed = undefined
  beforeSurface = undefined
}
