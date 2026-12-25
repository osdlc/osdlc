/**
 * Internal: how the protocol reads git's answers. Pure functions, so another
 * implementation of the protocol can be checked against the same cases
 * (`packages/conformance/ref-lease/suite.json`).
 */

import { type PushRefResult } from '@osdlc/typed-git'

/** What a compare-and-swap push did. */
export type PushOutcome = 'ok' | 'cas-failed' | 'git-failed'

/** What a failed fetch means. */
export type FetchFailure = 'ref-not-found' | 'lock-contention' | 'git-failed'

/**
 * The rejections that mean another writer got there first. typed-git reads
 * them from git's reason text (`stale info`, `reference already exists`,
 * `cannot lock ref … but expected …`). Every other rejection (a hook, a ref
 * path clash, anything unrecognised) is a git failure: retrying cannot help.
 */
const LOST_RACE: ReadonlySet<string> = new Set([
  'stale',
  'already-exists',
  'lock-failed',
  'non-fast-forward',
])

/**
 * Classify the result git printed for the pushed ref.
 *
 * `=` (up to date) needs care: git reports it when the authority already holds
 * the sha being pushed, before it checks the lease. That is a success only for
 * a write whose expected sha is the sha it pushes (`keepsSha`). For any other
 * write the ref was not where the caller expected (another writer pushed the
 * same commit, or a create found the ref existing), so it lost.
 */
export function pushOutcome(
  ref: Pick<PushRefResult, 'flag' | 'rejection'>,
  keepsSha: boolean,
): PushOutcome {
  if (ref.flag === '!') return LOST_RACE.has(ref.rejection ?? '') ? 'cas-failed' : 'git-failed'
  if (ref.flag === '=') return keepsSha ? 'ok' : 'cas-failed'
  return 'ok'
}

/** Markers of a fetch that asked for a ref the authority does not have. */
const NOT_FOUND_MARKERS: readonly string[] = [
  "couldn't find remote ref",
  "couldn't find remote",
  'did not match any refs',
  "fatal: couldn't find",
  'no such ref',
]

/**
 * git's messages when another process in the same ref store got to a local
 * ref first: it holds the ref's lock file (`cannot lock ref '<ref>': Unable to
 * create '<path>.lock': File exists.`), or it moved or deleted the ref between
 * this fetch reading it and writing it (for a move, `cannot lock ref '<ref>': is
 * at <B> but expected <A>`). All of them clear on a retry. The first two, and the one
 * {@link refDeleted} looks for, are `cannot lock ref` failures, the only form
 * before git 2.51. Since then git also writes `fetching ref <ref> failed:
 * <reason>`, where `reference already exists` can mean a held lock file. Other
 * failures to update a local ref, such as a directory/file ref clash, are
 * permanent and not retried.
 */
const LOCAL_LOCK_MARKERS: readonly string[] = [
  ".lock': file exists",
  'but expected',
  'failed: incorrect old value provided',
  'failed: reference does not exist',
  'failed: reference already exists',
]

const has = (text: string, markers: readonly string[]) => {
  const low = text.toLowerCase()
  return markers.some((m) => low.includes(m))
}

/**
 * Whether git found a local ref gone when it came to lock it:
 * `cannot lock ref '<ref>': unable to resolve reference '<ref>'`. With a reason
 * after the last quote (`: reference broken`), the ref cannot be read, which a
 * retry does not fix.
 */
const refDeleted = (text: string) =>
  text
    .split('\n')
    .some((line) => line.includes("unable to resolve reference '") && /'\r*$/.test(line))

/**
 * Whether git could not move a new object into the object store:
 * `unable to write file <path>: Permission denied`. On Windows that is another
 * process that has the same object's file open, such as a second fetch of the
 * same commit. A folder this user cannot write fails earlier, with
 * `insufficient permission for adding an object`.
 */
const objectBusy = (text: string) =>
  text
    .split('\n')
    .some(
      (line) =>
        line.includes('unable to write file ') &&
        /objects\/(?:[0-9a-f]{2}|pack)\/[^/]*: Permission denied\r*$/.test(line),
    )

/**
 * Classify the stderr of a failed fetch, run in the C locale. `lock-contention`
 * is another process that got to a local ref or object first (it holds the ref's
 * lock, moved or deleted the ref, or has the object's file open), which clears in
 * milliseconds; the fetch is retried.
 */
export function fetchFailure(stderr: string): FetchFailure {
  if (has(stderr, NOT_FOUND_MARKERS)) return 'ref-not-found'
  if (has(stderr, LOCAL_LOCK_MARKERS) || refDeleted(stderr) || objectBusy(stderr)) {
    return 'lock-contention'
  }
  return 'git-failed'
}
