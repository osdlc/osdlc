/**
 * One macOS VM on Tart, by a name with `VM_PREFIX`. A VM outlives the process that started it;
 * `VmRecord` is what a later process needs to reach it.
 */
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import {
  classifyFailure,
  failureText,
  ran,
  runCheckedAsync,
  type CommandResult,
  type ManagedProcessExit,
  type ManagedProcessHandle,
} from '@osdlc/command-seam'
import { osdlcDirs } from '@osdlc/ecosystem'

import { checkVmName, VM_PREFIX } from './name.ts'
import {
  dirArg,
  ensureImage,
  findVm,
  guestPathOf,
  tartRunners,
  type Share,
  type TartRunners,
} from './tart.ts'

/**
 * Options for `MacVm.clone` and `MacVm.open`.
 * @experimental
 */
export interface VmOptions {
  /** Default: the real `tart` (`tartRunners()`). */
  tart?: TartRunners | undefined
  /** Where VM records and `tart run` logs go. Default `defaultStateDir()`. */
  stateDir?: string | undefined
  /** The wait between two tries while waiting on the guest. Default 2000 ms. */
  pollMs?: number | undefined
}

/**
 * Options for `MacVm.start`.
 * @experimental
 */
export interface StartOptions {
  shares?: Share[] | undefined
  /** The file `tart run`'s output is appended to. Default `<stateDir>/<vm>.log`. */
  log?: string | undefined
}

/**
 * Options for `MacVm.exec` and the calls built on it.
 * @experimental
 */
export interface ExecOptions {
  /** Default 10 minutes. The `tart exec` process is killed at the limit. */
  timeoutMs?: number | undefined
  /** Sent to the command's stdin (`tart exec -i`). */
  input?: string | undefined
}

/**
 * What `start` leaves in the state directory for a later process: the shares to copy through,
 * the log to point at, and the `tart run` pid and start time for a person.
 */
interface VmRecord {
  shares: Share[]
  log: string
  pid: number
  startedAt: string
}

/** Far above a normal clone, which is a copy-on-write copy of a local image. */
const CLONE_MS = 30 * 60 * 1000
const EXEC_MS = 10 * 60 * 1000
const PROBE_MS = 15_000
const STOP_MS = 120_000

/** `mac-vm`'s directory name in the osdlc state home. */
const STATE_APP = 'mac-vm'

/**
 * `env.MAC_VM_STATE_DIR` when set, which must be absolute, else `mac-vm`'s directory in the osdlc
 * family's state home, as the osdlc machine-files standard places it: `osdlcDirs` from
 * `@osdlc/ecosystem`, pinned to the Xdg convention, then `.app('mac-vm')`. On macOS and Linux with no variable set that is
 * `~/.local/state/osdlc/mac-vm`; `XDG_STATE_HOME`, `OSDLC_STATE_DIR` and `OSDLC_ROOT` move it.
 * A given `env` other than `process.env` is the only environment read.
 * @experimental
 */
export function defaultStateDir(env: Record<string, string | undefined> = process.env): string {
  const moved = env.MAC_VM_STATE_DIR
  if (moved) {
    // Relative, it would name a different directory from each working directory, and a later
    // process would not find the VM's record.
    if (!isAbsolute(moved)) {
      throw new Error(`MAC_VM_STATE_DIR must be an absolute path, not '${moved}'`)
    }
    return moved
  }
  const dirs = osdlcDirs(env === process.env ? {} : { env })
  return dirs.standalone('osdlc').state().app(STATE_APP).path
}

/**
 * A VM name from `label` and the local time to the minute, such as `macvm-accept-20261219-0130`;
 * `checkVmName` checks the result.
 * @experimental
 */
export function vmNameFor(label: string, at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp =
    `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}` +
    `-${pad(at.getHours())}${pad(at.getMinutes())}`
  return checkVmName(`${VM_PREFIX}${label}-${stamp}`)
}

/**
 * The seconds of `sysctl -n kern.boottime` (`{ sec = 1797661613, usec = 213760 } ...`).
 * @experimental
 */
export function parseBootTime(text: string): number | undefined {
  const match = /sec = (\d+)/.exec(text)
  return match ? Number(match[1]) : undefined
}

const BOOTTIME_ARGV = ['/usr/sbin/sysctl', '-n', 'kern.boottime']

/** `parseBootTime`, or a throw when it cannot read `text`. */
function bootTimeOf(text: string): number {
  const sec = parseBootTime(text)
  if (sec === undefined) throw new Error(`cannot read kern.boottime from '${text.trim()}'`)
  return sec
}

/**
 * One VM by a name with `VM_PREFIX`: `clone` makes it, `open` reaches one that exists.
 * @experimental
 */
export class MacVm {
  readonly name: string
  readonly stateDir: string
  private readonly tart: TartRunners
  private readonly pollMs: number
  /** Settles when the `tart run` this process started ends, while this process lives. */
  private exited: Promise<ManagedProcessExit> | undefined

  private constructor(name: string, opts: VmOptions) {
    this.name = checkVmName(name)
    this.tart = opts.tart ?? tartRunners()
    this.stateDir = opts.stateDir ?? defaultStateDir()
    this.pollMs = opts.pollMs ?? 2000
    mkdirSync(this.stateDir, { recursive: true })
  }

  /**
   * Clones `image` (which must be there already: see `ensureImage`) as `name`. Refuses a name
   * Tart already has. `TART_NO_AUTO_PRUNE` is set, so the clone never prunes Tart's image cache.
   */
  static async clone(image: string, name: string, opts: VmOptions = {}): Promise<MacVm> {
    const vm = new MacVm(name, opts)
    if (await findVm(vm.tart, vm.stateDir, vm.name)) {
      throw new Error(`a VM named '${vm.name}' already exists`)
    }
    await ensureImage(vm.tart, vm.stateDir, image)
    await vm.tartChecked(['clone', image, vm.name], CLONE_MS, { TART_NO_AUTO_PRUNE: '1' })
    return vm
  }

  /** A VM that exists already, such as one a soak left running. */
  static open(name: string, opts: VmOptions = {}): MacVm {
    return new MacVm(name, opts)
  }

  /** The VM's `VmListing.state`; `undefined` when Tart has no such VM. */
  async state(): Promise<string | undefined> {
    return (await findVm(this.tart, this.stateDir, this.name))?.state
  }

  /**
   * Starts `tart run --no-graphics` in a process group of its own, which outlives this process,
   * and returns its pid. Throws when Tart has no such VM, it is already running, or `tart run`
   * does not start; does not wait for the guest (`waitReady` does).
   */
  async start(opts: StartOptions = {}): Promise<number> {
    const state = await this.state()
    if (state === undefined) throw new Error(`no VM named '${this.name}'`)
    if (state === 'running') throw new Error(`VM '${this.name}' is already running`)
    const shares = opts.shares ?? []
    const argv = ['run', '--no-graphics', ...shares.map(dirArg), this.name]
    const log = opts.log ?? join(this.stateDir, `${this.name}.log`)
    const fd = openSync(log, 'a')
    let handle: ManagedProcessHandle
    try {
      handle = this.tart.process.run(argv, {
        cwd: this.stateDir,
        processGroup: true,
        unref: true,
        stdio: { stdout: fd, stderr: fd },
      })
    } finally {
      closeSync(fd)
    }
    if (handle.pid === -1) {
      const failure = classifyFailure(await handle.exited, { binary: 'tart', argv })
      throw new Error(`tart run did not start: ${failure?.message ?? 'no reason'}`)
    }
    this.exited = handle.exited
    const record: VmRecord = { shares, log, pid: handle.pid, startedAt: new Date().toISOString() }
    writeFileSync(this.recordFile(), `${JSON.stringify(record, null, 2)}\n`)
    return handle.pid
  }

  /**
   * Waits until `tart exec` answers in the guest, by `timeoutMs`. Fails on the first failed probe
   * after the `tart run` this process started has ended.
   */
  async waitReady(timeoutMs = 300_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    let ended: ManagedProcessExit | undefined
    void this.exited?.then((exit) => {
      ended = exit
    })
    for (;;) {
      const probe = await this.exec(['/usr/bin/true'], { timeoutMs: PROBE_MS })
      if (ran(probe)) return
      if (ended) {
        throw new Error(
          `tart run for '${this.name}' ended (exit ${ended.exitCode}) before the guest answered; ` +
            `see ${this.logForMessage()}`,
        )
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `the guest '${this.name}' did not answer within ${timeoutMs / 1000} s: ${failureText(probe)}`,
        )
      }
      await sleep(this.pollMs)
    }
  }

  /**
   * Runs `argv` in the guest as the guest agent's user. A non-zero exit is a result, not an
   * error; an empty `argv` throws.
   */
  exec(argv: string[], opts: ExecOptions = {}): Promise<CommandResult> {
    return this.tart.command.run(this.execArgv(argv, opts), this.execRunOptions(opts))
  }

  /** `exec`, but a run that did not exit 0 throws `CommandFailed`. */
  execChecked(argv: string[], opts: ExecOptions = {}): Promise<CommandResult> {
    return runCheckedAsync(this.tart.command, this.execArgv(argv, opts), this.execRunOptions(opts))
  }

  /** `script` run by the guest's `/bin/bash -c`. */
  sh(script: string, opts: ExecOptions = {}): Promise<CommandResult> {
    return this.exec(['/bin/bash', '-c', script], opts)
  }

  /** Copies a host file to `guestPath` through a read-write share (`share`, or the first). */
  async copyIn(
    hostFile: string,
    guestPath: string,
    opts: { share?: string | undefined } = {},
  ): Promise<void> {
    const { share, file } = this.scratchIn(opts.share)
    copyFileSync(hostFile, join(share.hostPath, file))
    try {
      await this.execChecked(['/bin/cp', `${guestPathOf(share)}/${file}`, guestPath])
    } finally {
      rmSync(join(share.hostPath, file), { force: true })
    }
  }

  /** Copies the guest's `guestPath` to a host file through a read-write share. */
  async copyOut(
    guestPath: string,
    hostFile: string,
    opts: { share?: string | undefined } = {},
  ): Promise<void> {
    const { share, file } = this.scratchIn(opts.share)
    try {
      await this.execChecked(['/bin/cp', guestPath, `${guestPathOf(share)}/${file}`])
      copyFileSync(join(share.hostPath, file), hostFile)
    } finally {
      rmSync(join(share.hostPath, file), { force: true })
    }
  }

  /** When the guest booted, in epoch seconds. */
  async bootTime(): Promise<number> {
    const read = await this.execChecked(BOOTTIME_ARGV, { timeoutMs: PROBE_MS })
    return bootTimeOf(read.stdout)
  }

  /** `bootTime`, or `undefined` while the guest does not answer. */
  private async readBootTime(): Promise<number | undefined> {
    const read = await this.exec(BOOTTIME_ARGV, { timeoutMs: PROBE_MS })
    return ran(read) ? bootTimeOf(read.stdout) : undefined
  }

  /**
   * Restarts the guest (`sudo /sbin/shutdown -r now`) and waits, by `timeoutMs`, for a later boot
   * time, which it returns; `tart run` keeps running through a guest restart. The deadline error
   * carries the shutdown's stderr when it exited non-zero.
   */
  async reboot(timeoutMs = 600_000): Promise<number> {
    const before = await this.bootTime()
    // `tart exec` exits 1 ("Transport became inactive") when the agent goes down with the guest,
    // so the shutdown's exit code cannot tell a refused sudo from a good restart: sudo is proved
    // first.
    await this.execChecked(['/usr/bin/sudo', '-n', '/usr/bin/true'], { timeoutMs: PROBE_MS })
    const shutdown = await this.exec(['/usr/bin/sudo', '-n', '/sbin/shutdown', '-r', 'now'], {
      timeoutMs: 60_000,
    })
    const deadline = Date.now() + timeoutMs
    for (;;) {
      await sleep(this.pollMs)
      const after = await this.readBootTime()
      if (after !== undefined && after > before) return after
      if (Date.now() >= deadline) {
        const said = ran(shutdown)
          ? ''
          : `; the shutdown command exited ${shutdown.exitCode}: ${shutdown.stderr.trim()}`
        throw new Error(
          `the guest '${this.name}' did not come back within ${timeoutMs / 1000} s${said}`,
        )
      }
    }
  }

  /** `tart stop`, when it runs. */
  async stop(): Promise<void> {
    if ((await this.state()) === 'running') await this.tartChecked(['stop', this.name], STOP_MS)
  }

  /** Stops the VM, deletes it and its record. The `tart run` log is left. */
  async delete(): Promise<void> {
    const state = await this.state()
    if (state === 'running') await this.tartChecked(['stop', this.name], STOP_MS)
    if (state !== undefined) await this.tartChecked(['delete', this.name], STOP_MS)
    rmSync(this.recordFile(), { force: true })
  }

  /**
   * The shares the VM was started with, from its record; none when it has no record. Throws when
   * the record is there but cannot be read.
   */
  shares(): Share[] {
    return this.record()?.shares ?? []
  }

  private tartChecked(
    argv: string[],
    timeoutMs: number,
    env?: Record<string, string>,
  ): Promise<CommandResult> {
    return runCheckedAsync(this.tart.command, argv, { cwd: this.stateDir, timeoutMs, env })
  }

  private execArgv(argv: string[], opts: ExecOptions): string[] {
    if (argv.length === 0) throw new Error('exec needs a command')
    return ['exec', ...(opts.input === undefined ? [] : ['-i']), this.name, ...argv]
  }

  private execRunOptions(opts: ExecOptions) {
    return { cwd: this.stateDir, timeoutMs: opts.timeoutMs ?? EXEC_MS, input: opts.input }
  }

  /** A read-write share and a fresh file name in it, for one copy. */
  private scratchIn(name: string | undefined): { share: Share; file: string } {
    const writable = this.shares().filter((s) => s.readOnly !== true)
    const share = name === undefined ? writable[0] : writable.find((s) => s.name === name)
    if (!share) {
      throw new Error(
        `VM '${this.name}' has no read-write share${name === undefined ? '' : ` named '${name}'`}: ` +
          'start it with one to copy files',
      )
    }
    return { share, file: `.mac-vm-${randomBytes(6).toString('hex')}` }
  }

  private recordFile(): string {
    return join(this.stateDir, `${this.name}.json`)
  }

  /** The VM's record; `undefined` when it has none. A record that cannot be read throws. */
  private record(): VmRecord | undefined {
    const file = this.recordFile()
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw new Error(`cannot read the record of '${this.name}' at ${file}: ${messageOf(error)}`, {
        cause: error,
      })
    }
    try {
      return JSON.parse(text) as VmRecord
    } catch (error) {
      throw new Error(`the record of '${this.name}' at ${file} is not JSON: ${messageOf(error)}`, {
        cause: error,
      })
    }
  }

  /** The record's log, for an error message; never throws. */
  private logForMessage(): string {
    try {
      return this.record()?.log ?? 'its log'
    } catch {
      return 'its log'
    }
  }
}

/**
 * Options for `bootVm`.
 * @experimental
 */
export interface BootOptions extends VmOptions, StartOptions {
  /** Passed to `waitReady`; its default when unset. */
  readyMs?: number | undefined
}

/**
 * Options for `withVm`.
 * @experimental
 */
export interface WithVmOptions extends BootOptions {
  /** Leave the VM after `work`, such as for a soak. Default: deleted, whatever `work` did. */
  keep?: boolean | undefined
}

/**
 * Clones `image` as `name`, starts it and waits for the guest. When the start or the wait fails,
 * deletes the VM; when the clone fails, leaves whatever has the name alone, since another run may
 * have cloned it in the same moment.
 * @experimental
 */
export async function bootVm(image: string, name: string, opts: BootOptions = {}): Promise<MacVm> {
  const vm = await MacVm.clone(image, name, opts)
  await ready(vm, opts)
  return vm
}

/** Starts `vm` and waits for the guest; calls `cleanUp` (default: delete it) when either fails. */
async function ready(
  vm: MacVm,
  opts: BootOptions,
  cleanUp: () => Promise<void> = () => deleteLogged(vm, vm.delete()),
): Promise<void> {
  try {
    await vm.start(opts)
    await vm.waitReady(opts.readyMs)
  } catch (error) {
    await cleanUp()
    throw error
  }
}

/** The exit code of a process ended by `signal`, as a shell gives it. */
const SIGNAL_EXIT = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const
const SIGNALS = Object.keys(SIGNAL_EXIT) as (keyof typeof SIGNAL_EXIT)[]

/**
 * The signal cleanups of every `withVm` run in this process. Each run's handler adds its own
 * while the signal is delivered, then exits only when all have settled, so a run with nothing to
 * delete does not end the process under another run's delete.
 */
const signalCleanups = new Set<Promise<void>>()

/**
 * Clones, starts and waits as `bootVm` does (a VM that never answered is deleted whatever `keep`
 * says), runs `work`, then deletes the VM unless `keep` is set. On a signal in `SIGNAL_EXIT` the
 * same delete runs and the process exits with its code. When the delete fails after `work` threw,
 * the delete's error is written to stderr and `work`'s is thrown.
 * @experimental
 */
export async function withVm<T>(
  image: string,
  name: string,
  opts: WithVmOptions,
  work: (vm: MacVm) => Promise<T>,
): Promise<T> {
  // Set when this run's clone returns: a signal before then deletes nothing, since a VM by this
  // name may be another run's.
  let vm: MacVm | undefined
  const owned = () => (opts.keep === true ? undefined : vm)
  // One delete, whichever of the signal handler and the run's own end asks first. A terminal's
  // Ctrl-C also ends the `tart exec` that `work` is waiting on, so both can ask at once, and two
  // `tart stop`s must not race.
  let deleting: Promise<void> | undefined
  const deleteOnce = (target: MacVm): Promise<void> => (deleting ??= target.delete())
  // Set by the first signal. It settles once `process.exit` has been called, which in a real
  // process is never, and the run's end waits for it: the run cannot throw or return past the
  // handler's delete and exit. `on`, not `once`, and later signals are ignored: a second signal's
  // default action would kill the process mid-delete.
  let exiting: Promise<void> | undefined
  const onSignal = (signal: keyof typeof SIGNAL_EXIT): void => {
    if (exiting) return
    const own = owned()
    // The same signal can kill a `tart stop` the run's own delete is waiting on, so a shared
    // delete that failed is tried once more, after it has settled.
    const cleanup = own
      ? deleteLogged(
          own,
          deleteOnce(own).catch(() => own.delete()),
        )
      : Promise.resolve()
    signalCleanups.add(cleanup)
    exiting = (async () => {
      // Awaited first, so every other run's handler for this signal has added its cleanup.
      await cleanup
      await Promise.all(signalCleanups)
      signalCleanups.delete(cleanup)
      process.exit(SIGNAL_EXIT[signal])
    })()
  }
  for (const signal of SIGNALS) process.on(signal, onSignal)
  try {
    vm = await MacVm.clone(image, name, opts)
    const cloned = vm
    await ready(cloned, opts, () => deleteLogged(cloned, deleteOnce(cloned)))
    let result: T
    try {
      result = await work(cloned)
    } catch (error) {
      const own = owned()
      if (own) await deleteLogged(own, deleteOnce(own))
      throw error
    }
    const own = owned()
    if (own) await deleteOnce(own)
    return result
  } finally {
    if (exiting) await exiting
    for (const signal of SIGNALS) process.off(signal, onSignal)
  }
}

/** Waits for `deletion` of `vm`, its error written to stderr rather than thrown. */
async function deleteLogged(vm: MacVm, deletion: Promise<void>): Promise<void> {
  try {
    await deletion
  } catch (error) {
    process.stderr.write(`mac-vm: could not delete '${vm.name}': ${messageOf(error)}\n`)
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
