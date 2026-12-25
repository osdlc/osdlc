/**
 * The five ref operations of the protocol. Every write to the authority goes
 * through one of the three compare-and-swaps; every read through one of the
 * two fetches.
 *
 * | Operation | git | Fails with |
 * |---|---|---|
 * | `casCreate` | `push --force-with-lease=<ref>: <new>:<ref>` | `CasFailed` when the ref exists |
 * | `casReplace` | `push --force-with-lease=<ref>:<expected> <new>:<ref>` | `CasFailed` when the ref moved |
 * | `casDelete` | `push --delete --force-with-lease=<ref>:<expected> <ref>` | `CasFailed` when the ref moved |
 * | `fetchRef` | `fetch +<ref>:<ref>`, then read the payload blob | `RefNotFound`, `PayloadUnreadable` |
 * | `fetchNamespace` | `fetch --prune +<prefix>/*:<prefix>/*` | |
 *
 * Every ref and namespace must be a path under `refs/` outside `refs/heads`,
 * `refs/tags` and `refs/remotes`, with no character git allows in no ref name
 * (such as `*`), and every sha a full lowercase object id; anything else throws
 * a `TypeError` before git runs. A fetch force-updates
 * the local copy of the refs it reads (and `fetchNamespace` prunes the ones the
 * authority lacks), so this keeps it away from the caller's own branches.
 *
 * Any other git failure is a `GitFailed`. Pushes go through typed-git's
 * `push`, which reports each ref's rejection as a value and runs git in the C
 * locale; the fetches run in the C locale too.
 *
 * Each call is one attempt. The one retry is local: a fetch that collides with
 * another process on a local ref or object backs off and tries again. Retrying a
 * lost compare-and-swap is the caller's decision, after it has read the ref
 * again.
 */

import { type GitFailure } from '@osdlc/typed-git'

import { fetchFailure, pushOutcome } from './classify.ts'
import { checkLeaseRef, checkSha, isZeroOid } from './refs.ts'
import { CasFailed, PayloadUnreadable, RefNotFound } from './errors.ts'
import {
  C_LOCALE,
  client,
  failureResult,
  gitFailed,
  gitFailedFrom,
  sleepSync,
  type GitOptions,
} from './git.ts'

/** The blob a lease commit holds its payload in, unless a caller names another. */
export const DEFAULT_PAYLOAD_FILE = 'lease.json'

const FETCH_LOCK_ATTEMPTS = 6
const FETCH_LOCK_BACKOFF_MS = 25

/**
 * A local mirror ref that a write left alone, because it was not at the sha the
 * write replaced: another process had moved it, or this repository never had it.
 */
export interface MirrorSkip {
  ref: string
  /** The sha the mirror was expected to hold before the update; all zeros for a create. */
  expectedSha: string
  /** The sha the update would have written; `null` for a delete. */
  newSha: string | null
}

/** Options for a compare-and-swap. */
export interface CasOptions extends GitOptions {
  /**
   * Called when the local mirror of the ref could not be brought to the written
   * state, because it was not at the sha the write replaced: another process
   * had moved it, or this repository never had it. The write itself succeeded.
   * The mirror stays as it is until a fetch of the ref; see {@link casReplace}.
   */
  onMirrorSkip?: (skip: MirrorSkip) => void
}

/**
 * One compare-and-swap: push `newSha` to `ref` (or delete it, when `newSha` is
 * null) only if the authority holds `expectedSha` there (or, when that is null,
 * nothing). On success, move the local mirror to match.
 */
function cas(
  op: 'create' | 'replace' | 'delete',
  authority: string,
  ref: string,
  expectedSha: string | null,
  newSha: string | null,
  opts: CasOptions,
): void {
  const label = `CAS-${op.toUpperCase()}`
  checkLeaseRef(ref, `${label}: ref`)
  if (expectedSha !== null) checkSha(expectedSha, `${label}: expected sha`)
  if (newSha !== null) {
    checkSha(newSha, `${label}: new sha`)
    if (isZeroOid(newSha)) {
      throw new TypeError(`${label}: new sha is all zeros, which names no commit`)
    }
  }
  // git takes an all-zero lease as "must not exist", so on an absent ref a
  // replace would create it and a delete would report a success. No ref is ever
  // at that id: the write has lost.
  if (expectedSha !== null && isZeroOid(expectedSha)) throw new CasFailed({ ref, expectedSha })
  const git = client(opts)
  const pushed = git.try.push(authority, newSha === null ? ref : `${newSha}:${ref}`, {
    forceWithLease: { ref, expect: expectedSha },
    delete: newSha === null,
  })
  // A transport failure (unreachable, auth, bad URL) or a local pre-push hook
  // decline: git printed no result for the ref.
  if (!pushed.ok) {
    throw gitFailedFrom(
      label,
      `git push failed for ${label} on ${JSON.stringify(ref)}`,
      pushed.error,
    )
  }
  const { refs, stderr } = pushed.value
  const result = refs.find((r) => r.dst === ref)
  if (result === undefined) {
    throw gitFailed(label, `git push reported no result for ${JSON.stringify(ref)}`, {
      exitCode: 1,
      stderr,
    })
  }
  const reason = [result.rawReason, result.detail].filter(Boolean).join('; ')
  switch (pushOutcome(result, expectedSha !== null && expectedSha === newSha)) {
    case 'cas-failed': {
      const upToDate = result.flag === '='
      const detail = upToDate
        ? expectedSha === null
          ? `ref already exists at authority with the same sha ${JSON.stringify(newSha)}`
          : `ref is already at ${JSON.stringify(newSha)}, not at expected_sha=${JSON.stringify(expectedSha)}`
        : expectedSha === null
          ? `ref already exists at authority (${reason})`
          : `expected_sha=${JSON.stringify(expectedSha)} (${reason})`
      throw new CasFailed({
        ref,
        expectedSha,
        actualSha: upToDate ? newSha : null,
        message: `${label} failed on ref ${JSON.stringify(ref)}: ${detail}`,
      })
    }
    case 'git-failed':
      throw gitFailed(
        label,
        `git push failed for ${label} on ${JSON.stringify(ref)}: ${result.rejection} (${reason})`,
        { exitCode: 1, stderr },
      )
    case 'ok':
      syncLocalMirror(git, ref, expectedSha, newSha, opts)
  }
}

/**
 * Bring this repository's local mirror of `ref` from `oldSha` (`null` for a
 * create) to what the authority now holds, so a reader of local refs sees the
 * write without a fetch. `newSha: null` removes the mirror.
 *
 * The update is guarded: it applies only while the mirror still holds `oldSha`
 * (for a create, while it does not exist). Worktrees share one ref store, so
 * another process may have moved the mirror between this write landing at the
 * authority and this call. The guard leaves that newer value alone instead of
 * rewinding it. A skipped mirror stays as it is until a fetch of the ref
 * (`fetchRef`, `fetchNamespace`) brings it to the authority's value: later
 * writes are guarded the same way and skip it too. A failed update never fails
 * the write, which has already succeeded: it is reported to `onMirrorSkip`,
 * unless the mirror is already where the write would have put it.
 */
function syncLocalMirror(
  git: ReturnType<typeof client>,
  ref: string,
  oldSha: string | null,
  newSha: string | null,
  opts: CasOptions,
): void {
  if (newSha === null) {
    // A delete always has the sha it expected.
    const expected = oldSha as string
    if (!git.try.deleteRef(ref, { expected }).ok && !mirrorIsAt(git, ref, null)) {
      opts.onMirrorSkip?.({ ref, expectedSha: expected, newSha })
    }
    return
  }
  // `oldSha: null` is "must not exist"; the skip reports it as the zero oid.
  if (!git.try.updateRef(ref, newSha, { oldSha }).ok && !mirrorIsAt(git, ref, newSha)) {
    opts.onMirrorSkip?.({ ref, expectedSha: oldSha ?? '0'.repeat(newSha.length), newSha })
  }
}

/** Whether the local mirror of `ref` is at `sha` (`null`: absent). */
function mirrorIsAt(git: ReturnType<typeof client>, ref: string, sha: string | null): boolean {
  const now = git.try.resolveRef(ref)
  return now.ok && now.value === sha
}

/**
 * Create `ref` at the authority, pointing at `newSha`, only if the ref does not
 * exist there. The commit must exist in the local repository; the push sends it.
 *
 * @param authority A git remote name or URL: the one store every participant
 *   agrees is the truth.
 * @throws CasFailed when the ref already exists, at any sha.
 * @throws GitFailed for any other git failure.
 * @throws TypeError for a ref outside your own namespace, or a sha that is all zeros or not a full
 *   object id.
 */
export function casCreate(
  authority: string,
  ref: string,
  newSha: string,
  opts: CasOptions = {},
): void {
  cas('create', authority, ref, null, newSha, opts)
}

/**
 * Move `ref` at the authority from `expectedSha` to `newSha`, only if it still
 * points at `expectedSha`. `newSha` is usually a commit whose parent is
 * `expectedSha` (see `buildLeaseCommit`), so the ref's log is the lease's
 * history, but the protocol does not require it.
 *
 * On success the local mirror of the ref moves too, unless it was not at
 * `expectedSha` (another process moved it, or this repository never had it);
 * then `opts.onMirrorSkip` is told, and the mirror stays as it is until a fetch
 * of the ref.
 *
 * @throws CasFailed when the ref is not at `expectedSha`, or is gone. An `expectedSha` of all zeros
 *   always loses: no ref is ever at it.
 * @throws GitFailed for any other git failure.
 * @throws TypeError for a ref outside your own namespace, a sha that is not a full object id, or a
 *   `newSha` of all zeros.
 */
export function casReplace(
  authority: string,
  ref: string,
  expectedSha: string,
  newSha: string,
  opts: CasOptions = {},
): void {
  cas('replace', authority, ref, expectedSha, newSha, opts)
}

/**
 * Delete `ref` at the authority, only if it still points at `expectedSha`.
 *
 * @throws CasFailed when the ref is not at `expectedSha`, or is already gone. An `expectedSha` of
 *   all zeros always loses: no ref is ever at it.
 * @throws GitFailed for any other git failure.
 * @throws TypeError for a ref outside your own namespace, or a sha that is not a full object id.
 */
export function casDelete(
  authority: string,
  ref: string,
  expectedSha: string,
  opts: CasOptions = {},
): void {
  cas('delete', authority, ref, expectedSha, null, opts)
}

/**
 * Run a fetch that force-updates local refs, retrying while another process
 * gets to one of them first. Two concurrent fetches of one ref collide on its
 * `.lock` file, or one finds that the other moved or deleted the ref, and the
 * loser fails. On Windows two that write the same object can collide on its
 * file too. Each is held for milliseconds, so a short bounded backoff clears
 * it; the compare-and-swap, not git's lock, then decides who wins. Any
 * other failure, or contention that outlasts the attempts, is returned to the
 * caller.
 */
function fetchWithLockRetry<R extends { ok: true } | { ok: false; error: GitFailure }>(
  run: () => R,
): R {
  let out = run()
  for (let attempt = 1; attempt < FETCH_LOCK_ATTEMPTS; attempt++) {
    if (out.ok) return out
    if (fetchFailure(failureResult(out.error).stderr) !== 'lock-contention') return out
    sleepSync(FETCH_LOCK_BACKOFF_MS * attempt)
    out = run()
  }
  return out
}

/** A ref read from the authority: the commit it points at and the payload in it. */
export interface FetchedRef<T = unknown> {
  sha: string
  payload: T
}

/** Options for {@link fetchRef}. */
export interface FetchRefOptions<T> extends GitOptions {
  /** The blob in the lease commit that holds the payload. Default `lease.json`. */
  payloadFile?: string
  /**
   * Turns the parsed JSON into the caller's payload type, for example a schema's
   * `parse`. Whatever it throws propagates unchanged. Without it the payload is
   * the parsed JSON, typed `unknown`.
   */
  decode?: (value: unknown) => T
}

/**
 * Internal: the text of `payloadFile` in the commit `sha`, or `null` when that
 * commit has no such file.
 *
 * git exits 128 both for a missing file and for a read that failed, so a miss
 * counts only once every tree on the way to the file is known to be readable: a
 * lease read as having no payload may be taken over, and a failed read says
 * nothing about the lease.
 *
 * @throws GitFailed when git cannot read it.
 */
export function readPayloadFile(
  git: ReturnType<typeof client>,
  op: string,
  sha: string,
  payloadFile: string,
): string | null {
  const what = `git failed reading ${payloadFile} at ${JSON.stringify(sha)}`
  const shown = git.try.showAtRev(sha, payloadFile)
  if (!shown.ok) throw gitFailedFrom(op, what, shown.error)
  if (shown.value !== null) return shown.value
  const resolve = (rev: string): string | null => {
    const found = git.try.resolveRef(rev)
    if (!found.ok) throw gitFailedFrom(op, what, found.error)
    return found.value
  }
  // The trees first, then the file: a tree that was unreadable only for a moment must not leave
  // behind a lookup that failed on it.
  if (isMissing(resolve, sha, payloadFile) && resolve(`${sha}:${payloadFile}`) === null) return null
  // The file is there, or a tree on the way cannot be read: read again, for the text or git's error.
  const again = git.try.showAtRevChecked(sha, payloadFile)
  if (!again.ok) throw gitFailedFrom(op, what, again.error)
  return again.value
}

/**
 * Whether a failed lookup of `path` in `rev` would mean that it is absent.
 * `false` when an object on the way is damaged or gone: a lookup fails then too.
 */
function isMissing(resolve: (rev: string) => string | null, rev: string, path: string): boolean {
  let tree = resolve(`${rev}^{tree}`)
  // A blob holds no files: the ref points at one, or the path runs through one.
  if (tree === null) return resolve(`${rev}^{blob}`) !== null
  for (const dir of path.split('/').slice(0, -1)) {
    const entry = resolve(`${tree}:${dir}`)
    if (entry === null) return true
    tree = resolve(`${entry}^{tree}`)
    if (tree === null) return resolve(`${entry}^{blob}`) !== null
  }
  return true
}

/**
 * Fetch `ref` from the authority into the local repository (`+<ref>:<ref>`) and
 * read the payload from the commit it points at. No tags are fetched with it.
 *
 * @throws RefNotFound when the authority has no such ref.
 * @throws PayloadUnreadable when the commit has no payload file or it is not JSON.
 * @throws GitFailed for any other git failure.
 * @throws TypeError for a ref outside your own namespace.
 */
export function fetchRef<T = unknown>(
  authority: string,
  ref: string,
  opts: FetchRefOptions<T> = {},
): FetchedRef<T> {
  checkLeaseRef(ref, 'FETCH-REF: ref')
  const git = client(opts)
  const payloadFile = opts.payloadFile ?? DEFAULT_PAYLOAD_FILE
  const fetched = fetchWithLockRetry(() =>
    git.try.fetch(authority, `+${ref}:${ref}`, {
      noTags: true,
      noWriteFetchHead: true,
      ...C_LOCALE,
    }),
  )
  if (!fetched.ok) {
    if (fetchFailure(failureResult(fetched.error).stderr) === 'ref-not-found') {
      throw new RefNotFound({ ref })
    }
    throw gitFailedFrom(
      'FETCH-REF',
      `git fetch failed for FETCH-REF on ${JSON.stringify(ref)}`,
      fetched.error,
    )
  }
  const rev = git.try.resolveRef(ref)
  if (!rev.ok) {
    throw gitFailedFrom(
      'FETCH-REF',
      `git rev-parse failed for FETCH-REF on ${JSON.stringify(ref)}`,
      rev.error,
    )
  }
  // The fetch succeeded but left no local ref: treat it as not found.
  if (rev.value === null) throw new RefNotFound({ ref })
  const sha = rev.value
  const text = readPayloadFile(git, 'FETCH-REF', sha, payloadFile)
  if (text === null) {
    throw new PayloadUnreadable({
      ref,
      sha,
      message: `no ${payloadFile} in ${JSON.stringify(sha)}, which ${JSON.stringify(ref)} points at`,
    })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (exc) {
    throw new PayloadUnreadable({
      ref,
      sha,
      message:
        `${payloadFile} at ${JSON.stringify(ref)}/${JSON.stringify(sha)} is not valid JSON: ` +
        (exc as Error).message,
      cause: exc,
    })
  }
  return { sha, payload: opts.decode ? opts.decode(parsed) : (parsed as T) }
}

/**
 * Fetch every ref under `prefix` from the authority (`+<prefix>/*:<prefix>/*`,
 * pruning local refs under it that the authority no longer has) and list them.
 * A prefix with no refs gives `{}`. Only refs strictly under the prefix are
 * listed, never a ref at the prefix itself. No tags are fetched with them.
 *
 * @param prefix A ref path such as `refs/locks`; a trailing `/` is ignored.
 * @returns Each ref under the prefix, mapped to the sha it points at.
 * @throws GitFailed when git fails.
 * @throws TypeError for a prefix outside your own namespace.
 */
export function fetchNamespace(
  authority: string,
  prefix: string,
  opts: GitOptions = {},
): Record<string, string> {
  const base = prefix.replace(/\/+$/, '')
  checkLeaseRef(base, 'FETCH-NAMESPACE: prefix')
  const git = client(opts)
  const fetched = fetchWithLockRetry(() =>
    git.try.fetch(authority, `+${base}/*:${base}/*`, {
      prune: true,
      noTags: true,
      noWriteFetchHead: true,
      ...C_LOCALE,
    }),
  )
  if (!fetched.ok) {
    throw gitFailedFrom(
      'FETCH-NAMESPACE',
      `git fetch failed for FETCH-NAMESPACE on prefix ${JSON.stringify(base)}`,
      fetched.error,
    )
  }
  const listing = git.try.refs(base)
  if (!listing.ok) {
    throw gitFailedFrom(
      'FETCH-NAMESPACE',
      `git for-each-ref failed on prefix ${JSON.stringify(base)}`,
      listing.error,
    )
  }
  const result: Record<string, string> = {}
  for (const { ref, sha } of listing.value) {
    if (ref.startsWith(`${base}/`) && sha !== '') result[ref] = sha
  }
  return result
}
