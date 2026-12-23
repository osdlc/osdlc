import {
  computed,
  onScopeDispose,
  shallowRef,
  toValue,
  triggerRef,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
} from 'vue'

import { createClaimRegistry } from '../registry.ts'

/** What pages add to palettes while they are mounted. `T` is up to the app: rows, a placeholder, sources. */
export interface PaletteContributions<T> {
  /**
   * Adds `source` under `key`, follows it as it changes, and releases it when the component
   * unmounts or the returned function runs. `null` adds nothing. Outside a component or effect
   * scope, only the returned function releases it.
   */
  contribute: (key: string, source: MaybeRefOrGetter<T | null | undefined>) => () => void
  /** The newest contribution under `key`, for the palette to read. */
  useContribution: (key: MaybeRefOrGetter<string>) => ComputedRef<T | null>
}

/** Creates a registry of contributions. Make one per app, at module level, and share it. */
export function createPaletteContributions<T>(): PaletteContributions<T> {
  const registry = createClaimRegistry<T>()
  const changed = shallowRef(registry)
  registry.subscribe(() => triggerRef(changed))

  return {
    contribute(key, source) {
      const claim = registry.claim(key, toValue(source) ?? null)
      const stop = watch(
        () => toValue(source),
        (value) => claim.set(value ?? null),
      )
      const release = () => {
        stop()
        claim.release()
      }
      onScopeDispose(release, true)
      return release
    },
    useContribution: (key) => computed(() => changed.value.current(toValue(key))),
  }
}
