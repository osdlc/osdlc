/**
 * The panel's tabs and splits as plain data: a tab holds a tree whose leaves are
 * sessions. Vue-free and immutable, so the layout is easy to test, to persist for
 * a reload and to hand to a detached window (`module/detach.ts`).
 */
import { newId } from './ids.ts'

export type SplitDirection = 'right' | 'down'

export type LayoutNode =
  | { kind: 'leaf'; id: string; sessionId: string }
  | { kind: 'split'; dir: SplitDirection; children: LayoutNode[] }

export interface Tab {
  id: string
  root: LayoutNode
  /** The leaf that has (or last had) focus in this tab. */
  activeLeaf: string
}

export interface LayoutState {
  tabs: Tab[]
  activeTab: string | undefined
}

export const EMPTY_LAYOUT: LayoutState = { tabs: [], activeTab: undefined }

export function leaves(node: LayoutNode): Array<Extract<LayoutNode, { kind: 'leaf' }>> {
  return node.kind === 'leaf' ? [node] : node.children.flatMap(leaves)
}

/** Every leaf of every tab, in tab then tree order. */
export function allLeaves(state: LayoutState) {
  return state.tabs.flatMap((t) => leaves(t.root).map((leaf) => ({ tab: t, leaf })))
}

export function sessionIds(state: LayoutState): string[] {
  return allLeaves(state).map(({ leaf }) => leaf.sessionId)
}

/** A new tab with one leaf, made active: at index `at`, else at the end. */
export function addTab(state: LayoutState, sessionId: string, at?: number): LayoutState {
  const leaf = { kind: 'leaf' as const, id: newId('l'), sessionId }
  const tab: Tab = { id: newId('t'), root: leaf, activeLeaf: leaf.id }
  const tabs = [...state.tabs]
  tabs.splice(Math.min(Math.max(at ?? tabs.length, 0), tabs.length), 0, tab)
  return { tabs, activeTab: tab.id }
}

function replaceLeaf(
  node: LayoutNode,
  leafId: string,
  fn: (leaf: Extract<LayoutNode, { kind: 'leaf' }>) => LayoutNode,
): LayoutNode {
  if (node.kind === 'leaf') return node.id === leafId ? fn(node) : node
  return { ...node, children: node.children.map((c) => replaceLeaf(c, leafId, fn)) }
}

/** Split the active tab's active leaf; the new session is focused. No tabs: a new tab. */
export function splitActive(
  state: LayoutState,
  dir: SplitDirection,
  sessionId: string,
): LayoutState {
  const tab = state.tabs.find((t) => t.id === state.activeTab)
  if (!tab) return addTab(state, sessionId)
  const fresh = { kind: 'leaf' as const, id: newId('l'), sessionId }
  const root = replaceLeaf(tab.root, tab.activeLeaf, (leaf) => ({
    kind: 'split',
    dir,
    children: [leaf, fresh],
  }))
  return {
    ...state,
    tabs: state.tabs.map((t) => (t === tab ? { ...tab, root, activeLeaf: fresh.id } : t)),
  }
}

/** Drop a node's removed leaf, then collapse splits left with one child or none. */
function prune(node: LayoutNode, keep: (sessionId: string) => boolean): LayoutNode | undefined {
  if (node.kind === 'leaf') return keep(node.sessionId) ? node : undefined
  const children = node.children
    .map((c) => prune(c, keep))
    .filter((c): c is LayoutNode => c !== undefined)
  if (children.length === 0) return undefined
  if (children.length === 1) return children[0]
  return { ...node, children }
}

/**
 * Remove every leaf whose session is not kept; empty tabs go too. A tab that
 * lost its active leaf focuses its first leaf; a lost active tab falls back to
 * the last tab.
 */
export function retainSessions(
  state: LayoutState,
  keep: (sessionId: string) => boolean,
): LayoutState {
  const tabs: Tab[] = []
  for (const tab of state.tabs) {
    const root = prune(tab.root, keep)
    if (!root) continue
    const ids = leaves(root).map((l) => l.id)
    tabs.push({ ...tab, root, activeLeaf: ids.includes(tab.activeLeaf) ? tab.activeLeaf : ids[0]! })
  }
  const activeTab = tabs.some((t) => t.id === state.activeTab) ? state.activeTab : tabs.at(-1)?.id
  return { tabs, activeTab }
}

export const removeSession = (state: LayoutState, sessionId: string): LayoutState =>
  retainSessions(state, (id) => id !== sessionId)

export function activateTab(state: LayoutState, tabId: string): LayoutState {
  return state.tabs.some((t) => t.id === tabId) ? { ...state, activeTab: tabId } : state
}

/** Make a leaf (and its tab) the focused one. */
export function activateLeaf(state: LayoutState, leafId: string): LayoutState {
  const hit = allLeaves(state).find(({ leaf }) => leaf.id === leafId)
  if (!hit) return state
  return {
    activeTab: hit.tab.id,
    tabs: state.tabs.map((t) => (t === hit.tab ? { ...t, activeLeaf: leafId } : t)),
  }
}

export function activeLeaf(state: LayoutState) {
  const tab = state.tabs.find((t) => t.id === state.activeTab)
  return tab ? leaves(tab.root).find((l) => l.id === tab.activeLeaf) : undefined
}

/** Move focus by `step` leaves through every tab not `hidden`, wrapping. */
export function focusStep(
  state: LayoutState,
  step: 1 | -1,
  hidden: (tabId: string) => boolean = () => false,
): LayoutState {
  const all = allLeaves(state).filter(({ tab }) => !hidden(tab.id))
  const current = activeLeaf(state)
  if (all.length === 0 || !current) return state
  // From a hidden tab, step to the first or last shown leaf.
  const found = all.findIndex(({ leaf }) => leaf.id === current.id)
  const index = found < 0 ? (step > 0 ? -1 : 0) : found
  const next = all[(index + step + all.length) % all.length]!
  return activateLeaf(state, next.leaf.id)
}

export function findSession(state: LayoutState, sessionId: string) {
  return allLeaves(state).find(({ leaf }) => leaf.sessionId === sessionId)
}

/** Just the tab `tabId`, as a layout of its own: what one detached tab carries. */
export function tabOnly(state: LayoutState, tabId: string): LayoutState {
  const tab = state.tabs.find((t) => t.id === tabId)
  return tab ? { tabs: [tab], activeTab: tab.id } : EMPTY_LAYOUT
}

/**
 * Put `incoming`'s tabs where the tab `tabId` was (or at the end when it is gone),
 * for a detached tab coming back. An `incoming` with no tabs removes the tab.
 */
export function replaceTab(state: LayoutState, tabId: string, incoming: LayoutState): LayoutState {
  const at = state.tabs.findIndex((t) => t.id === tabId)
  const others = state.tabs.filter((t) => t.id !== tabId)
  const tabs =
    at < 0
      ? [...others, ...incoming.tabs]
      : [...others.slice(0, at), ...incoming.tabs, ...others.slice(at)]
  const activeTab =
    incoming.activeTab && tabs.some((t) => t.id === incoming.activeTab)
      ? incoming.activeTab
      : tabs.some((t) => t.id === state.activeTab)
        ? state.activeTab
        : tabs.at(-1)?.id
  return { tabs, activeTab }
}

const isNode = (n: unknown): n is LayoutNode => {
  if (!n || typeof n !== 'object') return false
  const o = n as Record<string, unknown>
  if (o.kind === 'leaf') return typeof o.id === 'string' && typeof o.sessionId === 'string'
  return (
    o.kind === 'split' &&
    (o.dir === 'right' || o.dir === 'down') &&
    Array.isArray(o.children) &&
    o.children.length > 0 &&
    o.children.every(isNode)
  )
}

/** Parse stored JSON; anything malformed yields an empty layout, never a throw. */
export function parseLayout(json: string | null | undefined): LayoutState {
  try {
    const v = JSON.parse(json ?? 'null') as Partial<LayoutState> | null
    if (!v || !Array.isArray(v.tabs)) return EMPTY_LAYOUT
    const tabs = v.tabs.filter(
      (t): t is Tab =>
        !!t && typeof t.id === 'string' && typeof t.activeLeaf === 'string' && isNode(t.root),
    )
    return retainSessions(
      { tabs, activeTab: typeof v.activeTab === 'string' ? v.activeTab : undefined },
      () => true,
    )
  } catch {
    return EMPTY_LAYOUT
  }
}

export const serializeLayout = (state: LayoutState): string => JSON.stringify(state)
