/**
 * Patch equivalence: a third way to tell that a branch landed.
 *
 * A merge commit makes the branch tip reachable from the default branch, and a
 * merged pull request at the tip says so too. A rebase merge, a cherry-pick
 * and a squash merge do neither: the work is on the default branch under other
 * commit ids. `git cherry` compares commits by patch id, which ignores the id,
 * the message and the dates, so it can say "this commit's change is already
 * there".
 *
 * A patch id is a heuristic, not proof. It reads only the changed lines, so an
 * indentation-only change, a one-line edit that the landed ref also made
 * independently, or a commit that landed and was later reverted can all look
 * the same as work that landed. A patch-equivalent verdict therefore stands
 * on its own only when a second, independent check agrees: merging the branch
 * into the landed ref (`git merge-tree`) must change nothing, which shows the
 * branch's content is already there. Without that, the verdict still names the
 * check that passed, but `confirmed` is false and callers keep requiring the
 * `abandon-unmerged` authorization.
 *
 * This code decides what gets deleted, so every doubt answers "not landed" or
 * "not confirmed". A git call that fails, output that cannot be read, a
 * shallow clone, a missing merge base, a commit that is not on the landed ref
 * and a patch that is empty all end the same way: no evidence.
 *
 * When no patch check passes, a weaker check compares commit subjects, authors
 * and author dates ({@link subjectsLanded}); a full match never drops
 * `abandon-unmerged`.
 */

import {
  UnsupportedRequest,
  type Git,
  type GitSyncCallOptions,
  type TreeEntry,
} from '@osdlc/typed-git'

import type { LandingEvidence, PRInfo, PrEvidenceGap, SubjectsLanded } from './types.ts'

/** Where a tip is judged: the repository's root, and the ref its work must be on, whole (`refs/remotes/origin/main`). */
export interface Onto {
  root: string
  ref: string
}

/** Which check showed that the work is on the landed ref. */
export type LandingCheck =
  /** Every commit on the branch has a patch-equivalent commit on the landed ref (rebase merge, cherry-pick). */
  | 'per-commit'
  /** The branch's combined change equals one commit on the landed ref (squash merge). */
  | 'squashed'
  /** A merged PR's head passes `squashed`, and every commit after it passes `per-commit`. */
  | 'head-moved'

/** The outcome of {@link assessLanding}. */
export type Landing =
  | {
      check: LandingCheck
      /**
       * True when `git merge-tree` of the landed ref and the tip gives exactly
       * the landed ref's tree: the branch's content is already there. False
       * when the merge changes something, conflicts, cannot run (git older
       * than 2.38) or fails. Only a confirmed verdict drops `abandon-unmerged`.
       */
      confirmed: boolean
    }
  | {
      check: null
      /**
       * Commits that have no patch-equivalent on the landed ref, as `<short sha> <subject>`.
       * Filled only when the branch is partly on the landed ref, so a plain
       * diverged branch does not list every commit it has.
       */
      unmatched: string[]
      /** The subject check ({@link subjectsLanded}), absent when it had nothing to compare or could not run. */
      subjects?: SubjectsLanded
    }

/** Cap on {@link Landing} `unmatched`. */
const UNMATCHED_SHOWN = 10

/**
 * `git replace` refs make git read one object as another, so a replaced commit
 * could fake a merge base, a commit list or a patch. Every call of the check
 * ignores them.
 */
const NO_REPLACE: Record<string, string> = { GIT_NO_REPLACE_OBJECTS: '1' }

/** Call options of every git call the check makes. */
const CALL: GitSyncCallOptions = { env: NO_REPLACE }

/**
 * The identity of the throwaway commit the squashed check builds. Fixed, so
 * the check needs no git identity to be configured, and the commit holds
 * nothing that depends on who runs it.
 */
const PROBE_ENV: Record<string, string> = {
  ...NO_REPLACE,
  GIT_AUTHOR_NAME: 'repo-cleaner',
  GIT_AUTHOR_EMAIL: 'repo-cleaner@localhost',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00+0000',
  GIT_COMMITTER_NAME: 'repo-cleaner',
  GIT_COMMITTER_EMAIL: 'repo-cleaner@localhost',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00+0000',
}

/** Result of one pass over a range: whether all of it matched, and the rest. */
interface RangeVerdict {
  all: boolean
  matched: number
  unmatched: string[]
}

/**
 * Compare every commit in `base..tip` with `landed` by patch id.
 *
 * `git cherry` leaves merge commits out, and `git log --name-status` shows no
 * diff for them, so every merge commit in the range counts as unmatched, a
 * plain merge of the default branch included. The range is listed separately
 * and must be the same set of commits that `cherry` reported. A branch with a
 * merge commit therefore never passes `per-commit`; the `squashed` check, which
 * looks at the combined change, is the one that can still pass. An empty range
 * is not a match: there is nothing to compare, and ancestry already covers it.
 */
function compareRange(at: Git, landed: string, tip: string, base: string | null): RangeVerdict {
  const range = base === null ? `${landed}..${tip}` : `${base}..${tip}`
  const listed = at.logLines({ range, format: '%H', ...CALL })
  const changing = commitsWithChanges(at, range)
  const wanted = new Set(listed)
  const seen = new Map<string, boolean>()
  for (const entry of at.cherry(landed, tip, CALL)) {
    if (wanted.has(entry.sha)) seen.set(entry.sha, entry.equivalent)
  }
  // `git cherry` calls two empty commits equivalent, so an empty commit proves
  // nothing and never counts.
  const unmatched = listed.filter((sha) => seen.get(sha) !== true || !changing.has(sha))
  const matched = listed.filter((sha) => seen.get(sha) === true && changing.has(sha)).length
  return { all: listed.length > 0 && unmatched.length === 0, matched, unmatched }
}

/** The commits in `range` whose own change touches at least one path. Merge commits show no diff and are never listed. */
function commitsWithChanges(at: Git, range: string): Set<string> {
  const marker = '\x1e'
  const out = at.log({ range, format: 'format:%x1e%H', nameStatus: true, ...CALL })
  const changing = new Set<string>()
  for (const record of out.split(marker)) {
    const [sha, ...rest] = record.split('\n')
    if (sha !== undefined && /^[0-9a-f]{40,64}$/.test(sha) && rest.some((l) => l.trim() !== '')) {
      changing.add(sha)
    }
  }
  return changing
}

/**
 * True when the combined change from the merge base to `commitish` equals the
 * patch of one commit on `landed`.
 *
 * A commit with `commitish`'s tree on the merge base is built without moving
 * any ref, and `git cherry` compares it with the landed commits. The patch
 * must not be empty: an empty change has no patch id, and a tree equal to the
 * merge base's is refused before the question is asked.
 *
 * Any one landed commit with the same net patch is enough, not necessarily a
 * commit that came from this branch. That is why a `squashed` verdict is
 * only a hint until {@link contentConfirmed} agrees.
 */
function squashedMatches(at: Git, landed: string, commitish: string): boolean {
  const base = at.mergeBase(landed, commitish, CALL)
  if (base === null) return false
  const tree = at.resolveRef(`${commitish}^{tree}`, CALL)
  const baseTree = at.resolveRef(`${base}^{tree}`, CALL)
  if (tree === null || baseTree === null || tree === baseTree) return false
  const probe = at.commitTree(
    tree,
    { parents: [base], message: 'repo-cleaner: patch equivalence probe' },
    { env: PROBE_ENV },
  )
  const entries = at.cherry(landed, probe, CALL)
  return entries.length === 1 && entries[0]!.sha === probe && entries[0]!.equivalent
}

/** `<short sha> <subject>` for each of `shas` found in `base..tip`, capped. */
function describeCommits(at: Git, range: string, shas: string[]): string[] {
  const wanted = new Set(shas)
  return at
    .logLines({ range, format: '%H %h %s', ...CALL })
    .map((line) => line.split(' '))
    .filter(([sha]) => sha !== undefined && wanted.has(sha))
    .map((parts) => parts.slice(1).join(' ').trim())
    .slice(0, UNMATCHED_SHOWN)
}

/** What {@link assessLanding} may leave out. */
export interface LandingOptions {
  /**
   * False skips the read of the files behind a full subject match, for a row
   * whose verdict does not use it: `changesPresent` is then not set.
   */
  subjectContent?: boolean
}

/** The check that passed, with `confirmed` not yet decided. */
type Verdict = { check: LandingCheck } | Extract<Landing, { check: null }>

function assess(
  onto: Onto,
  tip: string,
  git: Git,
  prHead: string | null,
  opts: LandingOptions,
): Verdict {
  const at = git.at(onto.root)
  const none: Verdict = { check: null, unmatched: [] }

  // A shallow clone cuts history short, so the merge base and the commit list
  // are not the real ones. Anything but a plain "false" is read as shallow.
  if (at.revParse('--is-shallow-repository', CALL) !== 'false') return none

  const landed = at.resolveRef(onto.ref, CALL)
  const tipSha = at.resolveRef(`${tip}^{commit}`, CALL)
  if (landed === null || tipSha === null) return none

  const verdict = assessPatches(at, landed, tipSha, prHead)
  if (verdict.check !== null) return verdict
  const subjects = subjectsLanded(at, onto.root, landed, tipSha, opts)
  return subjects === null ? verdict : { ...verdict, subjects }
}

/** The three patch checks of {@link assess}, on resolved shas. */
function assessPatches(at: Git, landed: string, tipSha: string, prHead: string | null): Verdict {
  const none: Verdict = { check: null, unmatched: [] }
  const whole = compareRange(at, landed, tipSha, null)
  if (whole.all) return { check: 'per-commit' }
  if (squashedMatches(at, landed, tipSha)) return { check: 'squashed' }

  if (prHead !== null && prHead !== tipSha) {
    const headSha = at.resolveRef(`${prHead}^{commit}`, CALL)
    if (
      headSha !== null &&
      at.isAncestor(headSha, tipSha, CALL) &&
      squashedMatches(at, landed, headSha)
    ) {
      const after = compareRange(at, landed, tipSha, headSha)
      if (after.all) return { check: 'head-moved' }
      // The squash merge is real, so the commits after it are what is left.
      return {
        check: null,
        unmatched: describeCommits(at, `${headSha}..${tipSha}`, after.unmatched),
      }
    }
  }

  // Some commits are on the landed ref and some are not: name the rest.
  if (whole.matched > 0 && whole.unmatched.length > 0) {
    return {
      check: null,
      unmatched: describeCommits(at, `${landed}..${tipSha}`, whole.unmatched),
    }
  }
  return none
}

/**
 * The second, independent check: merging `tip` into the landed ref changes
 * nothing.
 *
 * `git merge-tree --write-tree <landed> <tip>` computes the merge in the object
 * store. It must be clean and its tree must equal the landed ref's tree, which
 * shows the branch's content is already there and not just a similar patch.
 * Needs git 2.38 or later; an older git, a failure, a conflict or a tree that
 * is not a sha all mean "not confirmed". A tip whose work was landed and later
 * reverted on the default branch is not confirmed either: the merge brings the
 * work back.
 */
function contentConfirmed(at: Git, landed: string, tipSha: string): boolean {
  const merged = at.mergeTree(landed, tipSha, CALL)
  if (merged.status !== 'clean' || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(merged.tree)) return false
  const landedTree = at.resolveRef(`${landed}^{tree}`, CALL)
  return landedTree !== null && landedTree === merged.tree
}

/** {@link contentConfirmed} for `tip` against the landed ref; any error is false. */
function confirm(onto: Onto, tip: string, git: Git): boolean {
  try {
    const at = git.at(onto.root)
    const landed = at.resolveRef(onto.ref, CALL)
    const tipSha = at.resolveRef(`${tip}^{commit}`, CALL)
    return landed !== null && tipSha !== null && contentConfirmed(at, landed, tipSha)
  } catch {
    return false
  }
}

/**
 * Whether the work on `tip` is already on the landed ref, judged by patch.
 *
 * Checked in order: every commit one by one (`per-commit`), the branch as one
 * squashed change (`squashed`), and, with `prHead` set to the head of a merged
 * pull request that is not `tip`, that head squashed plus each later commit
 * one by one (`head-moved`). A branch with a commit that is not on the landed
 * ref is never landed. A passing check also carries `confirmed`, the outcome
 * of the content check ({@link contentConfirmed}).
 *
 * Reads only; it writes one unreferenced commit object and no ref. Any error
 * returns `{ check: null, unmatched: [] }`: a check that cannot finish is not
 * evidence.
 */
export function assessLanding(
  onto: Onto,
  tip: string,
  git: Git,
  prHead: string | null = null,
  opts: LandingOptions = {},
): Landing {
  let verdict: Verdict
  try {
    verdict = assess(onto, tip, git, prHead, opts)
  } catch {
    return { check: null, unmatched: [] }
  }
  if (verdict.check === null) return verdict
  return { check: verdict.check, confirmed: confirm(onto, tip, git) }
}

/**
 * The patch-equivalence verdict for a branch the first two signals did not
 * settle. A merged PR at an earlier head lets the check trust that head's
 * squash merge and look at the commits after it.
 */
export function judgeLanding(
  onto: Onto,
  tip: string,
  pr: PRInfo | undefined,
  gap: PrEvidenceGap | null,
  git: Git,
  opts: LandingOptions = {},
): Landing {
  const prHead = pr !== undefined && gap === 'head-moved' ? pr.headOid : null
  return assessLanding(onto, tip, git, prHead, opts)
}

/** True when the verdict is a patch match that the content check agreed with, so no grant is needed. */
export function landingConfirmed(landing: Landing | null): boolean {
  return landing !== null && landing.check !== null && landing.confirmed
}

/** {@link assessLanding}, reduced to the check that passed, or null. */
export function patchEquivalent(
  onto: Onto,
  tip: string,
  git: Git,
  prHead: string | null = null,
): LandingCheck | null {
  return assessLanding(onto, tip, git, prHead).check
}

/** Write the landing evidence into a row's evidence. */
export function recordLanding(evidence: LandingEvidence, landing: Landing): void {
  if (landing.check !== null) {
    evidence.landing = 'patch-equivalent'
    evidence.landingCheck = landing.check
    evidence.landingContentConfirmed = landing.confirmed
  } else {
    if (landing.unmatched.length > 0) evidence.unmatchedCommits = landing.unmatched
    if (landing.subjects !== undefined) evidence.subjectsLanded = landing.subjects
  }
}

/**
 * The part of a row's reason that says whether the content check agreed, for a
 * patch-equivalent verdict. `heldBy` names the ref that has the commits all the
 * same, for a row that needs no `abandon-unmerged`.
 */
export function confirmationNote(
  landing: Extract<Landing, { check: LandingCheck }>,
  heldBy?: string,
): string {
  if (landing.confirmed) return 'content confirmed by merge-tree'
  return heldBy === undefined
    ? 'content not confirmed by merge-tree, so abandon-unmerged is required'
    : `content not confirmed by merge-tree, but ${heldBy} has its commits`
}

/** One sentence naming the commits that kept a partly landed branch from counting, or null. */
export function unmatchedSentence(landing: Landing, ref: string): string | null {
  if (landing.check !== null || landing.unmatched.length === 0) return null
  return `Part of the work is on \`${ref}\`, but these commits are not (no patch-equivalent commit): ${landing.unmatched.join('; ')}.`
}

// ── the subject check ──────────────────────────────────────────────────────

/** Fewer words than this make a subject too generic to match. */
const MIN_SUBJECT_WORDS = 3

/** Subjects that say nothing about the change: work in progress, autosquash markers, merges. */
const GENERIC_SUBJECT = /^(wip\b|fixup!|squash!|amend!|merge(\s|$))/i

/**
 * True when `subject` is too generic to say two commits are the same work.
 * Only words with a letter count, so `Fix #12 crash` has two.
 */
export function genericSubject(subject: string): boolean {
  const trimmed = subject.trim()
  const words = trimmed.split(/\s+/).filter((w) => /\p{L}/u.test(w))
  return GENERIC_SUBJECT.test(trimmed) || words.length < MIN_SUBJECT_WORDS
}

/** One commit as the subject check reads it. */
interface SubjectCommit {
  sha: string
  short: string
  /** The parents' shas: none for a root commit, more than one for a merge. */
  parents: string[]
  /** Author name, email, author date and subject, joined: what two commits must share. */
  key: string
  subject: string
}

const FIELD = '\x1f'
/** `%aN` and `%aE` apply the repository's mailmap, so one person under two addresses is one author. */
const SUBJECT_FORMAT = ['%H', '%h', '%P', '%aN', '%aE', '%at', '%s'].join('%x1f')

/** The commits in `range`, newest first unless `reverse`. A line that cannot be read throws. */
function subjectCommits(
  at: Git,
  range: string,
  opts: { reverse?: boolean; noMerges?: boolean } = {},
): SubjectCommit[] {
  return at.logLines({ range, format: SUBJECT_FORMAT, ...opts, ...CALL }).map((line) => {
    const parts = line.split(FIELD)
    if (parts.length !== 7 || !/^[0-9a-f]{40,64}$/.test(parts[0]!)) {
      throw new Error(`unreadable log line: ${line}`)
    }
    const [sha, short, parents, name, email, date, raw] = parts as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ]
    const subject = raw.trim()
    return {
      sha,
      short,
      parents: parents.split(' ').filter((p) => p !== ''),
      key: [name, email, date, subject].join(FIELD),
      subject,
    }
  })
}

/** Cap on {@link subjectPools}; a sweep of one repository needs a few entries. */
const POOLS_KEPT = 64

/**
 * The landed commits since a merge base, by key and oldest first, by `<root>
 * <landed> <base>`. Commits do not change, so rows that share a merge base
 * share the read.
 */
const subjectPools = new Map<string, Map<string, SubjectCommit[]>>()

/** The non-generic, non-merge commits in `base..landed`, by key, oldest first. */
function subjectPool(
  at: Git,
  root: string,
  landed: string,
  base: string,
): Map<string, SubjectCommit[]> {
  const cacheKey = [root, landed, base].join(FIELD)
  const cached = subjectPools.get(cacheKey)
  if (cached !== undefined) return cached
  const pool = new Map<string, SubjectCommit[]>()
  for (const c of subjectCommits(at, `${base}..${landed}`, { reverse: true, noMerges: true })) {
    if (genericSubject(c.subject)) continue
    const same = pool.get(c.key)
    if (same === undefined) pool.set(c.key, [c])
    else same.push(c)
  }
  if (subjectPools.size >= POOLS_KEPT) subjectPools.clear()
  subjectPools.set(cacheKey, pool)
  return pool
}

/**
 * Whether each commit in `landed..tipSha` has a commit with the same subject,
 * author and author date on the landed ref, among the commits since their
 * merge base.
 *
 * A rebase with a conflict resolved, or a cherry-pick edited afterwards,
 * changes a commit's patch id but keeps its subject, author and author date.
 * The date tells a copy of the commit from another commit that says the same
 * (`Skip the flaky test`, twice). Two commits can still share all three and
 * not a change, as after an amend, so a merge commit, or a subject that
 * is too generic ({@link genericSubject}), never matches, and each landed
 * commit matches at most one commit of the branch. When every commit matches,
 * {@link changesPresent} also reads the content each of them changed, and
 * {@link copiesMadeChanges} what each matched commit changed, unless
 * `subjectContent` is false, so an amend that never landed does not pass.
 *
 * Null when there is nothing to compare (no commits of its own), a missing
 * merge base, or any error.
 */
function subjectsLanded(
  at: Git,
  root: string,
  landed: string,
  tipSha: string,
  opts: LandingOptions,
): SubjectsLanded | null {
  try {
    const base = at.mergeBase(landed, tipSha, CALL)
    if (base === null) return null
    const own = subjectCommits(at, `${landed}..${tipSha}`, { reverse: true })
    if (own.length === 0) return null
    const pool = subjectPool(at, root, landed, base)
    const taken = new Map<string, number>()
    const pairs: CommitPair[] = []
    const unmatched: string[] = []
    // The pool holds no generic subject, so a generic commit finds no entry.
    // Oldest first: when a subject repeats more often on the branch than
    // landed, the newest copies are the unmatched ones.
    for (const c of own) {
      const nth = taken.get(c.key) ?? 0
      const copy = c.parents.length > 1 ? undefined : pool.get(c.key)?.[nth]
      if (copy === undefined) {
        unmatched.push(`${c.short} ${c.subject}`.trim())
        continue
      }
      taken.set(c.key, nth + 1)
      pairs.push({ own: c, copy })
    }
    const out: SubjectsLanded = {
      matched: own.length - unmatched.length,
      total: own.length,
      unmatched: unmatched.slice(0, UNMATCHED_SHOWN),
    }
    if (unmatched.length === 0 && opts.subjectContent !== false) {
      out.changesPresent =
        changesPresent(at, [base, ...own.map((c) => c.sha)], landed) && copiesMadeChanges(at, pairs)
    }
    return out
  } catch {
    return null
  }
}

/** Every file, symlink and submodule in `rev`'s tree, by path. */
function treeEntries(at: Git, rev: string): Map<string, TreeEntry> {
  return new Map(at.lsTree(rev, { recursive: true, ...CALL }).map((e) => [e.path, e]))
}

/** True when both sides have the same mode, type and object, or both lack the path. */
function sameEntry(a: TreeEntry | undefined, b: TreeEntry | undefined): boolean {
  return a?.mode === b?.mode && a?.type === b?.type && a?.sha === b?.sha
}

/** A plain file, executable or not: the only entry whose lines mean anything. */
function isRegularFile(entry: TreeEntry): boolean {
  return entry.type === 'blob' && entry.mode.startsWith('100')
}

/** A larger file is not compared line by line, and so passes only when it is the same. */
const MAX_TEXT_BYTES = 16 * 1024 * 1024
/** Files compared per read, so a branch that changed thousands does not hold them all in memory. */
const FILES_PER_READ = 500

/** Commits of one branch whose content is compared; a longer one is left for a person. */
const COMMITS_COMPARED = 50

/** The text of a path the branch changed. */
interface ChangedText {
  /** Its blob before the branch, then after each of its commits; null where the path is absent. */
  own: (string | null)[]
  /** The landed blob. */
  has: string
}

/** Each blob's text by object id; null for one that is missing, too large or binary. */
function blobTexts(at: Git, shas: string[]): Map<string, string | null> {
  const texts = new Map<string, string | null>()
  try {
    const entries = at.catFileBatch(shas, { maxBytes: MAX_TEXT_BYTES, ...CALL })
    for (const [sha, entry] of entries) {
      texts.set(sha, entry.kind === 'text' ? entry.bytes.toString('utf8') : null)
    }
  } catch (error) {
    // A host that passes its own git runner has no bytes runner to batch with.
    if (!(error instanceof UnsupportedRequest)) throw error
    for (const sha of new Set(shas)) {
      texts.set(sha, at.rawChecked(['cat-file', 'blob', sha], CALL).stdout)
    }
  }
  return texts
}

/** How often each line occurs in `text`; null for content that is not text or was not read. */
function lineCounts(text: string | null | undefined): Map<string, number> | null {
  if (text === null || text === undefined) return null
  if (text.includes('\0') || text.includes('\uFFFD')) return null
  const counts = new Map<string, number>()
  for (const line of text.split('\n')) counts.set(line, (counts.get(line) ?? 0) + 1)
  return counts
}

/** The lines of `text` with a letter or a digit: `}` and blank lines say nothing about where they are. */
function tellingLines(text: string): string[] {
  return text.split('\n').filter((line) => /[\p{L}\p{N}]/u.test(line))
}

/** Each line of `lines` with its neighbours, `''` at either end. */
function placesOf(lines: readonly string[]): { before: string; line: string; after: string }[] {
  return lines.map((line, i) => ({ before: lines[i - 1] ?? '', line, after: lines[i + 1] ?? '' }))
}

/** How often each of `values` occurs. */
function tally(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return counts
}

/**
 * True when each of `repeated`, lines the branch added that occur more than
 * once, is in the landed text at the place the branch put it. A count cannot
 * tell the branch's `enabled: true` from one that somebody else added to
 * another block. A place is known by the lines around it: next to a line that
 * occurs once on both sides, or, without one, by both neighbours, as often as
 * in the tip.
 */
function inPlace(repeated: ReadonlySet<string>, was: string, now: string, has: string): boolean {
  if (repeated.size === 0) return true
  const [before, after, there] = [was, now, has].map(tellingLines) as [string[], string[], string[]]
  const place = (p: { before: string; line: string; after: string }): string =>
    [p.before, p.line, p.after].join('\n')
  const pairs = (lines: readonly string[]): string[] =>
    ['', ...lines].map((line, i) => `${line}\n${lines[i] ?? ''}`)
  const [wasPlaces, nowPlaces] = [before, after].map((lines) => tally(placesOf(lines).map(place)))
  const [nowPairs, hasPairs] = [after, there].map((lines) => tally(pairs(lines)))
  const [nowLines, hasLines] = [tally(after), tally(there)]
  for (const p of placesOf(after)) {
    if (!repeated.has(p.line)) continue
    // As often there before the branch: one of the file's own.
    if ((nowPlaces!.get(place(p)) ?? 0) <= (wasPlaces!.get(place(p)) ?? 0)) continue
    const sides = [
      { neighbour: p.before, pair: `${p.before}\n${p.line}` },
      { neighbour: p.after, pair: `${p.line}\n${p.after}` },
    ]
    const landed = ({ pair }: { pair: string }): boolean =>
      (hasPairs!.get(pair) ?? 0) >= (nowPairs!.get(pair) ?? 0)
    const anchors = sides.filter(
      ({ neighbour }) => nowLines.get(neighbour) === 1 && hasLines.get(neighbour) === 1,
    )
    if (!(anchors.length > 0 ? anchors.some(landed) : sides.every(landed))) return false
  }
  return true
}

/** True when the lines that occur as often in both texts are in the same order. */
function sameOrder(
  a: string,
  b: string,
  inA: ReadonlyMap<string, number>,
  inB: ReadonlyMap<string, number>,
): boolean {
  const shared = (text: string): string =>
    text
      .split('\n')
      .filter((line) => inA.get(line) === inB.get(line))
      .join('\n')
  return shared(a) === shared(b)
}

/** True when a commit that took `was` to `now` moved a line it neither added nor removed. */
function movedLines(
  was: string,
  now: string,
  inWas: ReadonlyMap<string, number>,
  inNow: ReadonlyMap<string, number>,
): boolean {
  return !sameOrder(was, now, inWas, inNow)
}

/**
 * True when the landed text has each line that a commit of the branch added,
 * and none that one removed, as far as the tip still does. See
 * {@link changesPresent}.
 */
function linesPresent(file: ChangedText, texts: Map<string, string | null>): boolean {
  const own = file.own.map((sha) =>
    sha === null ? new Map<string, number>() : lineCounts(texts.get(sha)),
  )
  const there = lineCounts(texts.get(file.has))
  if (there === null) return false
  let moved = false
  const added = new Set<string>()
  const removed = new Set<string>()
  for (let i = 1; i < own.length; i += 1) {
    if (file.own[i] === file.own[i - 1]) continue
    const [was, now] = [own[i - 1], own[i]]
    if (was == null || now == null) return false
    let counted = false
    for (const line of new Set([...was.keys(), ...now.keys()])) {
      const by = (now.get(line) ?? 0) - (was.get(line) ?? 0)
      if (by === 0) continue
      counted = true
      ;(by > 0 ? added : removed).add(line)
    }
    // Lines only moved: the counts cannot show it, and the landed file is not the tip's.
    if (!counted) return false
    moved ||= movedLines(texts.get(file.own[i - 1]!) ?? '', texts.get(file.own[i]!) ?? '', was, now)
  }
  const [base, tip] = [own[0]!, own.at(-1)!]
  const repeated = new Set<string>()
  for (const line of new Set([...added, ...removed])) {
    const now = tip.get(line) ?? 0
    const has = there.get(line) ?? 0
    if (added.has(line) && has < now) return false
    if (removed.has(line) && has > now) return false
    if (now > (base.get(line) ?? 0) && Math.max(now, has) > 1) repeated.add(line)
  }
  const [was, now] = [file.own[0], file.own.at(-1)]
  // A move that landed and was undone since leaves every count as it was.
  if (moved && !sameOrder(now == null ? '' : texts.get(now)!, texts.get(file.has)!, tip, there)) {
    return false
  }
  return inPlace(
    repeated,
    was == null ? '' : texts.get(was)!,
    now == null ? '' : texts.get(now)!,
    texts.get(file.has)!,
  )
}

/**
 * True when every change the branch made is also in `landed`, path by path.
 * `trail` is the merge base, then the branch's commits, oldest first: a path
 * counts when any of them changed it, even if a later one put it back, since
 * the landed ref may lack that later change.
 *
 * A path passes when its entry (mode, type and object) is the same at the tip
 * and landed, or both lack it. Otherwise only a regular file can pass: a mode
 * the branch set must be the landed one, and its text is compared by line.
 * Each line a commit added occurs in the landed file at least as often as in
 * the tip's, and each line one removed occurs there no more often than in the
 * tip's. An added line that occurs more than once must also be where the
 * branch put it ({@link inPlace}); {@link copiesMadeChanges} compares the
 * order of the others. A conflict resolved by keeping both sides passes, and a
 * branch line that the landed ref never got does not. A file whose lines a commit
 * only reordered, and one that is not text, pass only when the landed copy is
 * the same as the tip's.
 *
 * What cannot be read is never present: it answers false or throws. So does a
 * branch whose commits cancel out, because it has no change to look for, and
 * one of more than {@link COMMITS_COMPARED} commits.
 */
function changesPresent(at: Git, trail: readonly string[], landed: string): boolean {
  if (trail.length > COMMITS_COMPARED + 1) return false
  const trees = trail.map((rev) => treeEntries(at, rev))
  const [before, after] = [trees[0]!, trees.at(-1)!]
  const there = treeEntries(at, landed)
  // Every path would read as deleted on both sides.
  if (trees.some((tree) => tree.size === 0) || there.size === 0) return false

  // Both sources: `diff` leaves out a submodule that `.gitmodules` says to
  // ignore, and two names that are not UTF-8 can decode to one key of the maps.
  const net = new Set(
    at.diffNameOnly({ rangeArgs: [trail[0]!, trail.at(-1)!], noRenames: true, ...CALL }),
  )
  // A changed path with the same entry on both sides means a tree was not read right.
  for (const path of net) if (sameEntry(before.get(path), after.get(path))) return false
  for (const path of [...before.keys(), ...after.keys()]) {
    if (!sameEntry(before.get(path), after.get(path))) net.add(path)
  }
  if (net.size === 0) return false
  const paths = new Set(net)
  for (let i = 1; i < trees.length; i += 1) {
    const [was, now] = [trees[i - 1]!, trees[i]!]
    for (const path of [...was.keys(), ...now.keys()]) {
      if (!sameEntry(was.get(path), now.get(path))) paths.add(path)
    }
  }

  const files: ChangedText[] = []
  for (const path of paths) {
    const own = trees.map((tree) => tree.get(path))
    const now = own.at(-1)
    const has = there.get(path)
    // A decoded name can stand for another file.
    if (path.includes('\uFFFD')) return false
    if (sameEntry(now, has)) continue
    if (now === undefined || has === undefined) return false
    if (!isRegularFile(has) || own.some((e) => e !== undefined && !isRegularFile(e))) return false
    if (has.mode !== now.mode && own.some((e) => e?.mode !== now.mode)) return false
    // The branch changed only the mode, or only the landed mode differs.
    if (own.every((e) => e?.sha === now.sha) || has.sha === now.sha) continue
    files.push({ own: own.map((e) => e?.sha ?? null), has: has.sha })
  }

  for (let i = 0; i < files.length; i += FILES_PER_READ) {
    const part = files.slice(i, i + FILES_PER_READ)
    const shas = part.flatMap((f) => [...f.own, f.has]).filter((sha) => sha !== null)
    const texts = blobTexts(at, [...new Set(shas)])
    if (!part.every((file) => linesPresent(file, texts))) return false
  }
  return true
}

/** A commit of the branch, and the landed commit it matched by subject. */
interface CommitPair {
  own: SubjectCommit
  copy: SubjectCommit
}

/** Trees {@link copiesMadeChanges} holds: a commit and its parent, on both sides. */
const TREES_KEPT = 4

/**
 * True when each landed commit made the line changes of the commit it matched:
 * it adds each line as many times, and removes each as many times or leaves
 * none, and the lines both sides have as often are in the same order
 * ({@link copyMadeChange}). {@link changesPresent} reads the landed files as they are now, where
 * the same text added or removed by another commit, elsewhere in the file,
 * looks like the branch's own change.
 *
 * Only text is compared here; {@link changesPresent} covers the rest. A file
 * that is the same after both commits passes.
 */
function copiesMadeChanges(at: Git, pairs: readonly CommitPair[]): boolean {
  // Each commit is often the next one's parent, so the last few trees are kept.
  const kept = new Map<string, Map<string, TreeEntry>>()
  const treeOf = (sha: string): Map<string, TreeEntry> => {
    const tree = kept.get(sha) ?? treeEntries(at, sha)
    if (!kept.has(sha) && kept.size >= TREES_KEPT) kept.delete(kept.keys().next().value!)
    kept.set(sha, tree)
    return tree
  }
  return pairs.every(({ own, copy }) => {
    const [parent] = own.parents
    const [copyParent] = copy.parents
    if (parent === undefined || copyParent === undefined) return false
    const [before, after] = [treeOf(parent), treeOf(own.sha)]
    const [copyBefore, copyAfter] = [treeOf(copyParent), treeOf(copy.sha)]

    const files: (TreeEntry | undefined)[][] = []
    for (const [path, now] of after) {
      const was = before.get(path)
      const has = copyAfter.get(path)
      if (was?.sha === now.sha || has?.sha === now.sha) continue
      if (has === undefined) return false
      files.push([was, now, copyBefore.get(path), has])
    }
    if (files.some((f) => f.some((e) => e !== undefined && !isRegularFile(e)))) return false

    for (let i = 0; i < files.length; i += FILES_PER_READ) {
      const part = files.slice(i, i + FILES_PER_READ)
      const shas = part.flat().flatMap((e) => (e === undefined ? [] : [e.sha]))
      const texts = blobTexts(at, [...new Set(shas)])
      const madeAll = part.every((file) => {
        const read = file.map((e) => (e === undefined ? '' : texts.get(e.sha)))
        return copyMadeChange(read)
      })
      if (!madeAll) return false
    }
    return true
  })
}

/**
 * {@link copiesMadeChanges} for one file: its text before and after the commit,
 * then before and after the copy.
 *
 * Counts alone cannot tell where a line went, so the lines that occur as often
 * after the commit as after the copy must also be in the same order. A line
 * whose counts differ has no order to compare. That is a doubt when the commit
 * removed only some of its occurrences, or moved lines around.
 */
function copyMadeChange(texts: readonly (string | null | undefined)[]): boolean {
  const counts = texts.map(lineCounts)
  if (counts.some((c) => c === null)) return false
  const [was, now, had, has] = counts.map(
    (c) =>
      (line: string): number =>
        c!.get(line) ?? 0,
  ) as [LineCount, LineCount, LineCount, LineCount]
  const [wasText, nowText, , hasText] = texts as [string, string, string, string]

  let allPlaced = true
  for (const line of new Set([...counts[0]!.keys(), ...counts[1]!.keys()])) {
    const by = now(line) - was(line)
    const landed = has(line) - had(line)
    if (by > 0 && landed < by) return false
    if (by < 0 && has(line) > 0 && (landed > by || has(line) !== now(line))) return false
    if (by === 0 && has(line) !== now(line)) allPlaced = false
  }

  if (!allPlaced && movedLines(wasText, nowText, counts[0]!, counts[1]!)) return false
  return sameOrder(nowText, hasText, counts[1]!, counts[3]!)
}

/** How often a line occurs in one text. */
type LineCount = (line: string) => number

/** The subject check carried by a verdict, or null. */
export function subjectsOf(landing: Landing | null): SubjectsLanded | null {
  return landing === null || landing.check !== null ? null : (landing.subjects ?? null)
}

/** True when every commit matched by subject and its changes are on the landed ref. */
export function subjectsAllLanded(subjects: SubjectsLanded | null): subjects is SubjectsLanded {
  return (
    subjects !== null && subjects.matched === subjects.total && subjects.changesPresent === true
  )
}

/** The part of a row's reason for a branch that {@link subjectsAllLanded} accepts. */
export function subjectsReason(subjects: SubjectsLanded, ref: string): string {
  return `every commit's subject, author and author date are on ${ref} (${subjects.matched} of ${subjects.total} subjects) and its changes are there, but not its patch, so abandon-unmerged is required`
}

/** One sentence on a branch whose commits matched by subject, wholly or partly, or null. */
function subjectsSentence(subjects: SubjectsLanded | null, ref: string): string | null {
  if (subjects === null || subjects.matched === 0) return null
  if (subjects.matched < subjects.total) {
    return `${subjects.matched} of ${subjects.total} commit subjects are on \`${ref}\` (by subject, author and author date); these are not: ${subjects.unmatched.join('; ')}.`
  }
  return subjects.changesPresent === true
    ? `Every commit's subject, author and author date are on \`${ref}\` and its changes are there, but not its patch.`
    : `Every commit's subject, author and author date are on \`${ref}\`, but not all of its changes were found there, so it does not count.`
}

/** The notes on what of a branch is on the landed ref: the patch check's, then the subject check's. */
export function landingNotes(landing: Landing | null, ref: string): string[] {
  if (landing === null) return []
  const notes = [unmatchedSentence(landing, ref), subjectsSentence(subjectsOf(landing), ref)]
  return notes.filter((n): n is string => n !== null)
}
