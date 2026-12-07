/**
 * The `agent-install` command: `agent-install <harness>[@<version>]`.
 *
 * It follows the osdlc CLI interface standard for a single command: `--help`,
 * `--version`, `--json` with a `schemaVersion` and `kind`, an error document
 * under `--json`, exit 0 for done, 1 for a failed install and 2 for a command
 * that cannot run as typed. Data goes to stdout; progress goes to stderr.
 */

import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import type { AsyncCommandRunner } from '@osdlc/command-seam'

import { DEFAULT_VERSIONS, HARNESSES } from './harnesses.ts'
import { runPlan } from './install.ts'
import { AgentInstallError, describeStep, planInstall } from './plan.ts'

/** What the command reads and writes, passed in so a test can run it in process. */
export interface CliContext {
  /** Data: the CLI path, or the JSON document. */
  stdout: (text: string) => void
  /** Progress and errors. */
  stderr: (text: string) => void
  /** The environment: `GITHUB_PATH`, `GITHUB_OUTPUT`, `RUNNER_TEMP`. */
  env: Record<string, string | undefined>
  /** The home folder to install under. Default: the user's. */
  home?: string | undefined
  /** The runner factory, as in `RunOptions`. */
  runner?: ((binary: string) => AsyncCommandRunner) | undefined
}

const HELP = `agent-install: install a pinned coding-agent CLI

Usage: agent-install <harness>[@<version>] [--sha256 <hex>] [--dry-run] [--json]

  <harness>       ${HARNESSES.join(', ')}
  @<version>      the version to install. Defaults: ${HARNESSES.map((h) => `${h} ${DEFAULT_VERSIONS[h]}`).join(', ')}
  --sha256 <hex>  SHA-256 of the cursor tarball, for a build with no built-in checksum
  --dry-run       print the steps and run nothing
  --json          print one JSON document on stdout
  --version       print agent-install's version
  -h, --help      print this help

Prints the installed CLI's path. On a GitHub Actions runner it also adds the
CLI's folder to GITHUB_PATH, and writes cli-path and version to GITHUB_OUTPUT.

Exit codes: 0 installed, 1 the install failed, 2 the command cannot run as typed.
`

/**
 * Run the command.
 *
 * @param argv - the arguments after the program name
 * @param ctx - where output goes, the environment, and the runner
 * @param version - agent-install's own version, for `--version`
 * @returns the exit code
 */
export async function main(
  argv: readonly string[],
  ctx: CliContext,
  version: string,
): Promise<number> {
  const json = argv.includes('--json')
  const fail = (code: string, message: string, exit: number): number => {
    if (json) {
      ctx.stdout(
        `${JSON.stringify({ schemaVersion: 1, kind: 'error', code, message, exit, ...(exit === 2 ? { hint: 'See "agent-install --help".' } : {}) })}\n`,
      )
    } else {
      ctx.stderr(`agent-install: ${message}\n`)
      if (exit === 2) ctx.stderr('See "agent-install --help".\n')
    }
    return exit
  }

  let parsed
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        sha256: { type: 'string' },
        'dry-run': { type: 'boolean' },
        json: { type: 'boolean' },
        version: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (err) {
    return fail('usage', (err as Error).message, 2)
  }
  const { values, positionals } = parsed

  if (values.help) {
    ctx.stdout(HELP)
    return 0
  }
  if (values.version) {
    ctx.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, kind: 'version', name: 'agent-install', version })}\n`
        : `agent-install ${version}\n`,
    )
    return 0
  }
  if (positionals.length !== 1) {
    return fail(
      'usage',
      'name one harness, as in "agent-install claude" or "agent-install codex@0.162.0"',
      2,
    )
  }

  const spec = positionals[0]!
  const at = spec.indexOf('@')
  const harness = at === -1 ? spec : spec.slice(0, at)
  const wanted = at === -1 ? undefined : spec.slice(at + 1)
  if (wanted === '') return fail('usage', `no version after '@' in '${spec}'`, 2)

  try {
    const plan = planInstall({
      harness,
      version: wanted,
      sha256: values.sha256,
      home: ctx.home,
      // RUNNER_TEMP comes from the context, as everything else the command reads does.
      workDir: join(ctx.env['RUNNER_TEMP'] || tmpdir(), 'agent-install'),
    })
    if (values['dry-run']) {
      if (json) {
        const { steps, ...rest } = plan
        ctx.stdout(
          `${JSON.stringify({ schemaVersion: 1, kind: 'agent-install-plan', ...rest, steps })}\n`,
        )
      } else {
        for (const step of plan.steps) ctx.stdout(`${describeStep(step)}\n`)
      }
      return 0
    }

    const result = await runPlan(plan, {
      runner: ctx.runner,
      log: (line) => ctx.stderr(`${line}\n`),
    })
    if (ctx.env['GITHUB_PATH']) appendFileSync(ctx.env['GITHUB_PATH'], `${result.binDir}\n`)
    if (ctx.env['GITHUB_OUTPUT']) {
      appendFileSync(
        ctx.env['GITHUB_OUTPUT'],
        `cli-path=${result.cliPath}\nversion=${result.version}\n`,
      )
    }
    ctx.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, kind: 'agent-install', ...result })}\n`
        : `${result.cliPath}\n`,
    )
    return 0
  } catch (err) {
    if (err instanceof AgentInstallError) {
      return fail(err.kind, err.message, err.kind === 'usage' ? 2 : 1)
    }
    return fail('error', err instanceof Error ? err.message : String(err), 1)
  }
}
