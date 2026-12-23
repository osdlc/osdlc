/**
 * Builds a `ProviderContext`: memoized `files()`, `readText()` and
 * `readJson()` over one root, shared by detection and the runners so a file
 * is listed and read once per call. `exists()` is not memoized.
 */

import { withDefaults, type AsyncCommandRunner } from '@osdlc/command-seam'

import type { ProviderContext } from './contract.ts'
import type { Lister } from './discovery.ts'
import type { DiscoveryMode } from './model.ts'
import { readBounded, resolveInside } from './read.ts'

/** The listing and file caches behind one context, for one detect or one collect. */
export interface ContextState {
  lister: Lister
  textCache: Map<string, Promise<string | null>>
  jsonCache: Map<string, Promise<unknown>>
}

/**
 * The timeout of a probe whose runner declares none, and of every subprocess
 * detection starts: 60 s.
 */
export const DEFAULT_PROBE_TIMEOUT_MS = 60_000

/** The timeout of each discovery git call: 30 s. */
export const GIT_TIMEOUT_MS = 30_000

/**
 * `makeRunner` with `signal`, `timeoutMs` and `killTree: true` bound to every
 * call. A call's own option replaces the bound one.
 *
 * `killTree` makes a timeout or an abort kill the processes the child started
 * too (moon, gradle and sbt fork): the process group on POSIX, `taskkill /t`
 * on Windows. On POSIX the child leads its own group, so it no longer gets the
 * terminal's Ctrl-C. A host stops it by aborting `signal` on `SIGINT`, or by
 * calling command-seam's `installGroupSignalForwarding` once.
 */
export function boundRunners(
  makeRunner: (binary: string) => AsyncCommandRunner,
  signal: AbortSignal,
  timeoutMs: number,
): (binary: string) => AsyncCommandRunner {
  return (binary) => withDefaults(makeRunner(binary), { signal, timeoutMs, killTree: true })
}

/**
 * The runner a context hands out when execution is not allowed. Every call
 * fails the way a missing binary does, so a parse runner that asks its tool
 * anyway runs nothing.
 */
function refusedRunner(binary: string): AsyncCommandRunner {
  return {
    binary,
    run: () =>
      Promise.resolve({
        exitCode: 1,
        stdout: '',
        stderr: '',
        neverExited: true,
        reason: 'spawn',
        error: `${binary} was not run: execution is not allowed for this repository`,
      }),
  }
}

export function createContextState(lister: Lister): ContextState {
  return { lister, textCache: new Map(), jsonCache: new Map() }
}

export function createContext(args: {
  absRoot: string
  allowExec: boolean
  makeRunner: (binary: string) => AsyncCommandRunner
  which: (binary: string) => string | null
  signal: AbortSignal
  discovery: DiscoveryMode
  state: ContextState
}): ProviderContext {
  const { absRoot, allowExec, makeRunner, which, signal, discovery, state } = args

  const readText = (relPath: string): Promise<string | null> => {
    let hit = state.textCache.get(relPath)
    if (hit === undefined) {
      hit = readBounded(absRoot, relPath).then((read) => ('text' in read ? read.text : null))
      state.textCache.set(relPath, hit)
    }
    return hit
  }

  const readJson = (relPath: string): Promise<unknown> => {
    let hit = state.jsonCache.get(relPath)
    if (hit === undefined) {
      hit = readText(relPath).then((text) => (text === null ? null : safeParse(text)))
      state.jsonCache.set(relPath, hit)
    }
    return hit
  }

  return {
    root: absRoot,
    runner: allowExec ? makeRunner : refusedRunner,
    files: state.lister,
    readJson,
    readText,
    exists: async (relPath) => 'real' in (await resolveInside(absRoot, relPath)),
    which,
    allowExec,
    discovery,
    signal,
  }
}

/**
 * Returns `null` rather than throwing: a malformed file is a diagnostic, not a
 * crash. A leading BOM is dropped, since `JSON.parse` rejects one.
 */
function safeParse(text: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}
