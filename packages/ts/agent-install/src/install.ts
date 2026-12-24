/**
 * Running a plan: each step in order, stopping at the first that fails.
 */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, rm, symlink, unlink } from 'node:fs/promises'

import {
  type AsyncCommandRunner,
  type CommandResult,
  failureText,
  forwardedSignal,
  spawnRunnerAsync,
} from '@osdlc/command-seam'

import {
  AgentInstallError,
  curlArgs,
  describeStep,
  type InstallOptions,
  type InstallPlan,
  type InstallStep,
  planInstall,
} from './plan.ts'

/** How a plan is run: the programs it starts and where it reports progress. */
export interface RunOptions {
  /**
   * Makes the runner for one program (`curl`, `env`, `npm`, `tar`, the
   * installed CLI). Default: command-seam's `spawnRunnerAsync`. Tests pass a
   * fake.
   */
  runner?: ((binary: string) => AsyncCommandRunner) | undefined
  /**
   * Called with each step's line (see {@link describeStep}) before it runs,
   * and with the output of each program after it ends. Default: nothing.
   */
  log?: ((line: string) => void) | undefined
  /**
   * Longest one program may run, in milliseconds. Default: ten minutes.
   * `Infinity` means no limit. command-seam's runner rejects `0`, a negative
   * value and `NaN` with a `RangeError` when the first program starts.
   */
  timeoutMs?: number | undefined
}

/** What an install did. */
export interface InstallResult {
  /** The harness installed. */
  harness: InstallPlan['harness']
  /** The version installed. */
  version: string
  /** The folder the CLI is in. Put it on `PATH`. */
  binDir: string
  /** The installed CLI's path, in `binDir`. */
  cliPath: string
  /** What the CLI printed on stdout for `--version`, trimmed. */
  versionOutput: string
}

const TEN_MINUTES = 10 * 60 * 1000

/**
 * Run each step of a plan in order. A plan that makes its own work folder in the
 * system temp folder deletes it as its last step, so an install that fails leaves
 * the folder behind.
 *
 * @param plan - a plan from {@link planInstall}
 * @param options - the runner, the progress log and the time limit
 * @returns what was installed
 * @throws {@link AgentInstallError} `step-failed` when a program fails, or
 *   `checksum-mismatch` when a download is not the expected file
 * @throws Node's own error when a folder, file or link cannot be made, removed
 *   or read
 */
export async function runPlan(plan: InstallPlan, options: RunOptions = {}): Promise<InstallResult> {
  const makeRunner = options.runner ?? ((binary: string) => spawnRunnerAsync(binary))
  const log = options.log ?? (() => {})
  const timeoutMs = options.timeoutMs ?? TEN_MINUTES
  let versionOutput = ''

  const exec = async (step: InstallStep, command: string, args: readonly string[]) => {
    const result = await makeRunner(command).run([...args], {
      cwd: plan.workDir,
      timeoutMs,
      processGroup: true,
    })
    const output = `${result.stdout}${result.stderr}`.trim()
    if (output) log(output)
    if (result.exitCode !== 0 || result.neverExited) {
      throw new AgentInstallError(
        'step-failed',
        `${describeStep(step).slice(2)} failed: ${why(result)}`,
      )
    }
    return result.stdout
  }

  for (const step of plan.steps) {
    log(describeStep(step))
    switch (step.kind) {
      case 'mkdir':
        // Not recursive for a private folder: that would accept one that is already there.
        await mkdir(step.path, step.private ? { mode: 0o700 } : { recursive: true })
        break
      case 'remove':
        await rm(step.path, { recursive: true, force: true })
        break
      case 'download':
        await exec(step, 'curl', curlArgs(step.url, step.to))
        break
      case 'verify-sha256': {
        const got = await sha256Of(step.file)
        if (got !== step.sha256) {
          throw new AgentInstallError(
            'checksum-mismatch',
            `checksum mismatch for ${step.file}: expected ${step.sha256}, got ${got}`,
          )
        }
        break
      }
      case 'run':
        await exec(step, step.command, step.args)
        break
      case 'symlink':
        await unlink(step.path).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== 'ENOENT') throw err
        })
        await symlink(step.target, step.path)
        break
      case 'check':
        versionOutput = (await exec(step, step.cli, ['--version'])).trim()
        break
    }
  }
  return {
    harness: plan.harness,
    version: plan.version,
    binDir: plan.binDir,
    cliPath: plan.cliPath,
    versionOutput,
  }
}

/**
 * Plan an install and run it: {@link planInstall}, then {@link runPlan}.
 *
 * @param options - what to install, where, and how to run it
 * @returns what was installed
 * @throws {@link AgentInstallError} for options that cannot work, a program that
 *   fails or a download that does not match its checksum
 * @throws Node's own error when a folder, file or link cannot be made, removed
 *   or read
 */
export async function installAgent(options: InstallOptions & RunOptions): Promise<InstallResult> {
  return runPlan(planInstall(options), options)
}

/**
 * Why a program failed: what ended it, when it did not exit by itself, then the
 * program's own error text.
 */
function why(result: CommandResult): string {
  if (!result.neverExited) return failureText(result)
  // While a signal to this process is forwarded, the program ends by the signal it was passed.
  const stopped = result.reason === 'abort' || forwardedSignal() !== undefined
  const ended = stopped
    ? 'stopped'
    : result.error?.trim() || (result.signal ? `ended by ${result.signal}` : 'did not exit')
  const said = result.stderr.trim() || result.stdout.trim()
  return said ? `${ended}\n${said}` : ended
}

function sha256Of(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
  })
}
