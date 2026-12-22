/**
 * The seam for "where is this scope item on the host?". The frame knows
 * addresses as `{ scopeItem, path? }` and nothing about disk paths, so the host
 * registers one provider: the absolute root of a scope item, or undefined when
 * it has none this viewer can use (an unavailable item, a host with no local
 * paths).
 */
import { shallowRef } from 'vue'
import { can } from './useAccess'
import { useActiveScope, useScopeFallbackItem } from './useActiveScope'
import { isQuerySelection, useShellSelection, type ScopeItemSelection } from './useShellSelection'

/**
 * The absolute host path of a scope item's root, or undefined when it has none.
 *
 * @experimental
 */
export type ScopeItemRootProvider = (scopeItem: string) => string | undefined

const provider = shallowRef<ScopeItemRootProvider | null>(null)

/**
 * Register (or clear, with `null`) the host's root provider. Returns the unregister.
 *
 * @experimental
 */
export function registerScopeItemRoot(next: ScopeItemRootProvider | null): () => void {
  provider.value = next
  return () => {
    if (provider.value === next) provider.value = null
  }
}

/**
 * An address the rule can place: a scope item, or a file inside it.
 *
 * @experimental
 */
export type DirectorySubject = ScopeItemSelection

const isWindowsRoot = (root: string) => /^[A-Za-z]:[\\/]/.test(root) || root.startsWith('\\\\')

/**
 * `relative` under the absolute `root`, in the root's own separator. A Windows
 * root also splits `relative` on `\`. Undefined when it holds a `.` or `..`
 * segment.
 *
 * @experimental
 */
export function joinHostPath(root: string, relative: string): string | undefined {
  const parts = relative.split(isWindowsRoot(root) ? /[\\/]/ : '/').filter((p) => p !== '')
  if (parts.some((p) => p === '.' || p === '..')) return undefined
  if (parts.length === 0) return root
  const sep = isWindowsRoot(root) && root.includes('\\') ? '\\' : '/'
  const base = root.endsWith('/') || root.endsWith('\\') ? root.slice(0, -1) : root
  return [base, ...parts].join(sep)
}

/**
 * The directory for `subject` under `rootOf`, by the rule on `subjectDirectory`.
 *
 * @experimental
 */
export function directoryFor(
  subject: DirectorySubject,
  rootOf: ScopeItemRootProvider | null = provider.value,
): string | undefined {
  const root = rootOf?.(subject.scopeItem)
  if (!root) return undefined
  const path = subject.path ?? ''
  return joinHostPath(root, path.slice(0, Math.max(0, path.lastIndexOf('/'))))
}

/**
 * The directory for the window's current subject, or undefined for the
 * caller's default:
 *
 * - a file (`{ scopeItem, path }`): the file's parent;
 * - a scope item (`{ scopeItem }`): the item's root;
 * - nothing selected, or a query: the root of the one item in scope, else of
 *   the host's fallback item;
 * - no provider, no root, or a viewer without `hostPaths`: undefined.
 *
 * @experimental
 */
export function subjectDirectory(): string | undefined {
  if (!provider.value || !can('hostPaths')) return undefined
  const selection = useShellSelection().value
  if (selection !== null && !isQuerySelection(selection)) return directoryFor(selection)
  const scope = useActiveScope().value
  const item = scope.length === 1 ? scope[0] : useScopeFallbackItem().value
  return item ? directoryFor({ scopeItem: item.id }) : undefined
}
