/** @experimental */
// The model behind a closable tab strip: which tabs are open, which is active,
// what closing one does. Pure functions over plain arrays so a host keeps the
// list wherever it likes (a ref, the route, a store) and `DsTabStrip` stays the
// renderer. A pinned tab is always kept and can never be closed.

export interface TabSetTab {
  key: string
  pinned?: boolean
}

/** Add `tab` at the end unless a tab with its key is already open. */
export function openTab<T extends TabSetTab>(tabs: readonly T[], tab: T): T[] {
  return tabs.some((t) => t.key === tab.key) ? [...tabs] : [...tabs, tab]
}

export interface CloseResult<T extends TabSetTab> {
  tabs: T[]
  /** The tab to show afterwards: unchanged unless the active tab was closed. */
  active: string | undefined
}

/**
 * Close `key`. A pinned or unknown tab changes nothing. Closing the active tab
 * activates the tab that was to its right, else the one to its left, as
 * browsers do.
 */
export function closeTab<T extends TabSetTab>(
  tabs: readonly T[],
  key: string,
  active: string | undefined,
): CloseResult<T> {
  const index = tabs.findIndex((t) => t.key === key)
  if (index < 0 || tabs[index]!.pinned) return { tabs: [...tabs], active }
  const next = tabs.filter((t) => t.key !== key)
  if (active !== key) return { tabs: next, active }
  return { tabs: next, active: (next[index] ?? next[index - 1])?.key }
}

/** The tab one step from `active` (wrapping), or undefined for an empty strip. */
export function stepTab(
  tabs: readonly TabSetTab[],
  active: string | undefined,
  step: 1 | -1,
): string | undefined {
  if (tabs.length === 0) return undefined
  const at = tabs.findIndex((t) => t.key === active)
  if (at < 0) return tabs[step === 1 ? 0 : tabs.length - 1]!.key
  return tabs[(at + step + tabs.length) % tabs.length]!.key
}

export type TabShortcut = 'previous-tab' | 'next-tab' | 'back' | 'forward'

/**
 * The chord a keydown is, if any: Cmd+Shift+[ and ] switch tabs, Cmd+[ and ]
 * go back and forward. Matched on `code`, because Shift turns `[` into `{`.
 * Cmd or Ctrl counts, on any OS. Alt on top makes it a different chord.
 *
 * `code` is the physical key position, so on a layout where `[` needs a
 * modifier (German types it as Alt+5) the chord cannot be pressed at all; a
 * host that needs those layouts must offer another way, as the tab strip's own
 * arrow keys are.
 */
export function tabShortcut(
  e: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
): TabShortcut | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return null
  if (e.code === 'BracketLeft') return e.shiftKey ? 'previous-tab' : 'back'
  if (e.code === 'BracketRight') return e.shiftKey ? 'next-tab' : 'forward'
  return null
}
