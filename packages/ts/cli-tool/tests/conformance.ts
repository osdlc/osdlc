/**
 * Runs the cli-tool conformance suite's cases against this package.
 *
 * `packages/conformance/cli-tool/suite.json` is the family's suite, and this
 * package is its reference implementation. `conformance-write.ts` calls
 * {@link run} to write each case's `expect`, and `conformance.test.ts` calls
 * it to check them, so the two cannot drift.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { errorDocument } from '../src/command/error.ts'
import {
  EXIT_FAILURE,
  FAILURE_EXIT,
  exitCodeFor,
  renderError,
  renderFailure,
} from '../src/failure.ts'
import { reveal, revealLine, safe, safeLine } from '../src/safe.ts'

/** The suite file, by its path in the repository. */
export const SUITE_PATH = join(import.meta.dirname, '../../../conformance/cli-tool/suite.json')

export interface Case {
  name: string
  input: Record<string, unknown>
  expect: Record<string, unknown>
  skip?: Record<string, string>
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
export const CASE_KEYS = ['name', 'input', 'expect', 'skip']

/** Every section this implementation runs: the keys its `input` must hold, then those it may. */
export const INPUT_KEYS: Record<string, { required: string[]; optional: string[] }> = {
  failure_table: { required: ['kind'], optional: [] },
  safe: { required: ['text'], optional: [] },
  safe_line: { required: ['text'], optional: [] },
  render_error: { required: ['message'], optional: ['name'] },
  render_failure: { required: ['kind', 'message'], optional: ['hint', 'name'] },
  error_document: { required: ['code', 'message', 'exit'], optional: ['hint'] },
  reveal: { required: ['text'], optional: [] },
  reveal_line: { required: ['text'], optional: [] },
}

/**
 * Throws unless `section` is one this implementation runs and `raw` holds
 * every key that section's `input` must hold and no key it may not.
 */
export function checkInput(section: string, raw: Record<string, unknown>): void {
  const keys = INPUT_KEYS[section]
  if (keys === undefined) {
    throw new Error(`the suite has a section this implementation does not know: ${section}`)
  }
  const missing = keys.required.filter((k) => !(k in raw))
  const unknown = Object.keys(raw).filter(
    (k) => !keys.required.includes(k) && !keys.optional.includes(k),
  )
  if (missing.length > 0) throw new Error(`${section}: missing input keys ${missing.join(', ')}`)
  if (unknown.length > 0) throw new Error(`${section}: unknown input keys ${unknown.join(', ')}`)
}

/** The name of the class whose exit code a kind has: a key of `EXIT_FAILURE`, or `null`. */
function classOf(kind: string): string | null {
  if (!Object.hasOwn(FAILURE_EXIT, kind)) return null
  const found = Object.entries(EXIT_FAILURE).find(([, code]) => code === FAILURE_EXIT[kind])
  if (found === undefined) throw new Error(`${kind}: its exit code is no class's`)
  return found[0]
}

/** Every key an `input` may hold. {@link INPUT_KEYS} says which a section uses. */
interface Input {
  kind: string
  text: string
  message: string
  name?: string
  hint?: string
  code: string
  exit: number
}

/** What this package gives for one case of a section: the case's `expect`. */
export function run(section: string, raw: Record<string, unknown>): Record<string, unknown> {
  checkInput(section, raw)
  const input = raw as unknown as Input
  switch (section) {
    case 'failure_table':
      return {
        class: classOf(input.kind),
        exit: exitCodeFor({ kind: input.kind, message: '' }),
      }
    case 'safe':
      return { text: safe(input.text) }
    case 'safe_line':
      return { text: safeLine(input.text) }
    case 'render_error':
      return { line: renderError(input.message, input.name) }
    case 'render_failure': {
      const failure = {
        kind: input.kind,
        message: input.message,
        ...(input.hint === undefined ? {} : { hint: input.hint }),
      }
      return { line: renderFailure(failure, input.name) }
    }
    case 'error_document':
      return {
        json: JSON.stringify(
          errorDocument(input.code, input.message, input.exit, input.hint),
          null,
          2,
        ),
      }
    case 'reveal':
      return { text: reveal(input.text) }
    case 'reveal_line':
      return { text: revealLine(input.text) }
    default:
      throw new Error(`unknown section ${section}`)
  }
}
