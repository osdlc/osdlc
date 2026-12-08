/**
 * Runs the agent-install conformance suite's cases against this package.
 *
 * `packages/conformance/agent-install/suite.json` is the family's suite, and
 * this package is its reference implementation. `conformance-write.ts` calls
 * {@link run} to write each case's `expect` or `error`, and
 * `conformance.test.ts` calls it to check them, so the two cannot drift.
 *
 * An {@link AgentInstallError}'s kind is written in snake_case
 * (`no-checksum` becomes `no_checksum`), as the suite format asks; any other
 * error is a bug in the case and fails it.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { main } from '../src/cli.ts'
import {
  CURSOR_CHECKSUMS,
  DEFAULT_VERSIONS,
  HARNESSES,
  isHarness,
  VERSION_PATTERNS,
  type Harness,
} from '../src/harnesses.ts'
import {
  AgentInstallError,
  describeStep,
  planInstall,
  type InstallOptions,
  type InstallStep,
} from '../src/plan.ts'

export const SUITE_PATH = join(import.meta.dirname, '../../../conformance/agent-install/suite.json')

export interface Case {
  name: string
  input: Record<string, unknown>
  expect?: unknown
  error?: { kind: string; message?: string }
  platforms?: string[]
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
export const CASE_KEYS = ['name', 'input', 'expect', 'error', 'platforms', 'skip']

/**
 * Every section this implementation runs, with the keys its `input` may hold
 * (`required` must be there, `optional` may be).
 */
export const INPUT_KEYS: Record<string, { required: string[]; optional: string[] }> = {
  tables: { required: ['table'], optional: [] },
  is_harness: { required: ['name'], optional: [] },
  version_pattern: { required: ['harness', 'version'], optional: [] },
  plan_install: {
    required: ['harness'],
    optional: ['version', 'sha256', 'home', 'workDir', 'platform', 'arch'],
  },
  describe_step: { required: ['step'], optional: [] },
  cli: { required: ['argv', 'env', 'home', 'version'], optional: [] },
}

/**
 * Throws unless `section` is one this implementation runs and `raw` holds the
 * keys that section's `input` must hold, and no others.
 */
export function checkInput(section: string, raw: Record<string, unknown>): void {
  const keys = INPUT_KEYS[section]
  if (keys === undefined) {
    throw new Error(`the suite has a section this implementation does not know: ${section}`)
  }
  for (const key of keys.required) {
    if (!(key in raw)) throw new Error(`${section}: input has no ${key}`)
  }
  for (const key of Object.keys(raw)) {
    if (!keys.required.includes(key) && !keys.optional.includes(key)) {
      throw new Error(`${section}: input key ${key} is not one this section takes`)
    }
  }
}

/** What a case gives: its `expect`, or its `error`. */
export type Outcome = { expect: unknown } | { error: { kind: string; message: string } }

async function value(section: string, input: Record<string, unknown>): Promise<unknown> {
  switch (section) {
    case 'tables':
      switch (input['table']) {
        case 'harnesses':
          return HARNESSES
        case 'default_versions':
          return DEFAULT_VERSIONS
        case 'version_patterns':
          return Object.fromEntries(HARNESSES.map((h) => [h, VERSION_PATTERNS[h].source]))
        case 'cursor_checksums':
          return CURSOR_CHECKSUMS
        default:
          throw new Error(`unknown table ${String(input['table'])}`)
      }
    case 'is_harness':
      return { isHarness: isHarness(input['name'] as string) }
    case 'version_pattern':
      return {
        matches: VERSION_PATTERNS[input['harness'] as Harness].test(input['version'] as string),
      }
    case 'plan_install':
      return planInstall(input as unknown as InstallOptions)
    case 'describe_step':
      return { line: describeStep(input['step'] as InstallStep) }
    case 'cli': {
      const out = { stdout: '', stderr: '' }
      const exit = await main(
        input['argv'] as string[],
        {
          stdout: (text) => (out.stdout += text),
          stderr: (text) => (out.stderr += text),
          env: input['env'] as Record<string, string>,
          home: input['home'] as string,
          runner: () => {
            throw new Error('a cli case runs nothing')
          },
        },
        input['version'] as string,
      )
      return { exit, stdout: out.stdout, stderr: out.stderr }
    }
    default:
      throw new Error(`unknown section ${section}`)
  }
}

/** Runs one case's input through this package. */
export async function run(section: string, input: Record<string, unknown>): Promise<Outcome> {
  checkInput(section, input)
  try {
    return { expect: await value(section, input) }
  } catch (err) {
    if (err instanceof AgentInstallError) {
      return { error: { kind: err.kind.replaceAll('-', '_'), message: err.message } }
    }
    throw err
  }
}
