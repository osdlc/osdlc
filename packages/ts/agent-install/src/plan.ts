/**
 * Planning an install: from the options to the list of steps that will run.
 * Nothing here touches the disk or the network, so a plan can be shown
 * (`--dry-run`) or checked in a test before anything happens. Only the
 * defaults and a relative home or work folder read the process, and only the
 * name of the default work folder is random.
 */

import { randomBytes } from 'node:crypto'
import { homedir, tmpdir, userInfo } from 'node:os'
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path'

import { shellJoin } from '@osdlc/command-seam'

import {
  CURSOR_CHECKSUMS,
  DEFAULT_VERSIONS,
  HARNESSES,
  type Harness,
  type InstallArch,
  isHarness,
  VERSION_PATTERNS,
} from './harnesses.ts'

/** What went wrong, as a word a caller can branch on. */
export type AgentInstallErrorKind =
  /**
   * The options cannot work: an unknown harness, a malformed version or
   * checksum, a home or work folder that is an empty path.
   */
  | 'usage'
  /** The harness does not install on this operating system or CPU. */
  | 'unsupported'
  /** A cursor build has no built-in checksum and none was passed. */
  | 'no-checksum'
  /** A download did not match its checksum. */
  | 'checksum-mismatch'
  /** A program failed: curl, an installer, npm, tar, or the installed CLI's `--version`. */
  | 'step-failed'

/**
 * The error agent-install throws when it refuses the options, a program fails,
 * or a download does not match its checksum. A folder, file or link that cannot
 * be made, removed or read throws Node's own error instead, with its `code`
 * (`EACCES`, `ENOTDIR`).
 */
export class AgentInstallError extends Error {
  /**
   * What went wrong. `usage` means fix the options, and `no-checksum` means pass
   * `sha256`; the others mean look at the machine or the download.
   */
  readonly kind: AgentInstallErrorKind

  /**
   * @param kind - what went wrong
   * @param message - one sentence a person can act on
   */
  constructor(kind: AgentInstallErrorKind, message: string) {
    super(message)
    this.name = 'AgentInstallError'
    this.kind = kind
  }
}

/** What to install and where. Only `harness` is required. */
export interface InstallOptions {
  /** The CLI to install: `claude`, `codex` or `cursor`. */
  harness: string
  /** The version to install. Default: the harness's entry in {@link DEFAULT_VERSIONS}. */
  version?: string | undefined
  /**
   * SHA-256 of the cursor tarball, 64 lowercase hex characters. Needed for a
   * cursor build with no built-in checksum. Refused for claude and codex:
   * this package checks no download of theirs.
   */
  sha256?: string | undefined
  /**
   * The home folder the CLI goes under, in `.local/`. A relative path starts at
   * the current folder; an empty one is refused. claude's installer gets it as
   * `HOME`. Default: the user's home.
   */
  home?: string | undefined
  /**
   * A scratch folder for downloads, one that only you can write to, since what
   * is downloaded there is run. A relative path starts at the current folder; an
   * empty one is refused. Default: `agent-install` in `$RUNNER_TEMP` on a GitHub Actions runner, else a new folder in the system
   * temp folder, open to this user only and deleted when the install succeeds.
   */
  workDir?: string | undefined
  /** The operating system to plan for, as `process.platform` names it. Default: this one. */
  platform?: string | undefined
  /**
   * The CPU architecture to plan for, as `process.arch` or `uname -m` names it.
   * Default: this one. Only cursor's plan depends on it.
   */
  arch?: string | undefined
}

/** One thing an install does, in order. */
export type InstallStep =
  /**
   * Create a folder and its parents. With `private`, create one folder that only
   * this user can open, and fail if anything is there already.
   */
  | { kind: 'mkdir'; path: string; private?: true }
  /** Delete a file or folder, if it is there. */
  | { kind: 'remove'; path: string }
  /** Fetch an HTTPS URL to a file, with curl. */
  | { kind: 'download'; url: string; to: string }
  /** Fail unless the file's SHA-256 is this one. */
  | { kind: 'verify-sha256'; file: string; sha256: string }
  /** Run a program and fail unless it exits 0. */
  | { kind: 'run'; command: string; args: readonly string[] }
  /** Point a symbolic link at a target, replacing a file or link that is there, but not a folder. */
  | { kind: 'symlink'; target: string; path: string }
  /** Run the installed CLI with `--version`, and fail unless it exits 0. */
  | { kind: 'check'; cli: string }

/** A planned install: what it installs, where the CLI lands, and the steps that get it there. */
export interface InstallPlan {
  /** The harness being installed. */
  harness: Harness
  /** The version being installed, the default filled in. */
  version: string
  /** The folder the CLI's binary is linked into: `<home>/.local/bin`. */
  binDir: string
  /** The installed CLI's path, in `binDir`. */
  cliPath: string
  /** The scratch folder downloads go to, and the folder programs run in. */
  workDir: string
  /** The steps, in the order they run. */
  steps: readonly InstallStep[]
}

/** The arguments curl gets for every download: HTTPS only, TLS 1.2 or later, three retries. */
const CURL_ARGS = ['-fsSL', '--proto', '=https', '--tlsv1.2', '--retry', '3'] as const

const SHA256 = /^[0-9a-f]{64}$/

/**
 * Work out the steps that install a harness, and check the options.
 *
 * @param options - what to install and where
 * @returns the plan; nothing has run yet
 * @throws {@link AgentInstallError} `usage` for options that cannot work,
 *   `unsupported` for a platform the harness does not run on, `no-checksum`
 *   for a cursor build with no checksum to check it against
 */
export function planInstall(options: InstallOptions): InstallPlan {
  return planWith(options, process.env['RUNNER_TEMP'])
}

/**
 * {@link planInstall}, with `RUNNER_TEMP` passed in, so the command can take it
 * from its context.
 * @internal
 */
export function planWith(options: InstallOptions, runnerTemp: string | undefined): InstallPlan {
  const { harness } = options
  if (!isHarness(harness)) {
    throw new AgentInstallError(
      'usage',
      `harness must be one of ${HARNESSES.join(', ')}, not '${harness}'`,
    )
  }
  const version = clean(options.version) || DEFAULT_VERSIONS[harness]
  const pattern = VERSION_PATTERNS[harness]
  if (!pattern.test(version)) {
    throw new AgentInstallError(
      'usage',
      `invalid ${harness} version '${version}' (must match ${pattern.source})`,
    )
  }
  const sha256 = clean(options.sha256)
  if (sha256 && !SHA256.test(sha256)) {
    throw new AgentInstallError('usage', 'sha256 must be 64 lowercase hex characters')
  }
  if (sha256 && harness !== 'cursor') {
    throw new AgentInstallError(
      'usage',
      `sha256 checks the cursor tarball; ${harness} has no download to check`,
    )
  }

  const platform = options.platform ?? process.platform
  const arch = normalArch(options.arch ?? process.arch)
  if (platform !== 'linux' && platform !== 'darwin') {
    throw new AgentInstallError(
      'unsupported',
      `agent-install runs on Linux and macOS, not ${platform}; install ${harness} by its own instructions`,
    )
  }

  // Programs run in the work folder and this process does not, so a relative path would name two
  // folders. `homedir` returns an empty `HOME` as it is; the user's record has the folder then.
  const home = absolute('home', options.home ?? (homedir() || userInfo().homedir))
  const local = join(home, '.local')
  const binDir = join(local, 'bin')
  const steps: InstallStep[] = [{ kind: 'mkdir', path: binDir }]
  let work = options.workDir ?? (runnerTemp ? join(runnerTemp, 'agent-install') : undefined)
  // The system temp folder can be shared with other users, so the default there is a new folder
  // for this install alone.
  const temporary = work === undefined
  if (work === undefined) {
    const temp = absolute('temp folder', tmpdir())
    work = join(temp, `agent-install-${randomBytes(8).toString('hex')}`)
    steps.push({ kind: 'mkdir', path: temp }, { kind: 'mkdir', path: work, private: true })
  } else {
    work = absolute('work folder', work)
    steps.push({ kind: 'mkdir', path: work })
  }
  let cliPath: string

  switch (harness) {
    case 'claude': {
      // The official installer takes the version as its argument and installs to $HOME/.local/bin.
      const script = join(work, 'claude-install.sh')
      steps.push(
        { kind: 'download', url: 'https://claude.ai/install.sh', to: script },
        { kind: 'run', command: 'env', args: [`HOME=${dirname(local)}`, 'bash', script, version] },
      )
      cliPath = join(binDir, 'claude')
      break
    }
    case 'codex': {
      // npm pins the version; --prefix puts the binary in the same bin folder.
      steps.push({
        kind: 'run',
        command: 'npm',
        args: ['install', '--global', '--prefix', local, `@openai/codex@${version}`],
      })
      cliPath = join(binDir, 'codex')
      break
    }
    case 'cursor': {
      // cursor.com/install hard-codes the current build and takes no version, so this fetches the
      // build's tarball from the URL that script uses and links it the way that script does.
      if (arch === undefined) {
        throw new AgentInstallError(
          'unsupported',
          `cursor is not available on ${options.arch ?? process.arch}`,
        )
      }
      const want = sha256 || CURSOR_CHECKSUMS[version]?.[`${platform}-${arch}`]
      const url = `https://downloads.cursor.com/lab/${version}/${platform}/${arch}/agent-cli-package.tar.gz`
      if (!want) {
        throw new AgentInstallError(
          'no-checksum',
          `cursor ${version} has no built-in checksum for ${platform}-${arch}; download ${url} yourself, run sha256sum on it, and pass the result as sha256`,
        )
      }
      const tarball = join(work, 'cursor-agent.tar.gz')
      const dest = join(local, 'share', 'cursor-agent', 'versions', version)
      const binary = join(dest, 'cursor-agent')
      steps.push(
        { kind: 'download', url, to: tarball },
        { kind: 'verify-sha256', file: tarball, sha256: want },
        { kind: 'remove', path: dest },
        { kind: 'mkdir', path: dest },
        {
          kind: 'run',
          command: 'tar',
          args: ['--strip-components=1', '-xzf', tarball, '-C', dest],
        },
        { kind: 'symlink', target: binary, path: join(binDir, 'agent') },
        { kind: 'symlink', target: binary, path: join(binDir, 'cursor-agent') },
      )
      cliPath = join(binDir, 'agent')
      break
    }
  }
  steps.push({ kind: 'check', cli: cliPath })
  if (temporary) steps.push({ kind: 'remove', path: work })
  return { harness, version, binDir, cliPath, workDir: work, steps }
}

/**
 * One step as a shell-like line, starting `+ `, the way `--dry-run` prints it.
 *
 * @param step - the step to describe
 * @returns the line, with no trailing newline
 */
export function describeStep(step: InstallStep): string {
  switch (step.kind) {
    case 'mkdir':
      return `+ ${shellJoin(['mkdir', ...(step.private ? ['-m', '700'] : ['-p']), step.path])}`
    case 'remove':
      return `+ ${shellJoin(['rm', '-rf', step.path])}`
    case 'download':
      return `+ ${shellJoin(['curl', ...CURL_ARGS, step.url, '-o', step.to])}`
    case 'verify-sha256':
      return `+ check sha256 of ${shellJoin([step.file])} is ${step.sha256}`
    case 'run':
      return `+ ${shellJoin([step.command, ...step.args])}`
    case 'symlink':
      return `+ ${shellJoin(['ln', '-sf', step.target, step.path])}`
    case 'check':
      return `+ ${shellJoin([step.cli, '--version'])}`
  }
}

/**
 * curl's arguments for one download.
 * @internal
 */
export function curlArgs(url: string, to: string): string[] {
  return [...CURL_ARGS, url, '-o', to]
}

/**
 * `path`, from the current folder when it is relative. Normalized once here, since `join` drops a
 * `..`, and through a symbolic link the path as written could name another folder.
 */
function absolute(what: string, path: string): string {
  if (path === '') throw new AgentInstallError('usage', `the ${what} is an empty path`)
  return isAbsolute(path) ? normalize(path) : resolve(path)
}

/** Inputs from Windows-edited workflows can carry carriage returns; an empty value means unset. */
function clean(value: string | undefined): string {
  return (value ?? '').replaceAll('\r', '').trim()
}

function normalArch(arch: string): InstallArch | undefined {
  if (arch === 'x64' || arch === 'x86_64' || arch === 'amd64') return 'x64'
  if (arch === 'arm64' || arch === 'aarch64') return 'arm64'
  return undefined
}
