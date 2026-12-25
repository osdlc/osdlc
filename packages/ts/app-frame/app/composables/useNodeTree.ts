/**
 * The frame's binding of `@osdlc/node-tree-vue`'s tree model: same API, with
 * `transport` defaulting to the frame's injected one. Semantics, types and
 * tests live in the package.
 */
import type { MaybeRefOrGetter } from 'vue'
import {
  useNodeTree as packageUseNodeTree,
  type NodeSource,
  type ScopeTarget,
  type UseNodeTree,
} from '@osdlc/node-tree-vue'
import { useTransport, type SettingsTransport } from './useTransport'

export {
  compareKindThenLabel,
  defineNodeSource,
  defineStaticSource,
  entriesFromPaths,
  entriesFromTree,
  nextMarked,
  parentOfPath,
  previousMarked,
  reveal,
  useMarkerRollup,
  type MarkerRollup,
  type MarkerRollupOptions,
  type RevealPane,
  type RevealTarget,
  type NestedNode,
  type StaticEntry,
  type StaticSource,
  type StaticSourceOptions,
  type NodeAddress,
  type NodeCount,
  type NodeListContext,
  type NodePage,
  type NodeSource,
  type TreeNode,
  type TreeRow,
  type TreeRowRole,
  type UseNodeTree,
} from '@osdlc/node-tree-vue'

/**
 * The frame's options: `transport` optional, defaulting to the injected one.
 *
 * @experimental
 */
export interface UseNodeTreeOptions<T> {
  transport?: T
  immediate?: boolean
  sections?: boolean | 'auto' | 'always'
}

/**
 * Build a tree over `source` for every item in `scope`. It is `useNodeTree` of
 * `@osdlc/node-tree-vue`, whose docs describe the result, except that
 * `transport` is optional. It defaults to the host's, from `useTransport`, and
 * is read once, when the tree is created.
 *
 * @experimental
 */
export function useNodeTree<Item extends ScopeTarget = ScopeTarget, T = SettingsTransport>(
  source: NodeSource<Item, T>,
  scope: MaybeRefOrGetter<readonly Item[]>,
  options: UseNodeTreeOptions<T> = {},
): UseNodeTree<Item> {
  return packageUseNodeTree<Item, T>(source, scope, {
    transport: options.transport ?? (useTransport() as unknown as T),
    ...(options.immediate === undefined ? {} : { immediate: options.immediate }),
    ...(options.sections === undefined ? {} : { sections: options.sections }),
  })
}
