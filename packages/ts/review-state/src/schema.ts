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

/**
 * The files a unified diff touches: each `+++ b/<path>` path, or for a deleted file its
 * `--- a/<path>` path. Paths are repo-relative, as findings give them.
 */
export function diffFiles(diff: string): Set<string> {
  const files = new Set<string>()
  const unquote = (p: string): string => (p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1) : p)
  let oldPath: string | null = null
  for (const line of diff.split('\n')) {
    if (line.startsWith('--- ')) {
      const p = unquote(line.slice(4).replace(/\t.*$/, ''))
      oldPath = p === '/dev/null' ? null : p.replace(/^a\//, '')
    } else if (line.startsWith('+++ ')) {
      const p = unquote(line.slice(4).replace(/\t.*$/, ''))
      if (p === '/dev/null') {
        if (oldPath !== null) files.add(oldPath)
      } else files.add(p.replace(/^b\//, ''))
      oldPath = null
    }
  }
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
