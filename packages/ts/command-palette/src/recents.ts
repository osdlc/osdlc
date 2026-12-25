/** Where recents are kept. `localStorage` fits. */
export interface RecentsStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

/** Options of {@link createRecents}. */
export interface RecentsOptions {
  storage: RecentsStorage
  /** The storage key. Put the user's id in it when several people share a browser. */
  storageKey: string
  /** How many ids are kept. Default 8. */
  max?: number
}

/**
 * The ids a person chose last, newest first. Only ids are stored, so look each one up again
 * before showing it: a row may have been renamed or deleted, or may no longer be theirs to see.
 */
export interface Recents {
  list: () => string[]
  /** Moves `id` to the front. */
  remember: (id: string) => void
  /** Drops the ids that `keep` rejects. */
  prune: (keep: (id: string) => boolean) => void
}

/** Recents over a storage. Storage that is full, blocked or holds something else never throws. */
export function createRecents({ storage, storageKey, max = 8 }: RecentsOptions): Recents {
  function list(): string[] {
    try {
      const stored: unknown = JSON.parse(storage.getItem(storageKey) ?? '[]')
      if (!Array.isArray(stored)) return []
      return stored.filter((id): id is string => typeof id === 'string').slice(0, max)
    } catch {
      return []
    }
  }
  function save(ids: readonly string[]): void {
    try {
      storage.setItem(storageKey, JSON.stringify(ids.slice(0, max)))
    } catch {
      // Recents are a convenience: losing them must not stop the command that was chosen.
    }
  }
  return {
    list,
    remember: (id) => save([id, ...list().filter((other) => other !== id)]),
    prune: (keep) => save(list().filter(keep)),
  }
}
