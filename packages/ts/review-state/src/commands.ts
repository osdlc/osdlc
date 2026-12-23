/**
 * The state commands: `read`, `claim`, `record`, `answer`, `release`, `rebuild`, `archive`. Each
 * takes the {@link Store}, the PR number and already-parsed arguments, and returns the JSON value
 * the CLI prints. Argument parsing and file reading live in `cli.ts`.
 */
import { Exit } from './exit.ts'
import { isRecord } from './schema.ts'
import {
  archiveRef,
  casDelete,
  casPush,
  commitState,
  emptyState,
  fetchState,
  liveRef,
  mutate,
  readState,
  refuseForeignClaim,
  type Claim,
  type Finding,
  type ReviewState,
  type Store,
} from './store.ts'

const optStr = (x: unknown): boolean => x === undefined || x === null || typeof x === 'string'
const optInt = (x: unknown): boolean => x === undefined || x === null || Number.isInteger(x)
/** The text fields of a `rebuild --from` finding, each a string or null. */
const TEXT_KEYS = ['path', 'title', 'comment', 'reason', 'fixedIn'] as const

/** One finding as `record` takes it: ids and status are assigned here, never given. */
export interface RecordInput {
  path?: string | null
  line?: number | null
  title?: string | null
  comment?: string | null
}

/** One finding as `rebuild --from` takes it. */
export interface RebuildFindingInput {
  id: string
  path?: string | null
  line?: number | null
  title?: string | null
  comment?: string | null
  status?: 'open' | 'fixed' | 'declined'
  reason?: string | null
  fixedIn?: string | null
}

export interface RebuildSource {
  head?: string | null
  base?: string | null
  round?: number | null
  findings?: RebuildFindingInput[]
}

export function read(
  s: Store,
  pr: string,
): { exists: false } | { exists: true; commit: string; state: ReviewState } {
  const fetched = fetchState(s, liveRef(pr))
  const state = readState(fetched)
  return state && fetched ? { exists: true, commit: fetched.sha, state } : { exists: false }
}

export function claim(
  s: Store,
  pr: string,
  args: { owner: string; staleMs: number },
): { claimed: true; tookOver: Claim | null; claim: Claim } {
  return mutate(s, pr, 'claim', (cur) => {
    const state = cur ?? emptyState(Number(pr))
    const c = state.claim
    refuseForeignClaim(state, args.owner, args.staleMs)
    const tookOver = c && c.owner !== args.owner ? c : null
    state.claim = { owner: args.owner, at: new Date().toISOString() }
    return { state, out: { claimed: true as const, tookOver, claim: state.claim } }
  })
}

/** Check the shape `record` takes; throws exit 1 naming the first bad entry. */
export function checkRecordInput(input: unknown): RecordInput[] {
  if (!Array.isArray(input)) throw new Exit(1, 'findings file must be a JSON array')
  input.forEach((f: unknown, i) => {
    const o = isRecord(f) ? f : null
    if (
      !o ||
      !optStr(o['path']) ||
      !optStr(o['title']) ||
      !optStr(o['comment']) ||
      !optInt(o['line'])
    ) {
      throw new Exit(
        1,
        `findings[${i}] must be an object with string path/title/comment and integer line`,
      )
    }
  })
  return input as RecordInput[]
}

// record keeps the claim: the caller still holds the PR until the review is posted, then releases.
export function record(
  s: Store,
  pr: string,
  args: { owner: string; head: string; base: string; staleMs: number; findings: RecordInput[] },
): { round: number; ids: { index: number; id: string }[] } {
  return mutate(s, pr, 'record', (cur) => {
    refuseForeignClaim(cur, args.owner, args.staleMs)
    const state = cur ?? emptyState(Number(pr))
    state.round += 1
    state.head = args.head
    state.base = args.base
    const ids = args.findings.map((f, i) => {
      const id = `r${state.round}-${i + 1}`
      state.findings.push({
        id,
        round: state.round,
        path: f.path ?? null,
        line: f.line ?? null,
        title: f.title ?? '',
        comment: f.comment ?? null,
        status: 'open',
        reason: null,
        fixedIn: null,
      })
      return { index: i, id }
    })
    return { state, out: { round: state.round, ids } }
  })
}

export function answer(
  s: Store,
  pr: string,
  args: { id: string; status: 'fixed' | 'declined'; reason?: string; fixedIn?: string },
): { id: string; status: string } {
  return mutate(s, pr, `answer ${args.id}`, (cur) => {
    const f = cur?.findings.find((x) => x.id === args.id)
    if (!cur || !f) throw new Exit(1, `unknown finding ${args.id}`)
    f.status = args.status
    f.reason = args.reason ?? null
    f.fixedIn = args.fixedIn ?? null
    return { state: cur, out: { id: f.id, status: f.status } }
  })
}

export function release(s: Store, pr: string, args: { owner: string }): { released: boolean } {
  return mutate<{ released: boolean }>(s, pr, 'release', (cur) => {
    if (!cur?.claim || cur.claim.owner !== args.owner) return { out: { released: false } }
    cur.claim = null
    return { state: cur, out: { released: true } }
  })
}

/** Check the shape `rebuild --from` takes; throws exit 1 naming the first bad entry. */
export function checkRebuildSource(src: unknown): RebuildSource {
  if (!isRecord(src) || (src['findings'] !== undefined && !Array.isArray(src['findings']))) {
    throw new Exit(1, 'rebuild file must be an object with a findings array')
  }
  if (!optStr(src['head']) || !optStr(src['base'])) {
    throw new Exit(1, 'rebuild file: head and base must be strings')
  }
  const round = src['round']
  if (
    round !== undefined &&
    round !== null &&
    !(Number.isSafeInteger(round) && (round as number) >= 0)
  ) {
    throw new Exit(1, 'rebuild file: round must be a non-negative integer')
  }
  const input = (src['findings'] ?? []) as unknown[]
  const seen = new Set<string>()
  input.forEach((f, i) => {
    const o = isRecord(f) ? f : null
    if (!o || typeof o['id'] !== 'string' || !/^r\d+-\d+$/.test(o['id'])) {
      throw new Exit(1, `findings[${i}] needs an id like r2-1`)
    }
    const status = o['status']
    if (status !== undefined && !['open', 'fixed', 'declined'].includes(status as string)) {
      throw new Exit(1, `findings[${i}].status must be open, fixed or declined`)
    }
    if (!TEXT_KEYS.every((k) => optStr(o[k])) || !optInt(o['line'])) {
      throw new Exit(1, `findings[${i}] must have string ${TEXT_KEYS.join('/')} and integer line`)
    }
    // `answer` changes the first finding with an id, so a second one could never be closed.
    if (seen.has(o['id'])) throw new Exit(1, `findings[${i}]: duplicate id ${o['id']}`)
    seen.add(o['id'])
  })
  return src as RebuildSource
}

export function rebuild(
  s: Store,
  pr: string,
  src: RebuildSource,
): { rebuilt: true; round: number; findings: number } {
  const input = src.findings ?? []
  return mutate(
    s,
    pr,
    'rebuild',
    (cur) => {
      // A finding the state already has keeps its recorded title (from-pr's is a body excerpt)
      // and its full fix sha when the rebuilt one is a prefix of it (a reply may say 7 chars).
      const prior = new Map((cur?.findings ?? []).map((x) => [x.id, x]))
      const findings: Finding[] = input.map((f) => {
        const p = prior.get(f.id)
        const keepSha =
          p?.fixedIn && f.fixedIn && p.fixedIn.toLowerCase().startsWith(f.fixedIn.toLowerCase())
        return {
          id: f.id,
          round: Number(/^r(\d+)-/.exec(f.id)![1]),
          path: f.path ?? null,
          line: f.line ?? null,
          title: p?.title || (f.title ?? ''),
          comment: f.comment ?? null,
          status: f.status ?? 'open',
          reason: f.reason ?? null,
          fixedIn: keepSha ? p.fixedIn : (f.fixedIn ?? null),
        }
      })
      const state: ReviewState = {
        ...emptyState(Number(pr)),
        head: src.head ?? null,
        base: src.base ?? null,
        // Never below the highest round in an id, or a later record would reuse ids.
        round: Math.max(src.round ?? 0, ...findings.map((f) => f.round)),
        claim: cur?.claim ?? null,
        findings,
      }
      return {
        state,
        out: { rebuilt: true as const, round: state.round, findings: findings.length },
      }
    },
    { tolerant: true },
  )
}

export function archive(
  s: Store,
  pr: string,
): { archived: false; reason: string } | { archived: true; ref: string; commit: string } {
  for (let attempt = 0; attempt < 2; attempt++) {
    const old = fetchState(s, liveRef(pr))
    if (!old) return { archived: false, reason: 'no live state' }
    const dest = archiveRef(pr)
    // An earlier archive keeps its history as the second parent.
    const prior = fetchState(s, dest)?.sha ?? null
    const sha = commitState(s, readState(old)!, [old.sha, prior], `archive #${pr}`)
    if (!casPush(s, dest, prior, sha)) continue
    // The live ref is deleted only if nobody wrote to it since we read it.
    if (!casDelete(s, liveRef(pr), old.sha)) continue
    return { archived: true, ref: dest, commit: sha }
  }
  throw new Exit(3, `lost the race archiving #${pr} twice`)
}
