/**
 * The frame's binding of `@osdlc/node-tree-vue`'s scoped fan-out: same API, with
 * `transport` defaulting to the frame's injected one.
 * Everything else — semantics, types, tests — lives in the package.
 */
import type { MaybeRefOrGetter } from 'vue'
import {
  useScopedRead as packageUseScopedRead,
  type ScopedCommand,
  type ScopeTarget,
  type UseScopedRead,
} from '@osdlc/node-tree-vue'
import { useTransport, type SettingsTransport } from './useTransport'

export {
  defineScopedCommand,
  resolveFanOutStrategy,
  scopeSignature,
  setFanOutPolicy,
  type FanOutPolicy,
  type FanOutStrategy,
  type ScopedCommand,
  type ScopedReadAllContext,
  type ScopedReadContext,
  type ScopedReadFailure,
  type ScopedReadResult,
  type ScopedRow,
  type ScopeTarget,
  type UseScopedRead,
} from '@osdlc/node-tree-vue'

/**
 * The frame's options: `transport` optional, defaulting to the injected one.
 *
 * @experimental
 */
export interface UseScopedReadOptions<T> {
  transport?: T
  immediate?: boolean
}

/**
 * Read `command` across every item in `scope`. It is `useScopedRead` of
 * `@osdlc/node-tree-vue`, whose docs describe the result, with one difference:
 * `transport` is optional and defaults to the host's, from `useTransport`,
 * looked up again on every run.
 *
 * @experimental
 */
export function useScopedRead<Row, Item extends ScopeTarget = ScopeTarget, T = SettingsTransport>(
  command: ScopedCommand<Row, Item, T>,
  scope: MaybeRefOrGetter<readonly Item[]>,
  options: UseScopedReadOptions<T> = {},
): UseScopedRead<Row, Item> {
  return packageUseScopedRead<Row, Item, T>(command, scope, {
    ...options,
    // The package re-reads `options.transport` on every run, so a host that
    // swaps the transport on a live instance is honoured on the next
    // `refresh()`. Copying the value here would pin the first transport.
    get transport(): T {
      return options.transport ?? (useTransport() as unknown as T)
    },
  })
}
