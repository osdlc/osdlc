import type { ChordOs } from './chord.ts'

/** Where the application runs. A browser keeps some chords for itself, such as ⌘W. */
export type ChordRuntime = 'desktop' | 'web'

/** A chord per operating system. `default` covers each one not named. */
export interface OsChords {
  default?: string | undefined
  mac?: string | undefined
  windows?: string | undefined
  linux?: string | undefined
}

/** A chord per operating system, which a runtime can override. */
export interface ChordMap extends OsChords {
  desktop?: string | OsChords | undefined
  web?: string | OsChords | undefined
}

/** One chord for everywhere, or a map of them. */
export type ChordSpec = string | ChordMap

/** What {@link resolveChord} chooses by. */
export interface ChordEnv {
  os: ChordOs
  /** Omitted: the `desktop` and `web` entries are not read. */
  runtime?: ChordRuntime | undefined
}

/**
 * The chord to use in one environment, or `undefined` when there is none. The most specific entry
 * wins: `<runtime>.<os>`, then `<runtime>`, then `<os>`, then `default`.
 */
export function resolveChord(spec: ChordSpec | undefined, env: ChordEnv): string | undefined {
  if (spec === undefined || typeof spec === 'string') return spec
  const runtime = env.runtime && spec[env.runtime]
  if (typeof runtime === 'string') return runtime
  return runtime?.[env.os] ?? runtime?.default ?? spec[env.os] ?? spec.default
}
