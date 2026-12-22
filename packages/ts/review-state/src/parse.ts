/**
 * `from-pr`: rebuild input from what GitHub returned for a PR. Pure; no git, no network.
 */

import { parseJsonPages } from '@osdlc/typed-gh'

const isRecord = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x)

/** The parts of a REST review that {@link parseReviewState} reads. */
export interface RestReview {
  id?: number
  user?: { login?: string | null } | null
  body?: string | null
  submitted_at?: string | null
  html_url?: string | null
}

/** The parts of a REST inline review comment that {@link parseReviewState} reads. */
export interface RestReviewComment {
  id: number
  user?: { login?: string | null } | null
  body?: string | null
  created_at?: string | null
  path?: string | null
  line?: number | null
  original_line?: number | null
  in_reply_to_id?: number | null
  html_url?: string | null
}

/** One finding of the `rebuild --from` object. */
export interface RebuiltFinding {
  id: string
  path: string | null
  line: number | null
  title: string
  comment: string | null
  status: 'open' | 'fixed' | 'declined'
  reason: string | null
  fixedIn: string | null
}

export interface RebuildInput {
  head: string | null
  base: string | null
  round: number
  findings: RebuiltFinding[]
}

/**
 * The elements of a REST list as `gh api --paginate` prints it on any gh version (read with
 * typed-gh's `parseJsonPages`), or as a `--slurp`ped array of arrays, in one flat array.
 * From a gh before 2.45, which prints pages one after another, output cut between two pages
 * reads as complete, so check gh's exit code too.
 *
 * @throws When the text is empty (gh prints `[]` for an empty list, so empty text is a failed
 *   read), is not JSON, is cut short inside a page, holds a top-level value that is not an array
 *   (such as the error body gh prints for a failed read), or holds an item that is not an object.
 */
export function parseJsonArrays(text: string): unknown[] {
  if (text.trim() === '') throw new Error('empty, where gh prints at least `[]`')
  const pages = parseJsonPages(text)
  if (pages === null) throw new Error('not the JSON `gh api --paginate` prints, or cut short')
  if (!pages.every(Array.isArray)) throw new Error('holds a value that is not a list')
  const items = pages.flat(Infinity) as unknown[]
  if (!items.every(isRecord)) throw new Error('holds an item that is not an object')
  return items
}

const REVIEW_MARKER = /<!--\s*pr-review:\s*head=(\S+)\s+base=(\S+)[^>]*-->/g
const FINDING_MARKER = /<!--\s*pr-review:\s*finding=(r\d+-\d+)\s*-->/g
const idRound = (id: string): number => Number(/^r(\d+)-/.exec(id)![1])
const timeOf = (x: { submitted_at?: string | null; created_at?: string | null }): number =>
  Date.parse(x.submitted_at ?? x.created_at ?? '') || 0

/** Drop the comment signature (`<sub>..</sub>`) and every HTML comment from a body. */
function stripSignature(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<sub>[\s\S]*?<\/sub>/g, '')
    .trim()
}

/**
 * A finding's title: its first non-empty line with list bullets, emphasis, code ticks and links
 * removed, a leading `Category:` label dropped, cut to 120 characters.
 */
function firstLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim()) ?? ''
  const plain = line
    .trim()
    .replace(/^(?:[-*]|\d+\.)\s+/, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]+/g, '')
    .trim()
    .replace(/^[A-Za-z][A-Za-z /-]{0,29}:\s+/, '')
  return plain.length > 120 ? `${plain.slice(0, 119).trimEnd()}…` : plain
}

/**
 * Build the `rebuild --from` object from a PR's reviews and inline comments.
 * `me` is our login (reviews and findings are ours); replies from `me` or `author` answer findings.
 */
export function parseReviewState(input: {
  reviews: readonly RestReview[]
  comments: readonly RestReviewComment[]
  me: string
  author: string
}): RebuildInput {
  const { reviews, comments, me, author } = input
  const eq = (a: string | null | undefined, b: string | null | undefined): boolean =>
    (a ?? '').toLowerCase() === (b ?? '').toLowerCase()
  const ours = reviews.filter((r) => eq(r.user?.login, me))
  const marked = ours
    .flatMap((r) => {
      const m = [...(r.body ?? '').matchAll(REVIEW_MARKER)].at(-1)
      return m ? [{ r, head: m[1]!, base: m[2]! }] : []
    })
    .sort((a, b) => timeOf(a.r) - timeOf(b.r))
  const newest = marked.at(-1)

  const found = new Map<string, RebuiltFinding>() // id -> finding; an inline comment wins over a review body

  // Inline findings: top-level comments of ours carrying a finding marker.
  const threadRoot = new Map<number, string>() // comment id -> finding id
  for (const c of comments) {
    if (!eq(c.user?.login, me) || (c.in_reply_to_id ?? null) !== null) continue
    const m = [...(c.body ?? '').matchAll(FINDING_MARKER)].at(-1)
    if (!m || found.has(m[1]!)) continue
    threadRoot.set(c.id, m[1]!)
    found.set(m[1]!, {
      id: m[1]!,
      path: c.path ?? null,
      line: c.original_line ?? c.line ?? null,
      title: firstLine(stripSignature((c.body ?? '').slice(0, m.index))),
      comment: c.html_url ?? null,
      status: 'open',
      reason: null,
      fixedIn: null,
    })
  }

  // Findings in a review body: the paragraph in front of each marker.
  for (const r of ours) {
    const body = r.body ?? ''
    for (const m of body.matchAll(FINDING_MARKER)) {
      if (found.has(m[1]!)) continue
      const before = stripSignature(body.slice(0, m.index))
      const para = before.split(/\n\s*\n/).at(-1) ?? ''
      const loc = /`?([^\s`:]+\.[A-Za-z0-9]+):(\d+)`?/.exec(para)
      const title = firstLine(para)
        .replace(/^`?[^\s`:]+\.[A-Za-z0-9]+:\d+`?\s*[:—–-]*\s*/, '')
        .trim()
      found.set(m[1]!, {
        id: m[1]!,
        path: loc ? loc[1]! : null,
        line: loc ? Number(loc[2]) : null,
        title,
        comment: r.html_url ?? null,
        status: 'open',
        reason: null,
        fixedIn: null,
      })
    }
  }

  // Replies decide status. The latest answering reply from us or the author wins.
  const replies = comments
    .filter(
      (c) =>
        c.in_reply_to_id != null &&
        threadRoot.has(c.in_reply_to_id) &&
        (eq(c.user?.login, me) || eq(c.user?.login, author)),
    )
    .sort((a, b) => timeOf(a) - timeOf(b) || a.id - b.id)
  for (const c of replies) {
    const f = found.get(threadRoot.get(c.in_reply_to_id!)!)!
    const text = stripSignature(c.body ?? '')
    const declined = /^declined:\s*([\s\S]*)$/i.exec(text)
    const fixed = /^fixed in\s+`?([0-9a-f]{7,40})\b/i.exec(text)
    if (declined) {
      f.status = 'declined'
      f.reason = declined[1]!.split(/\n\s*\n/)[0]!.trim() || null
      f.fixedIn = null
    } else if (fixed) {
      f.status = 'fixed'
      f.fixedIn = fixed[1]!
      f.reason = null
    }
  }

  const findings = [...found.values()].sort((a, b) => {
    const [ra, ia] = a.id.slice(1).split('-').map(Number) as [number, number]
    const [rb, ib] = b.id.slice(1).split('-').map(Number) as [number, number]
    return ra - rb || ia - ib
  })
  const round = Math.max(marked.length, ...findings.map((f) => idRound(f.id)))
  return {
    head: newest?.head ?? null,
    base: newest?.base ?? null,
    round,
    findings,
  }
}
