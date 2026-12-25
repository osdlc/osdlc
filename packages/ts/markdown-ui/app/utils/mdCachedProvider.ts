/**
 * A `MarkdownProvider` that answers the renderer's synchronous questions from
 * a cache filled by async reads. The host supplies only the reads
 * ({@link MdCachedSources}); one host can read a live vault and another a snapshot.
 *
 * The renderer resolves links synchronously while it parses, over reads that
 * answer across a round trip. So `resolveLink` and `assetUrl` answer from the
 * cache or say "not yet", queue the miss, and fire `onInvalidate` when the
 * answer lands; the host redraws on that (`MdSurface` does it itself, an
 * `MdViewer` host bumps `redrawTick`). Misses are batched per note on a
 * microtask, so one render costs one resolve call. A loaded note's own
 * `links` seed the cache, so a transclusion's links can cost nothing more.
 *
 * Resolution is the host's backend, never guessed here: a target it answers
 * `null` for is missing.
 */

import type { LinkResolution, LoadedNote } from '@osdlc/markdown-render'
import { urlScheme } from '@osdlc/markdown-render'
import type { MarkdownProvider } from './mdTypes'

/**
 * Where one target resolved to; `path: null` is a miss.
 *
 * @experimental
 */
export interface MdTargetResolution {
  target: string
  path: string | null
}

/**
 * A loaded note, plus the resolutions of its own links when the read has them.
 *
 * @experimental
 */
export interface MdCachedNote extends LoadedNote {
  links?: MdTargetResolution[]
}

/**
 * The reads a cached provider makes. Paths are the backend's own spelling.
 *
 * @experimental
 */
export interface MdCachedSources {
  /** Resolve targets as written in `from`, in one call. */
  resolveTargets(from: string, targets: string[]): Promise<MdTargetResolution[]>
  /** A note for transclusion, or `null` when it is not a note. */
  readNote(path: string): Promise<MdCachedNote | null>
  /** A renderable URL for an attachment, or `null`. A `blob:` URL is revoked on `dispose()`. */
  assetUrl(path: string): Promise<string | null>
}

/**
 * The provider that {@link createMdCachedProvider} returns: a
 * `MarkdownProvider` for `MdSurface`, with two methods for the host that owns
 * the cache. Call `reset` when notes change, then `redraw()` on the surface,
 * because `reset` does not fire `onInvalidate`. Call `dispose` when you are
 * done with the provider.
 *
 * @experimental
 */
export interface MdCachedProvider extends MarkdownProvider {
  /**
   * Forget resolutions and loaded notes, e.g. after the file changed on
   * disk. Keeps loaded asset URLs; forgets a failed asset fetch so it
   * retries.
   */
  reset(): void
  /** Revoke every asset URL and drop all listeners. */
  dispose(): void
}

const EXTERNAL_SCHEMES = new Set(['http', 'https', 'mailto'])

/**
 * The cache key for a target: one trailing `.md` off, case-folded, as
 * Obsidian matches names. A backend may seed `links[].target` already
 * normalised (a host's may), so the renderer's raw target is normalised the
 * same way to hit.
 */
function normalizeTarget(target: string): string {
  let t = target.trim().replace(/\\/g, '/')
  while (t.startsWith('./')) t = t.slice(2)
  return t.replace(/\.md$/i, '').toLowerCase()
}

/**
 * Make a `MarkdownProvider` for a host whose link lookups are async, such as a
 * backend call. The renderer needs its answers at once, so the provider answers
 * from a cache: a note link is `missing` until its lookup lands, then
 * `onInvalidate` fires and `MdSurface` redraws. The lookups of one render go
 * out together, one `resolveTargets` call per note.
 *
 * `searchNotes` and `searchTags` find no results. For link and tag completion
 * in the editor, spread the provider into an object with your own. Do that
 * once, because `MdSurface` remounts its editor for a new provider object.
 *
 * @experimental
 */
export function createMdCachedProvider(sources: MdCachedSources): MdCachedProvider {
  /** `from \0 normalized target` → path, or `null` for a confirmed miss. */
  let resolved = new Map<string, string | null>()
  /** Keys already sent to the backend, answered or not. */
  let requested = new Set<string>()
  /** Targets waiting for the next flush, by the note they were written in. */
  let pending = new Map<string, Set<string>>()
  let flushScheduled = false
  let notes = new Map<string, Promise<MdCachedNote | null>>()
  /** Path → asset URL; `null` while in flight or after a failure. Each fetches once between resets. */
  const assets = new Map<string, string | null>()
  const inflight = new Set<string>()
  const listeners = new Set<() => void>()
  /** Set by `dispose()`; guards an in-flight `assetUrl()` answer landing after it. */
  let disposed = false

  const notify = () => {
    for (const listener of listeners) listener()
  }
  const key = (from: string, target: string) => `${from}\0${normalizeTarget(target)}`

  function seed(from: string, links: MdTargetResolution[]): void {
    for (const link of links) {
      const k = key(from, link.target)
      if (!resolved.has(k)) resolved.set(k, link.path)
    }
  }

  async function flush(): Promise<void> {
    const batch = pending
    pending = new Map()
    const generation = resolved
    await Promise.all(
      [...batch].map(async ([from, targets]) => {
        const asked = [...targets]
        let answers: MdTargetResolution[] = []
        try {
          answers = await sources.resolveTargets(from, asked)
        } catch {
          // Every asked target falls through to a recorded miss below, so a
          // refusing backend is not asked again on every redraw.
        }
        // A `reset()` while this was in flight started a new generation.
        if (generation !== resolved) return
        for (const target of asked) resolved.set(key(from, target), null)
        for (const answer of answers) resolved.set(key(from, answer.target), answer.path)
      }),
    )
    if (generation === resolved) notify()
  }

  /** The path `target` resolves to; `undefined` while the answer is in flight. */
  function lookup(target: string, from: string): string | null | undefined {
    const k = key(from, target)
    if (resolved.has(k)) return resolved.get(k)
    if (requested.has(k)) return undefined
    requested.add(k)
    let group = pending.get(from)
    if (!group) pending.set(from, (group = new Set()))
    group.add(target)
    if (!flushScheduled) {
      flushScheduled = true
      queueMicrotask(() => {
        flushScheduled = false
        void flush()
      })
    }
    return undefined
  }

  function readNote(path: string): Promise<MdCachedNote | null> {
    let held = notes.get(path)
    if (!held) {
      const generation = notes
      held = sources.readNote(path).then(
        (note) => {
          if (note?.links && generation === notes) seed(path, note.links)
          return note
        },
        () => null,
      )
      notes.set(path, held)
    }
    return held
  }

  function reset(): void {
    resolved = new Map()
    requested = new Set()
    pending = new Map()
    notes = new Map()
    // Failed fetches retry after a reset; in-flight ones stay claimed.
    for (const [path, url] of assets) if (!url && !inflight.has(path)) assets.delete(path)
  }

  return {
    async searchNotes() {
      return []
    },
    async searchTags() {
      return []
    },

    resolveLink(target: string, fromPath?: string): LinkResolution {
      const raw = target.trim()
      const display = raw.split('/').pop() || raw
      const scheme = urlScheme(raw)
      if (scheme && EXTERNAL_SCHEMES.has(scheme)) return { kind: 'external', path: raw, display }
      const path = lookup(raw, fromPath ?? '')
      if (!path) return { kind: 'missing', display }
      return { kind: /\.md$/i.test(path) ? 'note' : 'attachment', path, display }
    },

    assetUrl(target: string, fromPath?: string): string | null {
      const path = lookup(target, fromPath ?? '')
      if (!path) return null
      if (assets.has(path)) return assets.get(path) ?? null
      assets.set(path, null)
      inflight.add(path)
      void sources
        .assetUrl(path)
        .then(
          (url) => {
            if (!url) return
            // Landed after dispose(): nothing will revoke it later.
            if (disposed) return URL.revokeObjectURL(url)
            assets.set(path, url)
            notify()
          },
          () => {},
        )
        .finally(() => inflight.delete(path))
      return null
    },

    async loadNote(path: string): Promise<LoadedNote | null> {
      const note = await readNote(path)
      if (!note) return null
      return {
        body: note.body,
        ...(note.frontmatterYaml ? { frontmatterYaml: note.frontmatterYaml } : {}),
      }
    },

    onInvalidate(cb: () => void) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },

    reset,

    dispose() {
      disposed = true
      for (const url of assets.values()) if (url) URL.revokeObjectURL(url)
      assets.clear()
      listeners.clear()
      reset()
    },
  }
}
