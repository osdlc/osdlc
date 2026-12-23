/**
 * The review-state command line end to end: claim, record, answer, release, archive and rebuild
 * against a temporary bare remote, lost races, foreign claims, and the `from-pr` parser.
 */
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

import { runChecked, spawnRunner } from '@osdlc/command-seam'

import { parseJsonArrays, parseReviewState } from '../src/parse.ts'
import { openGit, type Finding } from '../src/store.ts'
import { CLI, type Entry } from './entries.ts'

const root = mkdtempSync(join(tmpdir(), 'review-state-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }

/** Run `bin` and return its stdout; throws when it fails. */
function sh(
  bin: string,
  args: string[],
  opts: {
    cwd?: string
    env?: Record<string, string>
    input?: string
    encoding?: string
    stdio?: string
  } = {},
): string {
  return runChecked(spawnRunner(bin), args, {
    cwd: opts.cwd ?? process.cwd(),
    env: opts.env ?? GIT_ENV,
    ...(opts.input !== undefined ? { input: opts.input } : {}),
  }).stdout
}
const git = (cwd: string, ...args: string[]): string => sh('git', args, { cwd }).trim()

let n = 0

suite(CLI)

function suite(entry: Entry): void {
  const runWith = (env: Record<string, string>, cwd: string, ...args: string[]) =>
    entry.run(args, { cwd, env: { ...GIT_ENV, ...env } })
  const run = (cwd: string, ...args: string[]) => runWith({}, cwd, ...args)
  const runAsync = (cwd: string, ...args: string[]) => entry.runAsync(args, { cwd, env: GIT_ENV })

  /** A bare "origin" and a clone of it. Returns { bare, clone }. */
  function fixture() {
    const dir = join(root, `t${n++}`)
    const bare = join(dir, 'origin.git')
    sh('git', ['init', '--bare', '-q', bare], { env: GIT_ENV })
    return { bare, clone: cloneOf(bare, join(dir, 'a')), dir }
  }
  function cloneOf(bare: string, path: string) {
    sh('git', ['clone', '-q', bare, path], { env: GIT_ENV, stdio: 'pipe' })
    return path
  }

  function findingsFile(dir: string, list: unknown) {
    const f = join(dir, `findings-${n++}.json`)
    writeFileSync(f, JSON.stringify(list))
    return f
  }
  const two = [
    { path: 'a.ts', line: 12, title: 'first' },
    { path: 'b.ts', line: 3, title: 'second', comment: 'https://example.test/c/1' },
  ]

  describe('review-state', () => {
    let fx: ReturnType<typeof fixture>
    beforeEach(() => {
      fx = fixture()
    })

    test('read on an absent ref', () => {
      const r = run(fx.clone, 'read', '7')
      expect(r.code).toBe(0)
      expect(r.json).toEqual({ exists: false })
    })

    test('usage errors exit 2', () => {
      expect(run(fx.clone, 'read').code).toBe(2)
      expect(run(fx.clone, 'claim', '7').code).toBe(2)
      expect(run(fx.clone, 'bogus', '7').code).toBe(2)
      // names every object inherits
      expect(run(fx.clone, 'toString', '7').code).toBe(2)
      expect(run(fx.clone, 'constructor', '7').code).toBe(2)
    })

    test('an empty --stale-min is refused and takes no claim over', () => {
      run(fx.clone, 'claim', '7', '--owner', 'a')
      for (const empty of ['', ' ']) {
        expect(run(fx.clone, 'claim', '7', '--owner', 'b', '--stale-min', empty).code).toBe(2)
      }
      expect(run(fx.clone, 'read', '7').json.state.claim.owner).toBe('a')
    })

    test('claim, claim by another owner, stale takeover, release', () => {
      expect(run(fx.clone, 'claim', '7', '--owner', 'a').code).toBe(0)
      const other = run(fx.clone, 'claim', '7', '--owner', 'b')
      expect(other.code).toBe(4)
      expect(other.json.claim.owner).toBe('a')
      expect(run(fx.clone, 'claim', '7', '--owner', 'a').code).toBe(0) // own claim refreshes
      const take = run(fx.clone, 'claim', '7', '--owner', 'b', '--stale-min', '0')
      expect(take.code).toBe(0)
      expect(take.json.tookOver.owner).toBe('a')
      expect(run(fx.clone, 'release', '7', '--owner', 'a').json.released).toBe(false)
      expect(run(fx.clone, 'release', '7', '--owner', 'b').json.released).toBe(true)
      expect(run(fx.clone, 'read', '7').json.state.claim).toBeNull()
    })

    test('the claim is visible from another clone', () => {
      run(fx.clone, 'claim', '7', '--owner', 'a')
      const b = cloneOf(fx.bare, join(fx.dir, 'b'))
      expect(run(b, 'claim', '7', '--owner', 'b').code).toBe(4)
    })

    test('record assigns ids, bumps the round, keeps the claim', () => {
      run(fx.clone, 'claim', '7', '--owner', 'a')
      const r1 = run(
        fx.clone,
        'record',
        '7',
        '--owner',
        'a',
        '--head',
        'h1',
        '--base',
        'b1',
        '--findings',
        findingsFile(fx.dir, two),
      )
      expect(r1.code).toBe(0)
      expect(r1.json.round).toBe(1)
      expect(r1.json.ids).toEqual([
        { index: 0, id: 'r1-1' },
        { index: 1, id: 'r1-2' },
      ])
      const r2 = run(
        fx.clone,
        'record',
        '7',
        '--owner',
        'a',
        '--head',
        'h2',
        '--base',
        'b2',
        '--findings',
        findingsFile(fx.dir, [two[0]]),
      )
      expect(r2.json.ids).toEqual([{ index: 0, id: 'r2-1' }])
      const { state } = run(fx.clone, 'read', '7').json
      expect(state).toMatchObject({ schema: 1, pr: 7, head: 'h2', base: 'b2', round: 2 })
      expect(state.claim.owner).toBe('a')
      expect(state.findings.map((f: Finding) => [f.id, f.status])).toEqual([
        ['r1-1', 'open'],
        ['r1-2', 'open'],
        ['r2-1', 'open'],
      ])
      expect(state.findings[1].comment).toBe('https://example.test/c/1')
    })

    test('history is the audit log', () => {
      run(fx.clone, 'claim', '7', '--owner', 'a')
      run(
        fx.clone,
        'record',
        '7',
        '--owner',
        'a',
        '--head',
        'h1',
        '--base',
        'b1',
        '--findings',
        findingsFile(fx.dir, two),
      )
      run(fx.clone, 'answer', '7', '--id', 'r1-1', '--status', 'fixed', '--fixed-in', 'abc')
      const log = git(fx.bare, 'log', '--format=%s', 'refs/pr-review/7').split('\n')
      expect(log).toEqual(['answer r1-1 #7', 'record #7', 'claim #7'])
    })

    test('answer fixed and declined', () => {
      run(
        fx.clone,
        'record',
        '7',
        '--owner',
        'a',
        '--head',
        'h1',
        '--base',
        'b1',
        '--findings',
        findingsFile(fx.dir, two),
      )
      expect(
        run(fx.clone, 'answer', '7', '--id', 'r1-1', '--status', 'fixed', '--fixed-in', 'abc123')
          .code,
      ).toBe(0)
      expect(
        run(
          fx.clone,
          'answer',
          '7',
          '--id',
          'r1-2',
          '--status',
          'declined',
          '--reason',
          'out of scope',
        ).code,
      ).toBe(0)
      const f = run(fx.clone, 'read', '7').json.state.findings
      expect(f[0]).toMatchObject({ status: 'fixed', fixedIn: 'abc123', reason: null })
      expect(f[1]).toMatchObject({ status: 'declined', reason: 'out of scope', fixedIn: null })
    })

    test('answer on an unknown id exits 1', () => {
      run(
        fx.clone,
        'record',
        '7',
        '--owner',
        'a',
        '--head',
        'h1',
        '--base',
        'b1',
        '--findings',
        findingsFile(fx.dir, two),
      )
      expect(run(fx.clone, 'answer', '7', '--id', 'r9-9', '--status', 'fixed').code).toBe(1)
      expect(run(fx.clone, 'answer', '8', '--id', 'r1-1', '--status', 'fixed').code).toBe(1)
    })

    test('archive moves the ref', () => {
      run(
        fx.clone,
        'record',
        '7',
        '--owner',
        'a',
        '--head',
        'h1',
        '--base',
        'b1',
        '--findings',
        findingsFile(fx.dir, two),
      )
      const a = run(fx.clone, 'archive', '7')
      expect(a.code).toBe(0)
      expect(run(fx.clone, 'read', '7').json).toEqual({ exists: false })
      const refs = git(fx.bare, 'for-each-ref', '--format=%(refname)', 'refs/pr-review')
      expect(refs).toBe('refs/pr-review/archive/7')
      expect(JSON.parse(git(fx.bare, 'show', 'refs/pr-review/archive/7:state.json')).round).toBe(1)
      const again = run(fx.clone, 'archive', '7')
      expect(again.code).toBe(0)
      expect(again.json).toEqual({ archived: false, reason: 'no live state' })
    })

    test('archive on a PR that never had state exits 0', () => {
      const r = run(fx.clone, 'archive', '99')
      expect(r.code).toBe(0)
      expect(r.json).toEqual({ archived: false, reason: 'no live state' })
    })

    test('rebuild replaces state and keeps a fresh claim', () => {
      run(fx.clone, 'claim', '7', '--owner', 'a')
      const src = {
        head: 'h9',
        base: 'b9',
        round: 3,
        findings: [
          { id: 'r2-1', path: 'x.ts', line: 1, title: 't', status: 'declined', reason: 'no' },
        ],
      }
      const f = join(fx.dir, 'rebuild.json')
      writeFileSync(f, JSON.stringify(src))
      expect(run(fx.clone, 'rebuild', '7', '--from', f).code).toBe(0)
      const { state } = run(fx.clone, 'read', '7').json
      expect(state).toMatchObject({ head: 'h9', round: 3, claim: { owner: 'a' } })
      expect(state.findings[0]).toMatchObject({
        id: 'r2-1',
        round: 2,
        status: 'declined',
        fixedIn: null,
      })
    })

    test('two clones racing: every write lands or exits 3, none is lost', async () => {
      const b = cloneOf(fx.bare, join(fx.dir, 'b'))
      const file = findingsFile(fx.dir, two)
      const results = await Promise.all(
        [fx.clone, b, fx.clone, b].map((c, i) =>
          runAsync(
            c,
            'record',
            '7',
            '--owner',
            'a',
            '--head',
            `h${i}`,
            '--base',
            'b',
            '--findings',
            file,
          ),
        ),
      )
      for (const r of results) expect([0, 3]).toContain(r.code)
      const won = results.filter((r) => r.code === 0).length
      expect(won).toBeGreaterThanOrEqual(1)
      const { state } = run(fx.clone, 'read', '7').json
      expect(state.round).toBe(won)
      expect(new Set(state.findings.map((x: Finding) => x.id)).size).toBe(won * 2)
      // The chain is linear: one commit per winning write.
      expect(git(fx.bare, 'rev-list', '--count', 'refs/pr-review/7')).toBe(String(won))
    })

    test('a stale local view retries cleanly', () => {
      const b = cloneOf(fx.bare, join(fx.dir, 'b'))
      run(fx.clone, 'claim', '7', '--owner', 'a')
      run(b, 'read', '7') // b now has the claim commit locally
      run(
        fx.clone,
        'record',
        '7',
        '--owner',
        'a',
        '--head',
        'h1',
        '--base',
        'b1',
        '--findings',
        findingsFile(fx.dir, two),
      )
      // b's local ref is behind origin; the write path refetches first, so this succeeds on top of record.
      expect(
        run(b, 'answer', '7', '--id', 'r1-1', '--status', 'fixed', '--fixed-in', 'abc').code,
      ).toBe(0)
      expect(run(fx.clone, 'read', '7').json.state.findings[0].status).toBe('fixed')
    })

    /** A pre-receive hook in the bare origin. */
    function hook(body: string) {
      const f = join(fx.bare, 'hooks', 'pre-receive')
      // Ref updates are forbidden inside the receive quarantine; the hooks below move refs on purpose.
      writeFileSync(
        f,
        `#!/bin/sh\nunset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\n${body}\n`,
      )
      chmodSync(f, 0o755)
    }
    // `date` pins the commits' author and committer time: a commit is content
    // addressed, so two seeds in the same second would write identical commits.
    const seed = (date?: string) =>
      runWith(
        date === undefined ? {} : { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
        fx.clone,
        'record',
        '7',
        '--owner',
        'a',
        '--head',
        'h1',
        '--base',
        'b1',
        '--findings',
        findingsFile(fx.dir, two),
      )

    test("record refuses another owner's fresh claim and leaves it in place", () => {
      run(fx.clone, 'claim', '7', '--owner', 'a')
      const f = findingsFile(fx.dir, two)
      const r = run(
        fx.clone,
        'record',
        '7',
        '--owner',
        'b',
        '--head',
        'h',
        '--base',
        'b',
        '--findings',
        f,
      )
      expect(r.code).toBe(4)
      expect(run(fx.clone, 'read', '7').json.state.round).toBe(0)
      // a stale claim does not block
      expect(
        run(
          fx.clone,
          'record',
          '7',
          '--owner',
          'b',
          '--stale-min',
          '0',
          '--head',
          'h',
          '--base',
          'b',
          '--findings',
          f,
        ).code,
      ).toBe(0)
    })

    test('a corrupt state exits 1 and rebuild recovers it', () => {
      const blob = sh('git', ['hash-object', '-w', '--stdin'], {
        cwd: fx.clone,
        input: 'not json',
        env: GIT_ENV,
        encoding: 'utf8',
      }).trim()
      const tree = sh('git', ['mktree'], {
        cwd: fx.clone,
        input: `100644 blob ${blob}\tstate.json\n`,
        env: GIT_ENV,
        encoding: 'utf8',
      }).trim()
      const c = sh('git', ['commit-tree', tree, '-m', 'bad'], {
        cwd: fx.clone,
        env: {
          ...GIT_ENV,
          GIT_AUTHOR_NAME: 'x',
          GIT_AUTHOR_EMAIL: 'x@x',
          GIT_COMMITTER_NAME: 'x',
          GIT_COMMITTER_EMAIL: 'x@x',
        },
        encoding: 'utf8',
      }).trim()
      git(fx.clone, 'push', '-q', 'origin', `${c}:refs/pr-review/7`)
      const r = run(fx.clone, 'read', '7')
      expect(r.code).toBe(1)
      expect(r.json.error).toContain('rebuild')
      const f = join(fx.dir, 'rb.json')
      writeFileSync(f, JSON.stringify({ head: 'h', base: 'b', round: 1, findings: [] }))
      expect(run(fx.clone, 'rebuild', '7', '--from', f).code).toBe(0)
      expect(run(fx.clone, 'read', '7').json.state.head).toBe('h')
    })

    test('bad --findings and --from input exit 1 with JSON', () => {
      const bad = (v: unknown) => {
        const f = join(fx.dir, `bad${n++}.json`)
        writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v))
        return f
      }
      const rec = (f: string) =>
        run(fx.clone, 'record', '7', '--owner', 'a', '--head', 'h', '--base', 'b', '--findings', f)
      for (const v of [[null], { a: 1 }, [{ line: 'x' }], 'not json']) {
        const r = rec(bad(v))
        expect(r.code).toBe(1)
        expect(r.json.error).toBeTruthy()
      }
      expect(rec(join(fx.dir, 'missing.json')).code).toBe(1)
      for (const v of [
        [],
        { findings: 'x' },
        { findings: [{}] },
        { findings: [{ id: 'r1-1', status: 'weird' }] },
        { findings: [{ id: 'r1-1', line: 'x' }] },
        { findings: [{ id: 'r1-1', title: 5 }] },
        { findings: [{ id: 'r1-1', fixedIn: 5 }] },
        { findings: [{ id: 'r1-1' }, { id: 'r1-1' }] },
        { round: -1 },
        { round: 1.5 },
        { round: '2' },
        { head: 5 },
      ]) {
        expect(run(fx.clone, 'rebuild', '7', '--from', bad(v)).code).toBe(1)
      }
      expect(run(fx.clone, 'read', '7').json).toEqual({ exists: false })
    })

    test('rebuild never lowers round below a finding id', () => {
      const f = join(fx.dir, 'rb.json')
      writeFileSync(f, JSON.stringify({ round: 1, findings: [{ id: 'r4-2' }] }))
      run(fx.clone, 'rebuild', '7', '--from', f)
      expect(run(fx.clone, 'read', '7').json.state.round).toBe(4)
    })

    test('an unknown remote exits 1', () => {
      expect(run(fx.clone, 'read', '7', '--remote', 'nowhere').code).toBe(1)
      expect(
        run(fx.clone, 'claim', '7', '--owner', 'a', '--remote', join(fx.dir, 'nope.git')).code,
      ).toBe(1)
    })

    test('a URL remote works from a checkout that has no such remote', () => {
      const url = pathToFileURL(fx.bare).href
      const lone = join(fx.dir, 'lone')
      sh('git', ['init', '-q', lone], { env: GIT_ENV })
      expect(run(lone, 'claim', '7', '--owner', 'a', '--remote', url).code).toBe(0)
      expect(
        run(
          lone,
          'record',
          '7',
          '--owner',
          'a',
          `--remote=${url}`,
          '--head',
          'h',
          '--base',
          'b',
          '--findings',
          findingsFile(fx.dir, two),
        ).code,
      ).toBe(0)
      expect(run(lone, 'archive', '7', '--remote', url).code).toBe(0)
      expect(git(fx.bare, 'for-each-ref', '--format=%(refname)', 'refs/pr-review')).toBe(
        'refs/pr-review/archive/7',
      )
    })

    test('a hook rejection is a failure (1), not a lost race (3)', () => {
      hook('echo "policy says no" >&2; exit 1')
      const r = run(fx.clone, 'claim', '7', '--owner', 'a')
      expect(r.code).toBe(1)
      expect(r.json.error).toContain('push failed')
    })

    test('a lost race is retried and lands (hook bumps the ref once)', () => {
      seed()
      const marker = join(fx.dir, 'bumped')
      hook(`[ -e "${marker}" ] && exit 0
touch "${marker}"
old=$(git rev-parse -q --verify refs/pr-review/7)
tree=$(git rev-parse "$old^{tree}")
new=$(GIT_AUTHOR_NAME=x GIT_AUTHOR_EMAIL=x@x GIT_COMMITTER_NAME=x GIT_COMMITTER_EMAIL=x@x git commit-tree "$tree" -p "$old" -m bump)
git update-ref refs/pr-review/7 "$new"`)
      expect(
        run(fx.clone, 'answer', '7', '--id', 'r1-1', '--status', 'fixed', '--fixed-in', 'abc').code,
      ).toBe(0)
      const log = git(fx.bare, 'log', '--format=%s', 'refs/pr-review/7').split('\n')
      expect(log).toEqual(['answer r1-1 #7', 'bump', 'record #7'])
    })

    test('a lost race twice exits 3', () => {
      seed()
      hook(`old=$(git rev-parse -q --verify refs/pr-review/7)
tree=$(git rev-parse "$old^{tree}")
new=$(GIT_AUTHOR_NAME=x GIT_AUTHOR_EMAIL=x@x GIT_COMMITTER_NAME=x GIT_COMMITTER_EMAIL=x@x git commit-tree "$tree" -p "$old" -m bump)
git update-ref refs/pr-review/7 "$new"`)
      expect(run(fx.clone, 'answer', '7', '--id', 'r1-1', '--status', 'fixed').code).toBe(3)
    })

    test('the remote ref deleted between fetch and push recovers', () => {
      seed()
      const marker = join(fx.dir, 'deleted')
      hook(`[ -e "${marker}" ] && exit 0
touch "${marker}"
git update-ref -d refs/pr-review/7`)
      // the write path sees the ref vanish, refetches an absent ref, and answers an unknown id
      expect(run(fx.clone, 'answer', '7', '--id', 'r1-1', '--status', 'fixed').code).toBe(1)
      expect(run(fx.clone, 'read', '7').json).toEqual({ exists: false })
    })

    test('archive over an existing archive keeps both histories', () => {
      // Distinct times, so the two histories cannot hash to the same commits and
      // collapse in the count (same-second seeds did, under load).
      seed('2026-01-01T00:00:00Z')
      run(fx.clone, 'archive', '7')
      const first = git(fx.bare, 'rev-parse', 'refs/pr-review/archive/7')
      seed('2026-01-02T00:00:00Z')
      run(fx.clone, 'archive', '7')
      const parents = git(fx.bare, 'log', '-1', '--format=%P', 'refs/pr-review/archive/7').split(
        ' ',
      )
      expect(parents).toHaveLength(2)
      expect(parents[1]).toBe(first)
      expect(git(fx.bare, 'rev-list', '--count', 'refs/pr-review/archive/7')).toBe('4')
    })

    test('invalid PR numbers exit 2', () => {
      for (const bad of ['007', '0', 'abc', '-3', '1.5']) {
        expect(run(fx.clone, 'read', bad).code).toBe(2)
      }
    })

    test('--help only counts in first position; values may start with --', () => {
      expect(run(fx.clone, 'claim', '7', '--owner', '--help').code).toBe(0)
      expect(run(fx.clone, 'read', '7').json.state.claim.owner).toBe('--help')
    })
  })

  // ---------------------------------------------------------------------------
  // from-pr: the PR -> rebuild-input parser, on realistic GitHub payloads
  // ---------------------------------------------------------------------------

  const ME = 'review-bot'
  const AUTHOR = 'alice'
  const SIG =
    '<sub>🤖 Claude · claude-opus-5-5 · pr-review@dev</sub>\n<!-- agent-work: actor=review-bot agent=Claude -->'
  const H1 = 'a'.repeat(40)
  const B1 = 'b'.repeat(40)
  const H2 = 'c'.repeat(40)

  const review = (id: number, login: string, submitted_at: string, body: string) => ({
    id,
    user: { login },
    body,
    state: 'COMMENTED',
    submitted_at,
    html_url: `https://github.com/o/r/pull/7#pullrequestreview-${id}`,
  })
  const inline = (
    id: number,
    login: string,
    created_at: string,
    body: string,
    extra: Record<string, unknown> = {},
  ) => ({
    id,
    user: { login },
    body,
    created_at,
    path: 'src/a.ts',
    line: 10,
    original_line: 9,
    in_reply_to_id: null,
    html_url: `https://github.com/o/r/pull/7#discussion_r${id}`,
    ...extra,
  })

  const reviews = [
    review(1, 'bob', '2026-10-01T10:00:00Z', 'looks fine <!-- pr-review: head=zzz base=yyy -->'),
    review(
      2,
      ME,
      '2026-10-01T11:00:00Z',
      `record\n\nsrc/b.ts:42 Unchecked cast\nThe cast hides a null.\n<!-- pr-review: finding=r1-3 -->\n\n<!-- pr-review: head=${H1} base=${B1} actor=review-bot -->`,
    ),
    review(
      3,
      ME,
      '2026-10-02T11:00:00Z',
      `second\n\n<!-- pr-review: head=${H2} base=${B1} actor=review-bot -->`,
    ),
  ]
  const comments = [
    inline(
      101,
      ME,
      '2026-10-01T11:00:01Z',
      `First problem\nmore text\n\n${SIG}\n<!-- pr-review: finding=r1-1 -->`,
    ),
    inline(
      102,
      ME,
      '2026-10-01T11:00:01Z',
      `Second problem\n\n${SIG}\n<!-- pr-review: finding=r1-2 -->`,
      { line: null, original_line: 21, path: 'src/c.ts' },
    ),
    // a person's comment with a lookalike marker is not ours
    inline(103, 'mallory', '2026-10-01T12:00:00Z', '<!-- pr-review: finding=r1-9 -->'),
    inline(201, AUTHOR, '2026-10-01T12:00:00Z', 'declined: not worth it\n\nthanks', {
      in_reply_to_id: 101,
    }),
    inline(202, AUTHOR, '2026-10-01T13:00:00Z', `fixed in ${H2.slice(0, 12)}`, {
      in_reply_to_id: 101,
    }),
    inline(203, 'mallory', '2026-10-01T14:00:00Z', 'declined: drive-by', { in_reply_to_id: 102 }),
    inline(204, AUTHOR, '2026-10-01T14:00:00Z', 'thanks, looking', { in_reply_to_id: 102 }),
    inline(205, ME, '2026-10-02T09:00:00Z', `Declined: out of scope\n\n${SIG}`, {
      in_reply_to_id: 102,
    }),
  ]

  describe('from-pr parser', () => {
    test('rebuilds head, base, round and findings from reviews and comments', () => {
      const r = parseReviewState({ reviews, comments, me: ME, author: AUTHOR })
      expect(r.head).toBe(H2)
      expect(r.base).toBe(B1)
      expect(r.round).toBe(2) // two marked reviews of ours; max id round is 1
      expect(r.findings.map((f) => f.id)).toEqual(['r1-1', 'r1-2', 'r1-3'])
    })

    test('inline findings: path, line (or original_line), title, link', () => {
      const [f1, f2] = parseReviewState({ reviews, comments, me: ME, author: AUTHOR }).findings
      expect(f1).toMatchObject({
        path: 'src/a.ts',
        line: 9, // original_line: the line at the reviewed commit
        title: 'First problem',
        comment: 'https://github.com/o/r/pull/7#discussion_r101',
      })
      expect(f2).toMatchObject({ path: 'src/c.ts', line: 21, title: 'Second problem' })
    })

    test('the latest reply from us or the author wins; others are ignored', () => {
      const [f1, f2] = parseReviewState({ reviews, comments, me: ME, author: AUTHOR }).findings
      expect(f1).toMatchObject({ status: 'fixed', fixedIn: H2.slice(0, 12), reason: null })
      // mallory's reply and the author's "thanks" do not count; our "Declined:" does
      expect(f2).toMatchObject({ status: 'declined', reason: 'out of scope', fixedIn: null })
    })

    test('declined reason stops at the first blank line', () => {
      const only = comments.filter((c) => [101, 201].includes(c.id))
      const [f] = parseReviewState({ reviews, comments: only, me: ME, author: AUTHOR }).findings
      expect(f).toMatchObject({ status: 'declined', reason: 'not worth it' })
    })

    test('a finding in a review body takes path:line and title from its text and stays open', () => {
      const f3 = parseReviewState({ reviews, comments, me: ME, author: AUTHOR }).findings[2]
      expect(f3).toMatchObject({
        id: 'r1-3',
        path: 'src/b.ts',
        line: 42,
        title: 'Unchecked cast',
        status: 'open',
      })
    })

    test('a body finding without path:line gets null path and line', () => {
      const rv = [
        review(
          5,
          ME,
          '2026-10-01T11:00:00Z',
          `No location here\n<!-- pr-review: finding=r1-1 -->\n\n<!-- pr-review: head=${H1} base=${B1} -->`,
        ),
      ]
      const r = parseReviewState({ reviews: rv, comments: [], me: ME, author: AUTHOR })
      expect(r.findings[0]).toMatchObject({ path: null, line: null, title: 'No location here' })
    })

    test('round is the highest id round when it exceeds the marker count', () => {
      const rv = [
        review(5, ME, '2026-10-01T11:00:00Z', `x\n<!-- pr-review: head=${H1} base=${B1} -->`),
      ]
      const cm = [inline(9, ME, '2026-10-01T11:00:00Z', 'T\n<!-- pr-review: finding=r4-2 -->')]
      expect(parseReviewState({ reviews: rv, comments: cm, me: ME, author: AUTHOR }).round).toBe(4)
    })

    test('no marker of ours: head and base null, round 0, no findings', () => {
      const r = parseReviewState({ reviews: [reviews[0]!], comments: [], me: ME, author: AUTHOR })
      expect(r).toEqual({ head: null, base: null, round: 0, findings: [] })
    })

    test('logins compare case-insensitively', () => {
      const r = parseReviewState({ reviews, comments, me: 'REVIEW-BOT', author: 'Alice' })
      expect(r.findings[0]!.status).toBe('fixed')
    })

    test('parseJsonArrays accepts one array, concatenated arrays and a slurped array of arrays', () => {
      const a = [{ id: 1, body: 'has ] and [ and "quote\\" in it' }]
      const b = [{ id: 2 }]
      expect(parseJsonArrays(JSON.stringify(a))).toEqual(a)
      expect(parseJsonArrays(JSON.stringify(a) + JSON.stringify(b))).toEqual([...a, ...b])
      expect(parseJsonArrays(JSON.stringify(a) + '\n' + JSON.stringify(b) + '\n')).toEqual([
        ...a,
        ...b,
      ])
      expect(parseJsonArrays(JSON.stringify([a, b]))).toEqual([...a, ...b])
      expect(parseJsonArrays('[]')).toEqual([])
      expect(() => parseJsonArrays('[{')).toThrow()
    })

    test('parseJsonArrays reads gh 2.45 spliced pages with an empty first page', () => {
      expect(parseJsonArrays('[,{"id":1}]')).toEqual([{ id: 1 }])
    })

    test('parseJsonArrays refuses empty text, a non-list page and a non-object item', () => {
      expect(() => parseJsonArrays('')).toThrow(/empty/)
      expect(() => parseJsonArrays('  \n')).toThrow(/empty/)
      expect(() => parseJsonArrays('{"message":"Not Found"}')).toThrow(/not a list/)
      expect(() => parseJsonArrays('[{"id":1}]{"message":"Not Found"}')).toThrow(/not a list/)
      expect(() => parseJsonArrays('null')).toThrow(/not a list/)
      expect(() => parseJsonArrays('[1,2]')).toThrow(/not an object/)
      expect(() => parseJsonArrays('[[{"id":1}],[null]]')).toThrow(/not an object/)
      expect(() => parseJsonArrays('not json')).toThrow(/not the JSON/)
    })

    test('from-pr subcommand prints the rebuild input, writes --out, and feeds rebuild', () => {
      const fx = fixture()
      const rf = join(fx.dir, 'reviews.json')
      const cf = join(fx.dir, 'comments.json')
      writeFileSync(rf, JSON.stringify(reviews.slice(0, 1)) + JSON.stringify(reviews.slice(1)))
      writeFileSync(cf, JSON.stringify([comments]))
      const args = [
        'from-pr',
        '7',
        '--reviews',
        rf,
        '--comments',
        cf,
        '--me',
        ME,
        '--author',
        AUTHOR,
      ]
      const r = run(fx.clone, ...args)
      expect(r.code).toBe(0)
      expect(r.json.round).toBe(2)
      const out = join(fx.dir, 'from-pr.json')
      const w = run(fx.clone, ...args, '--out', out)
      expect(w.json).toEqual({ written: out, round: 2, findings: 3 })
      expect(run(fx.clone, 'rebuild', '7', '--from', out).code).toBe(0)
      const read = run(fx.clone, 'read', '7').json.state
      expect(read.round).toBe(2)
      expect(read.head).toBe(H2)
      expect(read.findings.map((f: Finding) => [f.id, f.status])).toEqual([
        ['r1-1', 'fixed'],
        ['r1-2', 'declined'],
        ['r1-3', 'open'],
      ])
    })

    test('from-pr with missing flags exits 2 and an unreadable file exits 1', () => {
      const fx = fixture()
      expect(run(fx.clone, 'from-pr', '7', '--me', ME).code).toBe(2)
      const r = run(
        fx.clone,
        'from-pr',
        '7',
        '--reviews',
        '/nonexistent',
        '--comments',
        '/nonexistent',
        '--me',
        ME,
        '--author',
        AUTHOR,
      )
      expect(r.code).toBe(1)
    })

    test('line prefers original_line; a missing original_line falls back to line', () => {
      const cm = [
        inline(1, ME, '2026-10-01T11:00:00Z', 'T\n<!-- pr-review: finding=r1-1 -->', {
          line: 5,
          original_line: 3,
        }),
        inline(2, ME, '2026-10-01T11:00:00Z', 'T\n<!-- pr-review: finding=r1-2 -->', {
          line: 5,
          original_line: undefined,
        }),
      ]
      const f = parseReviewState({ reviews: [], comments: cm, me: ME, author: AUTHOR }).findings
      expect(f.map((x) => x.line)).toEqual([3, 5])
    })

    test('titles: markdown stripped, Category label dropped, cut to 120', () => {
      const t = (body: string) =>
        parseReviewState({
          reviews: [],
          comments: [
            inline(
              1,
              ME,
              '2026-10-01T11:00:00Z',
              `${body}\n\nlong text\n<!-- pr-review: finding=r1-1 -->`,
            ),
          ],
          me: ME,
          author: AUTHOR,
        }).findings[0]!.title
      expect(t('**Correctness:** the `foo()` call [docs](http://x) is wrong')).toBe(
        'the foo() call docs is wrong',
      )
      expect(t('- Missing coverage: no test for the empty case')).toBe('no test for the empty case')
      expect(t('Plain title')).toBe('Plain title')
      const long = t('x'.repeat(300))
      expect(long.length).toBe(120)
    })

    test('the last marker wins, including a marker quoted earlier in the text', () => {
      const rv = [
        review(
          1,
          ME,
          '2026-10-01T11:00:00Z',
          `quoting <!-- pr-review: head=old base=old -->\n\n<!-- pr-review: head=${H1} base=${B1} -->`,
        ),
      ]
      const cm = [
        inline(
          1,
          ME,
          '2026-10-01T11:00:00Z',
          'T quoting <!-- pr-review: finding=r1-7 -->\n<!-- pr-review: finding=r1-1 -->',
        ),
      ]
      const r = parseReviewState({ reviews: rv, comments: cm, me: ME, author: AUTHOR })
      expect(r.head).toBe(H1)
      expect(r.findings.map((f) => f.id)).toEqual(['r1-1'])
    })

    test('titles keep underscores and stars that are not emphasis', () => {
      const t = (body: string) =>
        parseReviewState({
          reviews: [],
          comments: [
            inline(1, ME, '2026-10-01T11:00:00Z', `${body}\n<!-- pr-review: finding=r1-1 -->`),
          ],
          me: ME,
          author: AUTHOR,
        }).findings[0]!.title
      expect(t('`parse_args` drops MAX_RETRY_COUNT')).toBe('parse_args drops MAX_RETRY_COUNT')
      expect(t('`__init__` skips `*.ts`')).toBe('__init__ skips *.ts')
      expect(t('2 * 3 * 4 is _not_ 25')).toBe('2 * 3 * 4 is not 25')
      expect(t('**`src/*.ts` is __never__ read**')).toBe('src/*.ts is never read')
      expect(t('**Bold that goes on\nto the next line**')).toBe('Bold that goes on')
      expect(t('fn(*args, **kwargs) drops keys')).toBe('fn(*args, **kwargs) drops keys')
      expect(t('**kwargs and **opts are merged')).toBe('**kwargs and **opts are merged')
      expect(t('x ** 2 ** 3 is ***very*** **_big_**')).toBe('x ** 2 ** 3 is very big')
    })

    const inBody = (body: string) =>
      parseReviewState({
        reviews: [review(1, ME, '2026-10-01T11:00:00Z', body)],
        comments: [],
        me: ME,
        author: AUTHOR,
      }).findings.map((f) => [f.path, f.line, f.title])

    test('body findings on adjacent lines keep their own text', () => {
      expect(
        inBody(
          '- src/a.ts:3 First <!-- pr-review: finding=r1-1 -->\n- src/b.ts:4 Second <!-- pr-review: finding=r1-2 -->',
        ),
      ).toEqual([
        ['src/a.ts', 3, 'First'],
        ['src/b.ts', 4, 'Second'],
      ])
    })

    test('text between two markers belongs to the second one, when it has words', () => {
      const mark = (id: string) => `<!-- pr-review: finding=${id} -->`
      expect(
        inBody(`- src/a.ts:3 First ${mark('r1-1')}.\n- src/b.ts:4 Second ${mark('r1-2')}`),
      ).toEqual([
        ['src/a.ts', 3, 'First'],
        ['src/b.ts', 4, 'Second'],
      ])
      expect(inBody(`One ${mark('r1-1')} two ${mark('r1-2')}`)).toEqual([
        [null, null, 'One'],
        [null, null, 'two'],
      ])
      expect(inBody(`Shared ${mark('r1-1')}, ${mark('r1-2')}`)).toEqual([
        [null, null, 'Shared'],
        [null, null, 'Shared'],
      ])
    })

    test('a list with one marker at its end is the detail of the finding above it', () => {
      const end = '<!-- pr-review: finding=r1-1 -->'
      const expected = [['src/a.ts', 3, 'Bad cast']]
      expect(inBody(`**Bad cast**\n- src/a.ts:3\n${end}`)).toEqual(expected)
      expect(inBody(`**Bad cast**\n- \`src/a.ts:3\`\n- It is null ${end}`)).toEqual(expected)
      expect(inBody(`**src/a.ts:3 Bad cast**\n- Why: x\n- Fix: y ${end}`)).toEqual(expected)
      expect(inBody(`- src/a.ts:3 Bad cast\n- src/b.ts:4 passes null ${end}`)).toEqual(expected)
    })

    test.each([
      ['.gitignore:3 Too wide', ['.gitignore', 3, 'Too wide']],
      ['src/a_b/c_d.ts:3-5: Bad cast', ['src/a_b/c_d.ts', 3, 'Bad cast']],
      ['src/a.ts:3–5 Bad cast', ['src/a.ts', 3, 'Bad cast']],
      ['src/__tests__/a.test.ts:12 No case', ['src/__tests__/a.test.ts', 12, 'No case']],
      ['`pkg/__init__.py:3` — No export', ['pkg/__init__.py', 3, 'No export']],
      ['**src/a.ts:3** Too slow', ['src/a.ts', 3, 'Too slow']],
      ['**Correctness:** src/a.ts:3 — Bad cast', ['src/a.ts', 3, 'Bad cast']],
      ['src/a.ts:3 parseAll: returns null', ['src/a.ts', 3, 'parseAll: returns null']],
      ['`src/a.ts:3` **Long title that\ngoes on**', ['src/a.ts', 3, 'Long title that']],
      ['[src/a.ts:3](https://x.test/a) Bad', ['src/a.ts', 3, 'Bad']],
      ['app/(shop)/[id].vue:3 Bad', ['app/(shop)/[id].vue', 3, 'Bad']],
      ['[id].vue:3 Bad', ['[id].vue', 3, 'Bad']],
      ['Leaks (src/a.ts:3) on exit', ['src/a.ts', 3, 'Leaks (src/a.ts:3) on exit']],
      ['`localhost:3000` is in src/a.ts:12', ['src/a.ts', 12, 'localhost:3000 is in src/a.ts:12']],
      ['Step:2 never runs', [null, null, 'Step:2 never runs']],
      ['Calls http://db.test:8080 twice', [null, null, 'Calls http://db.test:8080 twice']],
    ])('body finding location: %s', (text, expected) => {
      expect(inBody(`${text}\n<!-- pr-review: finding=r1-1 -->`)).toEqual([expected])
    })

    test('a reply in either thread of a finding posted twice sets its status', () => {
      const marked = 'T\n<!-- pr-review: finding=r1-1 -->'
      const cm = [
        inline(1, ME, '2026-10-01T11:00:00Z', marked),
        inline(2, ME, '2026-10-01T11:05:00Z', marked),
        inline(3, AUTHOR, '2026-10-01T12:00:00Z', 'fixed in abc1234', { in_reply_to_id: 2 }),
      ]
      const { findings } = parseReviewState({ reviews: [], comments: cm, me: ME, author: AUTHOR })
      expect(findings).toHaveLength(1)
      expect(findings[0]).toMatchObject({
        status: 'fixed',
        comment: comments[0]!.html_url.replace('101', '1'),
      })
    })

    test('fixed in accepts a backticked sha', () => {
      const cm = [
        inline(1, ME, '2026-10-01T11:00:00Z', 'T\n<!-- pr-review: finding=r1-1 -->'),
        inline(2, AUTHOR, '2026-10-01T12:00:00Z', 'fixed in `abc1234`', { in_reply_to_id: 1 }),
      ]
      const f = parseReviewState({ reviews: [], comments: cm, me: ME, author: AUTHOR }).findings[0]
      expect(f).toMatchObject({ status: 'fixed', fixedIn: 'abc1234' })
    })
  })

  describe('outside a git repository', () => {
    test('--remote <url> works from a non-git cwd using a cached bare repo', () => {
      const fx = fixture()
      const nogit = join(root, `nogit-${entry.name.replace(/\W/g, '')}`)
      mkdirSync(nogit, { recursive: true })
      const tmp = join(root, `tmpdir-${entry.name.replace(/\W/g, '')}`)
      mkdirSync(tmp, { recursive: true })
      const env = { ...GIT_ENV, TMPDIR: tmp, GIT_CEILING_DIRECTORIES: root }
      const go = (...a: string[]) => entry.run([...a, '--remote', fx.bare], { cwd: nogit, env })
      expect(go('read', '7').json).toEqual({ exists: false })
      expect(go('claim', '7', '--owner', 'a').code).toBe(0)
      expect(go('release', '7', '--owner', 'a').json).toEqual({ released: true })
      expect(git(fx.bare, 'for-each-ref', '--format=%(refname)', 'refs/pr-review')).toBe(
        'refs/pr-review/7',
      )
      expect(go('archive', '8').json.archived).toBe(false)
    })

    describe.skipIf(process.getuid === undefined)('the cache folder', () => {
      function shared() {
        const fx = fixture()
        const nogit = join(fx.dir, 'nogit')
        const tmp = join(fx.dir, 'tmp')
        mkdirSync(nogit)
        mkdirSync(tmp)
        const env = { ...GIT_ENV, TMPDIR: tmp, GIT_CEILING_DIRECTORIES: root }
        const go = (extra: Record<string, string> = {}) =>
          entry.run(['read', '7', '--remote', fx.bare], { cwd: nogit, env: { ...env, ...extra } })
        const cache = () => join(tmp, readdirSync(tmp)[0]!)
        return { fx, nogit, tmp, go, cache }
      }
      const REFUSED = 'is not a private folder of this user'

      test('is private, whatever core.sharedRepository says', () => {
        const { fx, tmp, go, cache } = shared()
        const config = join(fx.dir, 'gitconfig')
        writeFileSync(config, '[core]\n\tsharedRepository = group\n')
        // a TMPDIR that nobody has made yet
        rmdirSync(tmp)
        for (let i = 0; i < 2; i++) {
          expect(go({ GIT_CONFIG_GLOBAL: config }).code).toBe(0)
          expect(statSync(cache()).mode & 0o777).toBe(0o700)
        }
      })

      test('is refused when others can open it, or when it is a link', () => {
        const { fx, go, cache } = shared()
        expect(go().code).toBe(0)
        const dir = cache()
        chmodSync(dir, 0o750)
        expect(go()).toMatchObject({ code: 1 })
        expect(go().json.error).toContain(REFUSED)
        rmSync(dir, { recursive: true })
        const target = join(fx.dir, 'target')
        mkdirSync(target, { mode: 0o700 })
        symlinkSync(target, dir)
        expect(go().json.error).toContain(REFUSED)
      })

      test('is refused when another user owns it, and is under the TMPDIR of this process', () => {
        const { nogit, tmp } = shared()
        const uid = process.getuid!()
        vi.stubEnv('TMPDIR', relative(process.cwd(), tmp))
        vi.stubEnv('GIT_CEILING_DIRECTORIES', root)
        const getuid = vi.spyOn(process, 'getuid')
        try {
          expect(openGit(nogit).env).toEqual({ GIT_DIR: join(tmp, `review-state-git-${uid}`) })
          // A folder of this user, looked at as the next user.
          getuid.mockReturnValue(uid + 1)
          expect(() => openGit(nogit)).toThrow(REFUSED)
        } finally {
          getuid.mockRestore()
          vi.unstubAllEnvs()
        }
      })
    })
  })

  describe('rebuild keeps what the state already has', () => {
    test('recorded titles and full fix shas survive a rebuild; new ids take from-pr values', () => {
      const fx = fixture()
      const full = 'd'.repeat(40)
      const rec = (title: string) => ({ path: 'a.ts', line: 1, title })
      run(
        fx.clone,
        'record',
        '7',
        '--owner',
        'a',
        '--head',
        'h',
        '--base',
        'b',
        '--findings',
        findingsFile(fx.dir, [rec('short one'), rec('short two')]),
      )
      run(fx.clone, 'answer', '7', '--id', 'r1-1', '--status', 'fixed', '--fixed-in', full)
      const from = join(fx.dir, 'rb.json')
      writeFileSync(
        from,
        JSON.stringify({
          head: 'h',
          base: 'b',
          round: 1,
          findings: [
            { id: 'r1-1', title: 'LONG EXCERPT one', status: 'fixed', fixedIn: 'ddddddd' },
            { id: 'r1-2', title: 'LONG EXCERPT two', status: 'open' },
            { id: 'r1-3', title: 'only on the PR', status: 'fixed', fixedIn: 'eeeeeee' },
          ],
        }),
      )
      expect(run(fx.clone, 'rebuild', '7', '--from', from).code).toBe(0)
      const f = run(fx.clone, 'read', '7').json.state.findings
      expect(f.map((x: Finding) => x.title)).toEqual(['short one', 'short two', 'only on the PR'])
      expect(f[0].fixedIn).toBe(full) // short prefix of the stored full sha
      expect(f[2].fixedIn).toBe('eeeeeee') // no stored value: the parsed one stands
    })

    test('a differing sha is not replaced by the stored one', () => {
      const fx = fixture()
      run(
        fx.clone,
        'record',
        '7',
        '--owner',
        'a',
        '--head',
        'h',
        '--base',
        'b',
        '--findings',
        findingsFile(fx.dir, [{ path: 'a.ts', line: 1, title: 't' }]),
      )
      run(
        fx.clone,
        'answer',
        '7',
        '--id',
        'r1-1',
        '--status',
        'fixed',
        '--fixed-in',
        'a'.repeat(40),
      )
      const from = join(fx.dir, 'rb.json')
      writeFileSync(
        from,
        JSON.stringify({ findings: [{ id: 'r1-1', status: 'fixed', fixedIn: 'bbbbbbb' }] }),
      )
      run(fx.clone, 'rebuild', '7', '--from', from)
      expect(run(fx.clone, 'read', '7').json.state.findings[0].fixedIn).toBe('bbbbbbb')
    })
  })
}
