/**
 * The typed shapes an agent step returns, with strict validators.
 *
 * - findings: `{ findings: [{ severity, file, line?, claim, why }] }`. One invalid entry, an unknown
 *   key, or a `file` outside the diff fails the whole reply. Ids are assigned when findings are
 *   recorded, so an `id` here is an unknown key.
 * - answers: `{ answers: [{ id, action, reply }] }`. An unknown, missing or duplicate id fails the
 *   whole reply.
 *
 * Validators return every problem found, not the first, so a caller can send them back to the agent
 * in one round. Pure: no git, no network, no filesystem.
 */
import type { Severity } from '@osdlc/rule-review'

/** The severities of a finding. `satisfies` ties the list to `Severity`; the type import is erased, so the bundle carries no dependency. */
export const SEVERITIES = ['violation', 'tension', 'drift'] as const satisfies readonly Severity[]
export type FindingSeverity = Severity

export const ANSWER_ACTIONS = ['fixed', 'declined', 'answered'] as const
export type AnswerAction = (typeof ANSWER_ACTIONS)[number]

export interface TypedFinding {
  severity: FindingSeverity
  file: string
  line?: number
  claim: string
  why: string
}

export interface TypedAnswer {
  id: string
  action: AnswerAction
  reply: string
}

export type Validated<T> = { ok: true; value: T } | { ok: false; errors: string[] }

export const isRecord = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x)
const nonEmpty = (x: unknown): x is string => typeof x === 'string' && x.trim() !== ''

/** Errors for a key of `o` that is not in `allowed`. */
function unknownKeys(o: Record<string, unknown>, allowed: readonly string[], at: string): string[] {
  return Object.keys(o)
    .filter((k) => !allowed.includes(k))
    .map((k) => `${at}: unknown key "${k}"`)
}

const ESCAPES: Record<string, number> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  '\\': 92,
}

/** A path as git prints it: C-quoted when it holds a quote, a backslash, a control character or a non-ASCII byte. */
function unquotePath(printed: string): string {
  const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(printed)
  if (quoted === null) return printed
  const bytes: number[] = []
  for (const [part, octal, letter] of quoted[1]!.matchAll(/\\([0-7]{3})|\\(.)|[^\\]+/g)) {
    if (octal !== undefined) bytes.push(parseInt(octal, 8))
    else if (letter !== undefined) bytes.push(ESCAPES[letter] ?? letter.charCodeAt(0))
    else bytes.push(...new TextEncoder().encode(part))
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

/** The path of a `diff --git a/<path> b/<path>` line, or null when its two paths differ (a rename). */
function gitHeaderPath(line: string): string | null {
  const names = line.slice('diff --git '.length)
  const quoted = /^("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*")$/.exec(names)
  // Unquoted paths may hold spaces, but equal ones split the line in the middle.
  const middle = (names.length - 1) / 2
  const before = unquotePath(quoted ? quoted[1]! : names.slice(0, middle)).replace(/^a\//, '')
  const after = unquotePath(quoted ? quoted[2]! : names.slice(middle + 1)).replace(/^b\//, '')
  return before === after ? after : null
}

/**
 * The files a unified diff touches: each `+++ b/<path>` path, or for a deleted file its
 * `--- a/<path>` path. A file that git lists without those lines counts too: a rename or a copy by
 * its new path, and a mode change, a binary file or an empty file by its path. Paths are
 * repo-relative and unquoted, as findings give them.
 */
export function diffFiles(diff: string): Set<string> {
  const files = new Set<string>()
  let oldPath: string | null = null
  // The path from a file's git header, until its `+++` line, if any, gives the same one.
  let headerPath: string | null = null
  // Between a `diff --git` line and the file's content; a mail patch's message is outside it.
  let inGitHeader = false
  const endFile = (): void => {
    if (headerPath !== null) files.add(headerPath)
    headerPath = null
  }
  // Lines left in the current hunk. A removed `-- x` or an added `++ x` looks like a file header.
  let oldLeft = 0
  let newLeft = 0
  for (const raw of diff.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (oldLeft > 0 || newLeft > 0) {
      const mark = line[0] ?? ' '
      if (' -+\\'.includes(mark)) {
        if (mark === ' ' || mark === '-') oldLeft--
        if (mark === ' ' || mark === '+') newLeft--
        continue
      }
      // Not a hunk line: the counts were wrong, so read it as a header.
      oldLeft = newLeft = 0
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
    if (hunk) {
      inGitHeader = false
      oldLeft = Number(hunk[1] ?? 1)
      newLeft = Number(hunk[2] ?? 1)
    } else if (line.startsWith('diff --git ')) {
      endFile()
      inGitHeader = true
      headerPath = gitHeaderPath(line)
    } else if (inGitHeader && /^(?:rename|copy) to /.test(line)) {
      headerPath = unquotePath(line.slice(line.indexOf(' to ') + 4))
    } else if (line.startsWith('--- ')) {
      const p = unquotePath(line.slice(4).replace(/\t.*$/, ''))
      oldPath = p === '/dev/null' ? null : p.replace(/^a\//, '')
    } else if (line.startsWith('+++ ')) {
      const p = unquotePath(line.slice(4).replace(/\t.*$/, ''))
      if (p === '/dev/null') {
        if (oldPath !== null) files.add(oldPath)
      } else files.add(p.replace(/^b\//, ''))
      oldPath = headerPath = null
    }
  }
  endFile()
  return files
}

/** Validate a findings reply against the diff its `file`s must point into. */
export function validateFindings(
  input: unknown,
  files: ReadonlySet<string>,
): Validated<TypedFinding[]> {
  if (!isRecord(input))
    return { ok: false, errors: ['reply must be an object with a findings array'] }
  const errors = unknownKeys(input, ['findings'], 'reply')
  const list = input['findings']
  if (!Array.isArray(list)) {
    return { ok: false, errors: [...errors, 'findings must be an array'] }
  }
  const out: TypedFinding[] = []
  list.forEach((f: unknown, i) => {
    const at = `findings[${i}]`
    if (!isRecord(f)) {
      errors.push(`${at}: must be an object`)
      return
    }
    errors.push(...unknownKeys(f, ['severity', 'file', 'line', 'claim', 'why'], at))
    if (!SEVERITIES.includes(f['severity'] as FindingSeverity))
      errors.push(`${at}: severity must be one of ${SEVERITIES.join(', ')}`)
    if (!nonEmpty(f['file'])) errors.push(`${at}: file must be a non-empty string`)
    else if (!files.has(f['file'])) errors.push(`${at}: file "${f['file']}" is not in the diff`)
    const line = f['line']
    if (line !== undefined && !(Number.isInteger(line) && (line as number) > 0))
      errors.push(`${at}: line must be a positive integer`)
    if (!nonEmpty(f['claim'])) errors.push(`${at}: claim must be a non-empty string`)
    if (!nonEmpty(f['why'])) errors.push(`${at}: why must be a non-empty string`)
    out.push(f as unknown as TypedFinding)
  })
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: out }
}

/** Validate an answers reply against the ids of the open items it must cover, each exactly once. */
export function validateAnswers(
  input: unknown,
  itemIds: readonly string[],
): Validated<TypedAnswer[]> {
  if (!isRecord(input))
    return { ok: false, errors: ['reply must be an object with an answers array'] }
  const errors = unknownKeys(input, ['answers'], 'reply')
  const list = input['answers']
  if (!Array.isArray(list)) {
    return { ok: false, errors: [...errors, 'answers must be an array'] }
  }
  const known = new Set(itemIds)
  const seen = new Set<string>()
  const out: TypedAnswer[] = []
  list.forEach((a: unknown, i) => {
    const at = `answers[${i}]`
    if (!isRecord(a)) {
      errors.push(`${at}: must be an object`)
      return
    }
    errors.push(...unknownKeys(a, ['id', 'action', 'reply'], at))
    const id = a['id']
    if (!nonEmpty(id)) errors.push(`${at}: id must be a non-empty string`)
    else if (!known.has(id)) errors.push(`${at}: id "${id}" is not an open item`)
    else if (seen.has(id)) errors.push(`${at}: duplicate id "${id}"`)
    else seen.add(id)
    if (!ANSWER_ACTIONS.includes(a['action'] as AnswerAction))
      errors.push(`${at}: action must be one of ${ANSWER_ACTIONS.join(', ')}`)
    if (!nonEmpty(a['reply'])) errors.push(`${at}: reply must be a non-empty string`)
    out.push(a as unknown as TypedAnswer)
  })
  for (const id of itemIds) if (!seen.has(id)) errors.push(`item "${id}" has no answer`)
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: out }
}

/** The item ids a caller passes with `--items`: a JSON array of non-empty strings. */
export function parseItemIds(input: unknown): Validated<string[]> {
  if (!Array.isArray(input) || !input.every(nonEmpty))
    return { ok: false, errors: ['items must be a JSON array of non-empty id strings'] }
  return { ok: true, value: input }
}
