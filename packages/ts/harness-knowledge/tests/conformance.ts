/**
 * Runs the harness-knowledge conformance suite's cases against this package.
 *
 * `packages/conformance/harness-knowledge/suite.json` is the family's suite, and
 * this package is its reference implementation. `conformance-write.ts` calls
 * {@link outcome} to write each case's `expect` or `error`, and
 * `conformance.test.ts` calls it to check them, so the two cannot drift.
 *
 * Lookups over the shipped file report `basis` without the repository, commit
 * and corpus folder it starts with, so the suite does not change with the
 * commit the data was compiled at.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  AmbiguousValue,
  configDirEnv,
  credentialEnv,
  fact,
  idFor,
  loadKnowledge,
  lookup,
  slugFor,
  type Knowledge,
  type LookupQuery,
} from '@osdlc/harness-knowledge'

// The generator runs under plain Node, which cannot load `src/` (its imports end in `.js`), so
// there both imports read the build. Under Vitest the package name is the source, but `versions`,
// which is not exported, is still the build. Run `pnpm run build` first.
import { compareVersions, isCalendarDate, validVersion, type Versioning } from '../dist/versions.js'

export const SUITE_PATH = join(
  import.meta.dirname,
  '../../../conformance/harness-knowledge/suite.json',
)

export interface Case {
  name: string
  input: Record<string, unknown>
  expect?: Record<string, unknown>
  error?: { kind: string; message?: string }
}

export interface Suite {
  family: string
  reference: string
  referenceVersion: string
  sections: Record<string, { description: string; cases: Case[] }>
}

export function readSuite(): Suite {
  return JSON.parse(readFileSync(SUITE_PATH, 'utf8')) as Suite
}

/** The keys a case may set. */
export const CASE_KEYS = ['name', 'input', 'expect', 'error']

/** Every section this implementation runs, with the keys its `input` may hold. */
export const INPUT_KEYS: Record<string, string[]> = {
  lookup: ['harness', 'subject', 'query'],
  lookup_in: ['knowledge', 'harness', 'subject', 'query'],
  fact: ['harness', 'subject', 'query'],
  harness_ids: ['name'],
  credential_env: ['harness'],
  config_dir_env: ['harness'],
  valid_version: ['version', 'versioning'],
  compare_versions: ['a', 'b', 'versioning'],
  is_calendar_date: ['value'],
}

/** The keys a case may leave out. */
const OPTIONAL_KEYS = ['query']

/**
 * Throws unless `section` is one this implementation runs and `raw` holds only
 * keys that section's `input` may hold, every required one among them.
 */
export function checkInput(section: string, raw: Record<string, unknown>): void {
  const allowed = INPUT_KEYS[section]
  if (allowed === undefined) {
    throw new Error(`the suite has a section this implementation does not know: ${section}`)
  }
  const extra = Object.keys(raw).filter((k) => !allowed.includes(k))
  if (extra.length > 0) throw new Error(`${section}: unknown input keys ${extra.join(', ')}`)
  const missing = allowed.filter((k) => !OPTIONAL_KEYS.includes(k) && !Object.hasOwn(raw, k))
  if (missing.length > 0) throw new Error(`${section}: missing input keys ${missing.join(', ')}`)
}

/** An error a case expects: the kind the suite names, and the message. */
export class CaseError extends Error {
  readonly kind: string
  constructor(kind: string, message: string) {
    super(message)
    this.kind = kind
  }
}

/** Maps what the package throws to the suite's error kinds. */
function kindOf(err: unknown): CaseError {
  if (err instanceof AmbiguousValue) return new CaseError('ambiguous_value', err.message)
  const message = err instanceof Error ? err.message : String(err)
  if (/ is not a \w+ version$/.test(message)) return new CaseError('invalid_version', message)
  throw err
}

function queryOf(input: Record<string, unknown>): LookupQuery {
  return (input['query'] ?? {}) as LookupQuery
}

/** `basis` without the start every link of `knowledge` shares. */
function relativeBasis(knowledge: Knowledge, basis: string): string {
  const k = knowledge.corpus
  const prefix = `https://github.com/${k.repo}/blob/${k.commit}/${k.path}/`
  return basis.startsWith(prefix) ? basis.slice(prefix.length) : basis
}

/** What a case gives: its `expect`. Throws a {@link CaseError} for a case that expects an error. */
export function run(section: string, input: Record<string, unknown>): Record<string, unknown> {
  checkInput(section, input)
  const harness = input['harness'] as string
  const subject = input['subject'] as string
  try {
    switch (section) {
      case 'lookup': {
        const k = loadKnowledge()
        const found = lookup(k, harness, subject, queryOf(input))
        return {
          found: found === undefined ? null : { ...found, basis: relativeBasis(k, found.basis) },
        }
      }
      case 'lookup_in': {
        const found = lookup(input['knowledge'] as Knowledge, harness, subject, queryOf(input))
        return { found: found ?? null }
      }
      case 'fact':
        return { value: fact(harness, subject, queryOf(input)) ?? null }
      case 'harness_ids': {
        const name = input['name'] as string
        return { slug: slugFor(name) ?? null, id: idFor(name) ?? null }
      }
      case 'credential_env':
        return { vars: credentialEnv(harness) }
      case 'config_dir_env':
        return { var: configDirEnv(harness) ?? null }
      case 'valid_version':
        return {
          valid: validVersion(input['version'] as string, input['versioning'] as Versioning),
        }
      case 'compare_versions':
        return {
          order: Math.sign(
            compareVersions(
              input['a'] as string,
              input['b'] as string,
              input['versioning'] as Versioning,
            ),
          ),
        }
      case 'is_calendar_date':
        return { date: isCalendarDate(input['value'] as string) }
      default:
        throw new Error(`unknown section ${section}`)
    }
  } catch (err) {
    if (err instanceof CaseError) throw err
    throw kindOf(err)
  }
}

/** A case's result as the suite writes it: `expect`, or `error` for a {@link CaseError}. */
export function outcome(
  section: string,
  input: Record<string, unknown>,
): Pick<Case, 'expect' | 'error'> {
  try {
    return { expect: run(section, input) }
  } catch (err) {
    if (err instanceof CaseError) return { error: { kind: err.kind, message: err.message } }
    throw err
  }
}
