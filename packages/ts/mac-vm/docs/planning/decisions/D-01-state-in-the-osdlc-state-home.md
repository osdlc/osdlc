# D-01: VM records and logs go in the osdlc state home

Status: proposed

## Context

`MacVm.start` writes a record per VM (its shares, its log, the `tart run` pid) and appends the
`tart run` output to a log. A later process reads the record to copy files through the VM's
shares, so both outlive the process that wrote them. They need a directory that is the same for
every process on the machine, that a test can move, and that is not a cache, since a record lost
mid-run breaks `copyIn` and `copyOut` for a VM still running.

Before the move into osdlc the package took its directory from its first user's own wrapper over
`@osdlc/tiered-dirs`, which fixed that user's vendor and variables. A library cannot depend on its
first user.

## Decision

`defaultStateDir(env)` returns `env.MAC_VM_STATE_DIR` when it is set, and throws when that value
is not absolute, since a relative one would name another directory from each working directory.
Otherwise it returns
`mac-vm`'s directory in the osdlc family's state home, as the osdlc
[machine-files standard](../../../../../../standards/machine-files.md) places a tool's files:
`osdlcDirs()` from `@osdlc/ecosystem` (`standalone('osdlc')` with `envVars('OSDLC')`, pinned to
the Xdg convention), then `.state().app('mac-vm')`.

| Set                       | Directory                     |
| ------------------------- | ----------------------------- |
| nothing (macOS and Linux) | `~/.local/state/osdlc/mac-vm` |
| `XDG_STATE_HOME=/x`       | `/x/osdlc/mac-vm`             |
| `OSDLC_STATE_DIR=/s`      | `/s/osdlc/mac-vm`             |
| `OSDLC_ROOT=/r`           | `/r/state/osdlc/mac-vm`       |
| `MAC_VM_STATE_DIR=/m`     | `/m`, whatever else is set    |

An `env` passed in, such as the CLI's context environment, is the only environment read. With
`process.env`, tiered-dirs puts a test run's directories under a temporary root.

## Alternatives

- **A root of its own, `standalone('mac-vm')`, as `@osdlc/cli-tool`'s update check does.** Not
  pinned, it resolves under the native convention, so on macOS the records would go to
  `~/Library/Application Support/mac-vm`. The machine-files standard keeps that shape only for
  tools written before it, and asks a tool in the `@osdlc` scope to use the family root.
- **`systemDirs` from `@osdlc/config-layers` with the osdlc vendor, written out here.** The same
  paths, but `osdlcDirs` is the one place the pin is written, and pr-update already uses it.

## Consequences

The package depends on `@osdlc/ecosystem`, so its Node range is that package's,
`^22.22.2 || ^24.15.0 || >=26.0.0`. A user of the earlier private package that relied on its old
default directory sets `MAC_VM_STATE_DIR` to keep it.
