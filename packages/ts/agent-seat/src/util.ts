/**
 * Small private helpers the hosts share. Nothing here is exported from the
 * package entry.
 */

import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'

import { ran, type CommandResult } from '@osdlc/command-seam'
import { which as whichOn } from '@osdlc/detect-harness/which'
import { atomicWrite } from '@osdlc/etag-write'
import { nodeGuard } from '@osdlc/path-guard/node'

import type { SendReceipt } from './contract.ts'

/** The parsed JSON in `path`, or null when it is missing, unreadable or not JSON. */
export function readJsonOrNull(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    return null
  }
}

/** Write `data` as JSON to `path` atomically (temp file, fsync, rename). */
export function writeJsonAtomic(path: string, data: unknown): void {
  atomicWrite(path, JSON.stringify(data, null, 2))
}

/** Create `dir` and its parents; an existing directory is fine. */
export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true })
}

/** Block the thread for `ms` milliseconds. For sync code that backs off between polls. */
export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * True when `pid` names a running process. Signal 0 delivers nothing; it only
 * asks the OS whether the process exists. `EPERM` means it exists but belongs
 * to another user, so it is alive. Pids are recycled, so a reused pid reads as
 * alive. Zero and a negative number name process groups, not a process.
 */
export function pidAlive(pid: number): boolean {
  if (pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * The folder a command that is about no folder runs in: the temp directory, or `/` when that is
 * not a folder this process can enter, where no command would start.
 */
export function tempCwd(): string {
  const dir = tmpdir()
  if (process.platform === 'win32') return dir
  try {
    accessSync(dir, constants.X_OK)
    return statSync(dir).isDirectory() ? dir : '/'
  } catch {
    return '/'
  }
}

/**
 * The receipt of a command that delivers text and confirms nothing: sent when it succeeded,
 * `uncertain` when it was {@link cutShort} (the text may have gone by then), else refused.
 */
export function delivery(res: CommandResult): SendReceipt {
  if (cutShort(res)) return { accepted: true, ack: false, uncertain: true }
  return { accepted: ran(res), ack: false }
}

/**
 * Whether the command was stopped before it exited: at its time limit, by an abort or another
 * signal, or at the output cap. A command that could not start was not; a runner that gives no
 * `reason` for a run that never exited is taken to have started it.
 */
export function cutShort(res: CommandResult): boolean {
  return (res.neverExited === true || res.reason !== undefined) && res.reason !== 'spawn'
}

/**
 * A folder to run a command in when the command does not care which: this process's own, or the
 * temp directory once that folder was removed. `process.cwd()` then throws, or gives the removed
 * folder when Node had read it before, and no command starts there.
 */
export function anyCwd(): string {
  try {
    const cwd = process.cwd()
    if (existsSync(cwd)) return cwd
  } catch {
    // Removed.
  }
  return tempCwd()
}

/** `bin`'s path on `PATH` (PATHEXT-aware on Windows), or null. */
export function which(bin: string): string | null {
  // The default for the last argument is `process.cwd()`, which throws once that folder was removed.
  return whichOn(bin, process.env, process.platform, anyCwd())
}

/**
 * True when this module runs inside a `bun build --compile` standalone binary,
 * read from a module URL (pass `import.meta.url`).
 */
export function isCompiledBinary(metaUrl: string): boolean {
  return metaUrl.startsWith('file:///$bunfs/') || /^file:\/\/\/[A-Za-z]:\/~BUN\//.test(metaUrl)
}

/** The first `hexChars` lowercase hex digits of the sha256 of `text`. */
export function shortHash(text: string, hexChars: number): string {
  return createHash('sha256').update(text).digest('hex').slice(0, hexChars)
}

/** `text` with anything outside `[A-Za-z0-9_-]` rewritten to `_`. */
export function safeName(text: string): string {
  return text.replace(/[^A-Za-z0-9_-]/g, '_')
}

/** `text` on one line: each run of control characters becomes a space, and spaces at the ends go. */
export function oneLine(text: string): string {
  return text.replace(/\p{Cc}+/gu, ' ').replace(/^ +| +$/g, '')
}

/**
 * A collision-free stand-in for a session id where the id itself cannot go (a tmux session
 * name, a title tag, a file name): the id's first 12 characters through {@link safeName}, for a
 * person to read, then `-` and the first `hashChars` hex digits of the sha256 of the whole id.
 * The hash keeps apart ids that share a prefix, differ only in a rewritten character, or differ
 * only in case.
 */
export function sessionIdSlug(sessionId: string, hashChars = 8): string {
  return `${safeName(sessionId.slice(0, 12))}-${shortHash(sessionId, hashChars)}`
}

/** `p` made absolute against the cwd, or as given when that folder was removed and `p` needs it. */
function absolute(p: string): string {
  if (isAbsolute(p) && process.platform !== 'win32') return p
  try {
    return resolve(p)
  } catch {
    return p
  }
}

/**
 * The real path of `p`: symlinks in the part that exists resolved, the rest re-attached. `p` made
 * absolute and otherwise as given when it is or leads to a path too long for the operating system.
 * A relative `p` stays as given when this process's own folder was removed.
 */
export function realResolve(p: string): string {
  const abs = absolute(p)
  try {
    return nodeGuard.realPath(abs)
  } catch {
    return abs
  }
}

/** Whether `a` and `b` are one place once symlinks are resolved (`/tmp` and `/private/tmp` on macOS). */
export function samePath(a: string, b: string): boolean {
  return a === b || realResolve(a) === realResolve(b)
}

/**
 * Whether `child` is `parent` or inside it, comparing real paths. False when either is relative
 * and this process's own folder was removed.
 */
export function isWithin(child: string, parent: string): boolean {
  try {
    return nodeGuard.contains(absolute(parent), absolute(child))
  } catch {
    return false
  }
}
