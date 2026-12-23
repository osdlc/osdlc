# @osdlc/mac-vm

Throwaway macOS VMs on [Tart](https://tart.run) for tests that need what a process on the
developer's Mac must not touch: a real login session, launchd, a login service, a restart. A test
clones a VM from a local image, runs it headless with shared folders, runs commands in it, copies
files in and out, restarts it, and deletes it.

Safety is part of the API:

- Every VM it clones, runs, execs in, stops or deletes has a name that starts with `macvm-`.
  `checkVmName` refuses any other name before `tart` runs.
- On the host it runs `tart` and nothing else. A command meant for the guest goes through
  `tart exec <vm>`; there is no code path that runs one on the host.
- `withVm` deletes the VM when the work ends, whether it passed or threw, unless `keep` says to
  leave it (a soak of days). It deletes it too when the start or the first wait fails, and on
  SIGHUP, SIGINT or SIGTERM, then exits 129, 130 or 143. It deletes only a VM it cloned itself: it
  refuses a name Tart already has, and a clone that fails (such as two runs racing for one name)
  leaves the name alone. `bootVm` is the boot alone, with the same cleanup, for a VM left running.
- A clone sets `TART_NO_AUTO_PRUNE`, so it never prunes Tart's image cache, and `ensureImage`
  downloads an image only when asked.

## Install

```sh
npm install @osdlc/mac-vm
```

## Use

A test that installs a login service, restarts the guest and checks that launchd loaded it:

```ts
import { withVm, vmNameFor } from '@osdlc/mac-vm'

await withVm(
  'tahoe-base',
  vmNameFor('my-test'),
  { shares: [{ name: 'rw', hostPath: '/tmp/my-test' }] },
  async (vm) => {
    await vm.copyIn('./build/tool', '/Users/admin/tool')
    const run = await vm.exec(['/Users/admin/tool', 'install'])
    console.log(run.exitCode, run.stdout, run.stderr)
    await vm.reboot()
    await vm.execChecked(['/bin/launchctl', 'print', 'gui/501/my.label'])
  },
)
```

`MacVm` holds the steps: `clone`, `open` (a VM that exists), `start` (headless `tart run`, left
running when this process ends), `waitReady`, `exec`, `execChecked`, `sh`, `copyIn`, `copyOut`,
`bootTime`, `reboot`, `stop`, `delete`. `start` records the shares under the state directory, so a
later process can `open` the VM and copy files through them. `exec` runs as the guest agent's user
(`admin` in the Cirrus Labs images) with a short `PATH`: name programs by their full path.

A share appears in a macOS guest as `/Volumes/My Shared Files/<name>`. Copies go through a
read-write share; a guest restart keeps `tart run`, the shares and the guest agent.

`VmOptions.tart` is the runners `tart` goes through, `tartRunners()` by default; a test of your own
code can pass fakes built on `@osdlc/command-seam/testing`.

## State directory

VM records and `tart run` logs go to `$MAC_VM_STATE_DIR` when it is set; it must be an absolute
path. Otherwise they go to
`mac-vm`'s directory in the osdlc state home, as the osdlc
[machine-files standard](https://github.com/osdlc/osdlc/blob/main/standards/machine-files.md)
places it (`defaultStateDir()`):

| Set                       | Directory                        |
| ------------------------- | -------------------------------- |
| nothing (macOS and Linux) | `~/.local/state/osdlc/mac-vm`    |
| `XDG_STATE_HOME=/x`       | `/x/osdlc/mac-vm`                |
| `OSDLC_STATE_DIR=/s`      | `/s/osdlc/mac-vm`                |
| `OSDLC_ROOT=/r`           | `/r/state/osdlc/mac-vm`          |
| `MAC_VM_STATE_DIR=/m`     | `/m`, whatever else is set       |

## CLI

```text
mac-vm list | image <image> [--pull] | clone <image> <vm>
mac-vm start <vm> [--dir name:path[:ro]]... | wait <vm> | exec <vm> -- <cmd> [args...]
mac-vm copy-in <vm> <host-file> <guest-path> | copy-out <vm> <guest-path> <host-file>
mac-vm reboot <vm> | stop <vm> | delete <vm>
```

`mac-vm help` lists the commands, and `mac-vm help <command>` shows one.

## Stability

The package is at 0.x. Every export has an `@experimental` tag in its TSDoc and may change in a
minor release.

## Tests

`pnpm test` runs the unit tests against a fake `tart`. The integration test boots a real VM (about
a minute on an M-series Mac) and runs only when asked:

```sh
MAC_VM_INTEGRATION=1 MAC_VM_IMAGE=sequoia-base pnpm exec vitest run tests/integration.test.ts
```

## Requirements

macOS on Apple silicon with Tart 2.43 or later (Homebrew tap `openai/tools`) and an image with the
Tart guest agent, such as `ghcr.io/cirruslabs/macos-tahoe-base`. macOS runs at most two macOS VMs at
a time. Node `^22.22.2 || ^24.15.0 || >=26.0.0`.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
