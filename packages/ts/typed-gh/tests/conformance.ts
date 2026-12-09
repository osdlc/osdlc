/**
 * Runs the typed-gh conformance suite's cases against this package.
 *
 * `packages/conformance/typed-gh/suite.json` is the family's suite, and this
 * package is its reference implementation. `conformance-write.ts` calls
 * {@link run} to write each case's `expect` or `error`, and
 * `conformance.test.ts` calls it to check them, so the two cannot drift.
 *
 * The Rust crate covers part of this package, so the suite holds only what
 * both do: the command line of `api` and `graphql`, the reading of their
 * answers and of paged output, the classification of a failed run, the
 * `PullRequest` read from GitHub's GraphQL node, and the branch-name rule.
 * The family README lists the rest.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { CommandFailed, type CommandResult } from '@osdlc/command-seam'
import { FailureError } from '@osdlc/result'

import {
  api,
  classifyGhFailure,
  fromTarget,
  graphql,
  parseJsonPages,
  parsePrRef,
  prView,
  runVerb,
  type GhCall,
  type GhTarget,
  type GraphqlVariable,
  type PullRequest,
} from '../src/index.ts'

/** The suite file, by its path in the repository. */
export const SUITE_PATH = join(import.meta.dirname, '../../../conformance/typed-gh/suite.json')

export interface Case {
  name: string
  input: Record<string, unknown>
  expect?: Record<string, unknown>
  /** The kind only: the two implementations' messages differ by design, so a case sets none. */
  error?: { kind: string }
  platforms?: string[]
  skip?: Record<string, string>
}

export interface Suite {
  family: string
  reference: string
  referenceVersion: string
  sections: Record<string, { description: string; cases: Case[] }>
}

/** What a case gives: its `expect`, or its `error`. */
export type Outcome = { expect: Record<string, unknown> } | { error: { kind: string } }

export function readSuite(): Suite {
  return JSON.parse(readFileSync(SUITE_PATH, 'utf8')) as Suite
}

/** The keys a case may set. */
export const CASE_KEYS = ['name', 'input', 'expect', 'error', 'platforms', 'skip']

/** Every section this implementation runs, with the keys its `input` may hold. */
export const INPUT_KEYS: Record<string, string[]> = {
  parse_json_pages: ['stdout'],
  classify_failure: ['exitCode', 'stderr', 'stop'],
  api_command: ['repo', 'hostname', 'endpoint', 'paginate'],
  graphql_command: ['repo', 'hostname', 'query', 'variables', 'paginate'],
  api_answer: ['stdout', 'paginate'],
  graphql_answer: ['stdout', 'paginate'],
  pull_request: ['fields', 'node'],
  branch_name: ['name'],
}

/**
 * The `PullRequest` fields both implementations read, by their GraphQL name.
 * A `pull_request` case's `fields` names only these.
 */
export const PR_COMPARED = [
  'number',
  'title',
  'state',
  'isDraft',
  'url',
  'baseRefName',
  'baseRefOid',
  'headRefName',
  'headRefOid',
  'isCrossRepository',
  'headRepositoryOwner',
  'author',
  'labels',
  'mergeable',
  'mergeStateStatus',
  'reviewDecision',
  'mergedAt',
]

/**
 * Throws unless `section` is one this implementation runs and `raw` holds only
 * the keys that section's `input` may hold.
 */
export function checkInput(section: string, raw: Record<string, unknown>): void {
  const allowed = INPUT_KEYS[section]
  if (allowed === undefined) {
    throw new Error(`the suite has a section this implementation does not know: ${section}`)
  }
  const unknown = Object.keys(raw).filter((k) => !allowed.includes(k))
  if (unknown.length > 0) throw new Error(`${section}: unknown input keys ${unknown.join(', ')}`)
}

/** A variable as the suite writes it: a JSON value, or `{ "fromTarget": "owner" | "repo" }`. */
type SuiteVariable = string | number | boolean | null | { fromTarget: 'owner' | 'repo' }

interface Input {
  stdout: string
  exitCode: number
  stderr: string
  stop: 'timeout' | 'signal'
  repo: string
  hostname: string
  endpoint: string
  paginate: boolean
  query: string
  variables: [string, SuiteVariable][]
  fields: string[]
  node: unknown
  name: string
}

/** A query `graphql` can page: the answer sections send it, and never look at it. */
const PAGED_QUERY =
  'query($endCursor: String) { viewer { repositories(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes { name } } } }'

/** The target a case names: its repository and host, each when given. */
function targetOf(input: Partial<Input>): GhTarget | undefined {
  if (input.repo === undefined && input.hostname === undefined) return undefined
  return {
    ...(input.repo === undefined ? {} : { repo: input.repo }),
    ...(input.hostname === undefined ? {} : { hostname: input.hostname }),
  }
}

/** `{ error: refused }` when building the call throws `RangeError`, else what `build` gives. */
function built(build: () => Record<string, unknown>): Outcome {
  try {
    return { expect: build() }
  } catch (e) {
    if (e instanceof RangeError) return { error: { kind: 'refused' } }
    throw e
  }
}

/** Run `call` on a fake gh that answers every run with `answer`. */
function answered<T>(call: GhCall<T>, answer: Partial<CommandResult>): T {
  const result: CommandResult = { exitCode: 0, stdout: '', stderr: '', ...answer }
  return runVerb(call, { run: () => result }, { cwd: '/' })
}

/** `{ error: unreadable }` for a call that throws a failure of that kind. */
function read(call: () => Record<string, unknown> | null): Outcome {
  try {
    const value = call()
    return value === null ? { error: { kind: 'unreadable' } } : { expect: value }
  } catch (e) {
    if (e instanceof FailureError && (e.failure as { kind?: unknown }).kind === 'unreadable') {
      return { error: { kind: 'unreadable' } }
    }
    throw e
  }
}

/** The fields of `pr` a `pull_request` case compares, as the suite writes them. */
function prShape(pr: PullRequest, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    switch (f) {
      case 'author':
        out[f] = pr.author === null ? null : { name: pr.author.login, isBot: pr.author.isBot }
        break
      case 'labels':
        out[f] = pr.labels.map((l) => l.name)
        break
      default:
        out[f] = (pr as unknown as Record<string, unknown>)[f]
    }
  }
  return out
}

/** The outcome this package gives for one case of a section. */
export function run(section: string, raw: Record<string, unknown>): Outcome {
  checkInput(section, raw)
  const input = raw as unknown as Partial<Input>
  switch (section) {
    case 'parse_json_pages':
      return { expect: { pages: parseJsonPages(input.stdout ?? '') } }

    case 'classify_failure': {
      const result: CommandResult =
        input.stop === undefined
          ? { exitCode: input.exitCode ?? 1, stdout: '', stderr: input.stderr ?? '' }
          : {
              exitCode: 1,
              stdout: '',
              stderr: input.stderr ?? '',
              neverExited: true,
              reason: input.stop,
            }
      const failure = classifyGhFailure(new CommandFailed(['api', 'user'], result, 'gh'))
      // The package says "too old" in the message; the crate has a flag for it.
      const tooOld = failure.message.startsWith('gh does not have a flag, command or field')
      return { expect: { kind: failure.kind, tooOld } }
    }

    case 'api_command':
      return built(() => {
        const verb = api(input.endpoint!, { paginate: input.paginate }, targetOf(input))
        return { args: verb.argv, env: verb.env ?? {} }
      })

    case 'graphql_command':
      return built(() => {
        const variables: Record<string, GraphqlVariable> = {}
        for (const [name, value] of input.variables ?? []) {
          variables[name] =
            value !== null && typeof value === 'object' ? fromTarget(value.fromTarget) : value
        }
        const verb = graphql(input.query!, variables, { paginate: input.paginate }, targetOf(input))
        return { args: verb.argv, env: verb.env ?? {} }
      })

    case 'api_answer':
      return read(() => {
        const response = answered(api('user', { paginate: input.paginate }), {
          stdout: input.stdout!,
        })
        return response.malformed === true ? null : { body: response.body }
      })

    case 'graphql_answer':
      return read(() => {
        const pages = answered(
          graphql(
            input.paginate === true ? PAGED_QUERY : '{ viewer { login } }',
            {},
            {
              paginate: input.paginate,
            },
          ),
          { stdout: input.stdout! },
        )
        return pages === null ? null : { data: pages }
      })

    case 'pull_request': {
      const fields = input.fields!
      const other = fields.filter((f) => !PR_COMPARED.includes(f))
      if (other.length > 0)
        throw new Error(`pull_request: fields not compared: ${other.join(', ')}`)
      const stdout = JSON.stringify({ data: { repository: { pullRequest: input.node } } })
      const pr = answered(prView(7, fields, { repo: 'o/r' }), { stdout })
      if (pr === null) throw new Error('pull_request: no pull request was read')
      return { expect: { pr: prShape(pr, fields) } }
    }

    case 'branch_name':
      return { expect: { branch: parsePrRef(input.name!)?.kind === 'branch' } }

    default:
      throw new Error(`the suite has a section this implementation does not know: ${section}`)
  }
}
