/**
 * The review-state command line, one parser for every entry point: the package's `review-state`
 * command, a standalone bundled `review-state.mjs`, and any tool that wraps the subcommands.
 *
 * Exit codes: 0 ok, 1 failure, 2 usage, 3 lost a race, 4 claimed by someone else. Every subcommand
 * prints one JSON value to stdout; a failure prints `{ "error": ... }` there and the message on
 * stderr.
 */
import { readFileSync, writeFileSync } from 'node:fs'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { Gh } from '@osdlc/typed-gh'

import * as cmd from './commands.ts'
import { Exit, errText } from './exit.ts'
import { parseJsonArrays, parseReviewState } from './parse.ts'
import * as post from './post.ts'
import {
  diffFiles,
  parseItemIds,
  validateAnswers,
  validateFindings,
  type Validated,
} from './schema.ts'
import { openGit, type Store } from './store.ts'

export const USAGE = `usage:
  review-state.mjs read <pr> [--remote origin]
  review-state.mjs claim <pr> --owner <session> [--stale-min 60]
  review-state.mjs record <pr> --owner <session> --head <sha> --base <sha> --findings <file.json> [--stale-min 60]
  review-state.mjs answer <pr> --id <finding-id> --status fixed|declined [--reason <text>] [--fixed-in <sha>]
  review-state.mjs release <pr> --owner <session>
  review-state.mjs archive <pr>
  review-state.mjs rebuild <pr> --from <file.json>
  review-state.mjs from-pr <pr> --reviews <file.json> --comments <file.json> --me <login> --author <login> [--out <file>]
  review-state.mjs post <pr> --payload <review.json> [--repo <owner/name>]
  review-state.mjs reply <pr> --thread <id> --body-file <file> [--repo <owner/name>]
  review-state.mjs comment <pr> --body-file <file> [--repo <owner/name>]
  review-state.mjs resolve-thread <pr> --thread <id>
  review-state.mjs validate-findings --file <file.json> --diff <file.diff>
  review-state.mjs validate-answers --file <file.json> --items <file.json>
the state subcommands take --remote <name-or-url> (default origin); every subcommand prints JSON.
flags take a value: \`--flag value\` or \`--flag=value\`.
exit: 0 ok, 1 failure, 2 usage, 3 lost a race, 4 claimed by someone else`

type Flags = Record<string, string>

/** Everything a run needs from outside; the defaults are the real git and gh on the real process. */
export interface CliDeps {
  stdout: (text: string) => void
  stderr: (text: string) => void
  cwd: string
  git?: CommandRunner
  gh?: CommandRunner
  /** Told of each post this run makes, so the caller can skip its own posts; none by default. */
  sink?: post.SelfPostSink
  /** Subcommands the caller allows; every one when absent. */
  only?: readonly string[]
  /** What usage text calls the program; `review-state.mjs` when absent. */
  name?: string
}

/** The usage text for the program a caller exposes: only its subcommands, under its name. */
export function usageFor(deps: Pick<CliDeps, 'only' | 'name'>): string {
  const name = deps.name ?? 'review-state.mjs'
  return USAGE.split('\n')
    .filter((line) => {
      const cmd = /^ {2}review-state\.mjs ([\w-]+)/.exec(line)?.[1]
      return cmd === undefined || deps.only === undefined || deps.only.includes(cmd)
    })
    .join('\n')
    .replaceAll('review-state.mjs', name)
}

function parseArgs(argv: readonly string[]): { positional: string[]; flags: Flags } {
  const positional: string[] = []
  const flags: Flags = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1)
      else {
        const v = argv[i + 1]
        if (v === undefined) throw new Exit(2, `${a} needs a value`)
        flags[a.slice(2)] = v
        i++
      }
    } else positional.push(a)
  }
  return { positional, flags }
}

function need(flags: Flags, ...names: string[]): void {
  for (const n of names) if (!flags[n]) throw new Exit(2, `missing --${n}`)
}

function staleMsOf(flags: Flags): number {
  const given = flags['stale-min'] ?? '60'
  // Number('') is 0, which would take over every claim.
  const ms = given.trim() === '' ? NaN : Number(given) * 60_000
  if (!Number.isFinite(ms) || ms < 0) throw new Exit(2, '--stale-min must be a non-negative number')
  return ms
}

function readText(path: string, what: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch (e) {
    throw new Exit(1, `cannot read ${what} ${path}: ${errText(e)}`)
  }
}

function readJsonFile(path: string, what: string): unknown {
  const text = readText(path, what)
  try {
    return JSON.parse(text)
  } catch (e) {
    throw new Exit(1, `cannot read ${what} ${path}: ${errText(e)}`)
  }
}

function readJsonArrays(path: string, what: string): unknown[] {
  try {
    return parseJsonArrays(readFileSync(path, 'utf8'))
  } catch (e) {
    throw new Exit(1, `cannot read ${what} ${path}: ${errText(e)}`)
  }
}

/** The value of a validator, or exit 1 carrying every error it found. */
function valid<T>(v: Validated<T>, what: string): T {
  if (v.ok) return v.value
  throw new Exit(1, `invalid ${what}: ${v.errors.length} problem(s)`, { errors: v.errors })
}

/** Run a post, turning its refusal or a failed gh call into exit 1. */
function posting<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof Exit) throw e
    if (e instanceof post.PostError) throw new Exit(1, e.message, { kind: e.kind })
    throw new Exit(1, errText(e))
  }
}

type Command = (pr: string, flags: Flags, deps: CliDeps) => unknown

const store = (flags: Flags, deps: CliDeps): Store => ({
  git: openGit(deps.cwd, deps.git),
  remote: flags['remote'] ?? 'origin',
})

function ghFor(flags: Flags, deps: CliDeps): Gh {
  // An empty value is a caller's unset variable; the clone's own repository would be a guess.
  if (flags['repo'] !== undefined) need(flags, 'repo')
  return new Gh(deps.cwd, {
    runner: deps.gh ?? spawnRunner('gh'),
    ...(flags['repo'] !== undefined ? { repo: flags['repo'] } : {}),
  })
}

const COMMANDS: Record<string, Command> = {
  read: (pr, flags, deps) => cmd.read(store(flags, deps), pr),

  claim(pr, flags, deps) {
    need(flags, 'owner')
    return cmd.claim(store(flags, deps), pr, { owner: flags['owner']!, staleMs: staleMsOf(flags) })
  },

  record(pr, flags, deps) {
    need(flags, 'owner', 'head', 'base', 'findings')
    const staleMs = staleMsOf(flags)
    const findings = cmd.checkRecordInput(readJsonFile(flags['findings']!, 'findings'))
    return cmd.record(store(flags, deps), pr, {
      owner: flags['owner']!,
      head: flags['head']!,
      base: flags['base']!,
      staleMs,
      findings,
    })
  },

  answer(pr, flags, deps) {
    need(flags, 'id', 'status')
    const status = flags['status']
    if (status !== 'fixed' && status !== 'declined')
      throw new Exit(2, '--status must be fixed or declined')
    return cmd.answer(store(flags, deps), pr, {
      id: flags['id']!,
      status,
      ...(flags['reason'] !== undefined ? { reason: flags['reason'] } : {}),
      ...(flags['fixed-in'] !== undefined ? { fixedIn: flags['fixed-in'] } : {}),
    })
  },

  release(pr, flags, deps) {
    need(flags, 'owner')
    return cmd.release(store(flags, deps), pr, { owner: flags['owner']! })
  },

  rebuild(pr, flags, deps) {
    need(flags, 'from')
    const src = cmd.checkRebuildSource(readJsonFile(flags['from']!, 'rebuild file'))
    return cmd.rebuild(store(flags, deps), pr, src)
  },

  'from-pr'(_pr, flags) {
    need(flags, 'reviews', 'comments', 'me', 'author')
    const result = parseReviewState({
      reviews: readJsonArrays(flags['reviews']!, 'reviews') as never[],
      comments: readJsonArrays(flags['comments']!, 'comments') as never[],
      me: flags['me']!,
      author: flags['author']!,
    })
    if (!flags['out']) return result
    writeFileSync(flags['out'], JSON.stringify(result, null, 2) + '\n')
    return { written: flags['out'], round: result.round, findings: result.findings.length }
  },

  archive: (pr, flags, deps) => cmd.archive(store(flags, deps), pr),

  post(pr, flags, deps) {
    need(flags, 'payload')
    return posting(() => {
      const payload = post.checkReviewPayload(readJsonFile(flags['payload']!, 'payload'))
      return post.postReview(ghFor(flags, deps), Number(pr), payload, deps.sink)
    })
  },

  reply(pr, flags, deps) {
    need(flags, 'thread', 'body-file')
    const body = readText(flags['body-file']!, 'body file')
    return posting(() =>
      post.reply(ghFor(flags, deps), Number(pr), flags['thread']!, body, deps.sink),
    )
  },

  comment(pr, flags, deps) {
    need(flags, 'body-file')
    const body = readText(flags['body-file']!, 'body file')
    return posting(() => post.comment(ghFor(flags, deps), Number(pr), body, deps.sink))
  },

  'resolve-thread'(_pr, flags, deps) {
    need(flags, 'thread')
    return posting(() => post.resolveThread(ghFor(flags, deps), flags['thread']!))
  },

  'validate-findings'(_pr, flags) {
    need(flags, 'file', 'diff')
    const files = diffFiles(readText(flags['diff']!, 'diff'))
    const findings = valid(
      validateFindings(readJsonFile(flags['file']!, 'findings'), files),
      'findings',
    )
    return { ok: true, findings: findings.length }
  },

  'validate-answers'(_pr, flags) {
    need(flags, 'file', 'items')
    const ids = valid(parseItemIds(readJsonFile(flags['items']!, 'items')), 'items')
    const answers = valid(validateAnswers(readJsonFile(flags['file']!, 'answers'), ids), 'answers')
    return { ok: true, answers: answers.length }
  },
}

/** Subcommands that take no PR number. */
const PR_LESS = new Set(['validate-findings', 'validate-answers'])

/** Run one invocation; returns the exit code. */
export function main(argv: readonly string[], deps: CliDeps): number {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    deps.stdout(usageFor(deps) + '\n')
    return argv.length === 0 ? 2 : 0
  }
  try {
    const [name, ...rest] = argv as [string, ...string[]]
    const run = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
    if (!run || (deps.only && !deps.only.includes(name)))
      throw new Exit(2, `unknown subcommand ${name}`)
    const { positional, flags } = parseArgs(rest)
    const pr = positional[0] ?? ''
    if (!PR_LESS.has(name) && !/^[1-9]\d*$/.test(pr))
      throw new Exit(2, 'the first argument must be a PR number without leading zeros')
    deps.stdout(JSON.stringify(run(pr, flags, deps)) + '\n')
    return 0
  } catch (err) {
    const e = err instanceof Exit ? err : new Exit(1, `unexpected error: ${errText(err)}`)
    deps.stdout(JSON.stringify({ error: e.message, ...e.extra }) + '\n')
    deps.stderr(e.message + '\n')
    if (e.code === 2) deps.stderr(usageFor(deps) + '\n')
    return e.code
  }
}
