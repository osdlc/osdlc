/**
 * The `tart` commands this package runs. `tart` is the only program it starts on the host; a
 * command in a guest goes through `tart exec <vm>`.
 */
import { isAbsolute } from 'node:path'

import {
  managedProcessRunner,
  parseJsonResult,
  runCheckedAsync,
  spawnRunnerAsync,
  type AsyncCommandRunner,
  type ManagedProcessRunner,
} from '@osdlc/command-seam'

import { checkShareName } from './name.ts'

/**
 * The runners `tart` goes through: one per call shape, so a test can fake both.
 * @experimental
 */
export interface TartRunners {
  /** `tart` commands that end. */
  command: AsyncCommandRunner
  /** `tart run`, which lasts as long as the VM. */
  process: ManagedProcessRunner
}

/**
 * The real `tart` on `PATH`.
 * @experimental
 */
export function tartRunners(): TartRunners {
  return { command: spawnRunnerAsync('tart'), process: managedProcessRunner('tart') }
}

/**
 * A row of `tart list --format json`.
 * @experimental
 */
export interface VmListing {
  name: string
  /** `local` for a VM or a local image, `OCI` for a pulled image in Tart's cache. */
  source: string
  /** `running`, `stopped` or `suspended`. */
  state: string
}

interface ListRow {
  Name: string
  Source: string
  State: string
}

/** The longest a `tart pull` may take: an image is tens of gigabytes. */
const PULL_MS = 4 * 60 * 60 * 1000

/**
 * Every VM and image Tart knows.
 * @experimental
 */
export async function listVms(tart: TartRunners, cwd: string): Promise<VmListing[]> {
  const ran = await tart.command.run(['list', '--format', 'json'], { cwd, timeoutMs: 30_000 })
  const rows = parseJsonResult<ListRow[]>(ran, {}, { binary: 'tart', argv: ['list'] })
  if (!rows.ok) throw new Error(`tart list failed: ${rows.error.message}`)
  return rows.value.map((row) => ({ name: row.Name, source: row.Source, state: row.State }))
}

/**
 * The VM or image Tart knows by `name`, or `undefined`.
 * @experimental
 */
export async function findVm(
  tart: TartRunners,
  cwd: string,
  name: string,
): Promise<VmListing | undefined> {
  return (await listVms(tart, cwd)).find((vm) => vm.name === name)
}

/**
 * Makes sure Tart has `image`. A missing image is an error unless `pull` is set and `image` is an
 * OCI reference (one with a `/`); then it is pulled.
 * @experimental
 */
export async function ensureImage(
  tart: TartRunners,
  cwd: string,
  image: string,
  opts: { pull?: boolean | undefined } = {},
): Promise<'present' | 'pulled'> {
  if (await findVm(tart, cwd, image)) return 'present'
  if (!image.includes('/')) {
    throw new Error(`no image '${image}': it is not local, and only an OCI reference can be pulled`)
  }
  if (opts.pull !== true) {
    throw new Error(`no image '${image}': pass pull to download it`)
  }
  await runCheckedAsync(tart.command, ['pull', image], { cwd, timeoutMs: PULL_MS })
  return 'pulled'
}

/**
 * A host folder the guest sees under `SHARED_FOLDERS` as `<name>`.
 * @experimental
 */
export interface Share {
  name: string
  /** An absolute host path, with no `:` or `,`, which `--dir` would read as separators. */
  hostPath: string
  readOnly?: boolean | undefined
}

/**
 * Where a macOS guest mounts every share: Tart's default automount tag.
 * @experimental
 */
export const SHARED_FOLDERS = '/Volumes/My Shared Files'

/**
 * The folder the guest sees `share` as: `SHARED_FOLDERS/<name>`.
 * @experimental
 */
export function guestPathOf(share: Pick<Share, 'name'>): string {
  return `${SHARED_FOLDERS}/${share.name}`
}

/**
 * `share` as one `tart run --dir` value: `name:path` or `name:path:ro`.
 * @experimental
 */
export function dirArg(share: Share): string {
  checkShare(share)
  return `--dir=${share.name}:${share.hostPath}${share.readOnly === true ? ':ro' : ''}`
}

/** `share`, or a throw when its name or its host path cannot go on a `tart run` line. */
export function checkShare(share: Share): Share {
  checkShareName(share.name)
  if (!isAbsolute(share.hostPath) || /[:,]/.test(share.hostPath)) {
    throw new Error(`refusing share path '${share.hostPath}': absolute, with no ':' or ','`)
  }
  return share
}
