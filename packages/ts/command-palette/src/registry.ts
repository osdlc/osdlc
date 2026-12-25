/** One caller's entry in a {@link ClaimRegistry}. */
export interface Claim<T> {
  /** Replaces the value. `null` keeps the place in the stack but claims nothing. */
  set: (value: T | null) => void
  /** Drops the entry for good. A later `set` does nothing. */
  release: () => void
}

/**
 * A stack of claims per string key. A page claims what it adds to the palette while it is
 * shown; the palette reads the newest claim, and gets the one below back when it is released.
 */
export interface ClaimRegistry<T> {
  claim: (key: string, value: T | null) => Claim<T>
  /** The newest claim under `key` that is not `null`. */
  current: (key: string) => T | null
  /** Calls `listener` after every change. Returns the function that stops it. */
  subscribe: (listener: () => void) => () => void
  /** Releases every claim under every key. Listeners stay. */
  clear: () => void
}

/** An empty registry. The key is usually one palette, such as a window id. */
export function createClaimRegistry<T>(): ClaimRegistry<T> {
  interface Entry {
    value: T | null
  }
  const stacks = new Map<string, Entry[]>()
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of listeners) listener()
  }

  return {
    claim(key, value) {
      const entry: Entry = { value }
      const stack = stacks.get(key) ?? []
      stacks.set(key, stack)
      stack.push(entry)
      notify()
      return {
        set(next) {
          if (!stack.includes(entry) || entry.value === next) return
          entry.value = next
          notify()
        },
        release() {
          const at = stack.indexOf(entry)
          if (at === -1) return
          stack.splice(at, 1)
          if (stack.length === 0) stacks.delete(key)
          notify()
        },
      }
    },
    current: (key) => stacks.get(key)?.findLast((entry) => entry.value !== null)?.value ?? null,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    clear() {
      for (const stack of stacks.values()) stack.length = 0
      stacks.clear()
      notify()
    },
  }
}
