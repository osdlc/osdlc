/**
 * `mac-vm`: the library's steps as commands, for a shell or a script in another language.
 * `src/bin.ts` runs it.
 */
import { EXIT, type CliContext } from '@osdlc/cli-tool'
import { commandKit, defineApp, UsageError, type App } from '@osdlc/cli-tool/command'
import { failureText } from '@osdlc/command-seam'

import { VM_PREFIX } from './name.ts'
import {
  checkShare,
  ensureImage,
  listVms,
  SHARED_FOLDERS,
  tartRunners,
  type Share,
} from './tart.ts'
import { VERSION } from './version.generated.ts'
import { MacVm, defaultStateDir, type VmOptions } from './vm.ts'

/** `name:path` or `name:path:ro`, with `path` absolute. */
export function parseShare(text: string): Share {
  const [name, hostPath, ro, ...rest] = text.split(':')
  if (!name || !hostPath || rest.length > 0 || (ro !== undefined && ro !== 'ro')) {
    throw new UsageError(`--dir takes name:path or name:path:ro, not '${text}'`)
  }
  try {
    return checkShare({ name, hostPath, readOnly: ro === 'ro' })
  } catch (error) {
    throw new UsageError(`--dir: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** `--wait-secs` in milliseconds. Refuses a value that is not a number above 0. */
function waitMs(text: string): number {
  const secs = Number(text)
  if (!Number.isFinite(secs) || secs <= 0) {
    throw new UsageError(`--wait-secs takes a number of seconds above 0, not '${text}'`)
  }
  return secs * 1000
}

const VM = { name: 'vm', required: true, help: `the VM's name, which starts with ${VM_PREFIX}` }
const WAIT_SECS = (fallback: number) =>
  ({
    'wait-secs': {
      kind: 'string',
      valueName: 'n',
      default: String(fallback),
      help: 'how long to wait for the guest to answer',
    },
  }) as const
const SHARE = {
  share: {
    kind: 'string',
    valueName: 'name',
    help: 'the read-write share to copy through (default the first)',
  },
} as const
const { command } = commandKit({ globals: {} })
const out = (ctx: CliContext, line: string) => ctx.io.stdout(`${line}\n`)

/**
 * `opts.stateDir` defaults to `defaultStateDir(ctx.env)`: the context's environment, not the
 * process's.
 */
export function makeApp(opts: VmOptions = {}): App {
  const tart = opts.tart ?? tartRunners()
  const vmOpts = (ctx: CliContext): VmOptions => ({
    ...opts,
    tart,
    stateDir: opts.stateDir ?? defaultStateDir(ctx.env),
  })
  const open = (name: string, ctx: CliContext) => MacVm.open(name, vmOpts(ctx))

  return defineApp({
    name: 'mac-vm',
    version: VERSION,
    summary: `throwaway macOS VMs on Tart; every VM name starts with '${VM_PREFIX}'`,
    description:
      `A share is seen in the guest as ${SHARED_FOLDERS}/<name>. Records and the tart run ` +
      'logs go to $MAC_VM_STATE_DIR, else the osdlc state home: ~/.local/state/osdlc/mac-vm ' +
      'on macOS and Linux, moved by XDG_STATE_HOME, OSDLC_STATE_DIR or OSDLC_ROOT.',
    commands: {
      list: command({
        interactive: true,
        summary: 'the VMs with the prefix, and their state',
        readOnly: true,
        async run(_input, ctx) {
          for (const listing of await listVms(tart, ctx.cwd)) {
            if (listing.name.startsWith(VM_PREFIX)) out(ctx, `${listing.name}\t${listing.state}`)
          }
        },
      }),
      image: command({
        interactive: true,
        summary: 'make sure Tart has the image',
        positionals: [{ name: 'image', required: true, help: 'a local image or an OCI reference' }],
        flags: {
          pull: { kind: 'boolean', help: 'download an OCI image that is not there' },
        },
        async run({ flags, positionals }, ctx) {
          const image = positionals[0]!
          out(ctx, `${image}: ${await ensureImage(tart, ctx.cwd, image, { pull: flags.pull })}`)
        },
      }),
      clone: command({
        interactive: true,
        summary: 'clone the image as a new VM',
        positionals: [{ name: 'image', required: true }, VM],
        async run({ positionals }, ctx) {
          const [image, name] = positionals as [string, string]
          await MacVm.clone(image, name, vmOpts(ctx))
          out(ctx, `cloned ${image} as ${name}`)
        },
      }),
      start: command({
        interactive: true,
        summary: 'run it headless with these shares, and wait until the guest answers',
        positionals: [VM],
        flags: {
          dir: {
            kind: 'list',
            valueName: 'name:path[:ro]',
            commaSeparated: false,
            help: 'a host folder the guest sees as a share; repeatable',
          },
          ...WAIT_SECS(300),
        },
        async run({ flags, positionals }, ctx) {
          const vm = open(positionals[0]!, ctx)
          const pid = await vm.start({ shares: (flags.dir ?? []).map(parseShare) })
          await vm.waitReady(waitMs(flags['wait-secs']))
          out(ctx, `${vm.name} is running (tart run pid ${pid}) and answers`)
        },
      }),
      wait: command({
        interactive: true,
        summary: 'wait until the guest answers',
        positionals: [VM],
        flags: WAIT_SECS(300),
        async run({ flags, positionals }, ctx) {
          const vm = open(positionals[0]!, ctx)
          await vm.waitReady(waitMs(flags['wait-secs']))
          out(ctx, `${vm.name} answers`)
        },
      }),
      exec: command({
        interactive: true,
        summary: 'run a command in the guest; exits with its code',
        positionals: [VM],
        rest: { name: 'command' },
        async run({ positionals, rest }, ctx) {
          if (rest.length === 0) throw new UsageError('exec needs a command after --')
          const result = await open(positionals[0]!, ctx).exec(rest)
          ctx.io.stdout(result.stdout)
          ctx.io.stderr(result.stderr)
          if (result.neverExited === true) {
            ctx.note(failureText(result))
            return EXIT.error
          }
          return result.exitCode
        },
      }),
      'copy-in': command({
        interactive: true,
        summary: 'copy a host file into the guest through a read-write share',
        positionals: [
          VM,
          { name: 'host-file', required: true },
          { name: 'guest-path', required: true },
        ],
        flags: SHARE,
        async run({ flags, positionals }, ctx) {
          const [name, hostFile, guestPath] = positionals as [string, string, string]
          await open(name, ctx).copyIn(hostFile, guestPath, { share: flags.share })
        },
      }),
      'copy-out': command({
        interactive: true,
        summary: 'copy a guest file to the host through a read-write share',
        positionals: [
          VM,
          { name: 'guest-path', required: true },
          { name: 'host-file', required: true },
        ],
        flags: SHARE,
        async run({ flags, positionals }, ctx) {
          const [name, guestPath, hostFile] = positionals as [string, string, string]
          await open(name, ctx).copyOut(guestPath, hostFile, { share: flags.share })
        },
      }),
      reboot: command({
        interactive: true,
        summary: 'restart the guest and wait for it',
        positionals: [VM],
        flags: WAIT_SECS(600),
        async run({ flags, positionals }, ctx) {
          const vm = open(positionals[0]!, ctx)
          const boot = await vm.reboot(waitMs(flags['wait-secs']))
          out(ctx, `${vm.name} booted again at ${new Date(boot * 1000).toISOString()}`)
        },
      }),
      stop: command({
        interactive: true,
        summary: 'stop it',
        positionals: [VM],
        async run({ positionals }, ctx) {
          await open(positionals[0]!, ctx).stop()
        },
      }),
      delete: command({
        interactive: true,
        summary: 'stop and delete it',
        positionals: [VM],
        destructive: true,
        async run({ positionals }, ctx) {
          const vm = open(positionals[0]!, ctx)
          await vm.delete()
          out(ctx, `deleted ${vm.name}`)
        },
      }),
    },
  })
}
