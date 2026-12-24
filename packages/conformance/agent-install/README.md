# agent-install

Installs a pinned coding-agent CLI (claude, codex or cursor) on Linux or
macOS. This family covers the pure part: the harness tables, the steps an
install plans, the line each step prints, and the `agent-install` command up
to the point where it would run something.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/agent-install` (reference) | TypeScript | `packages/ts/agent-install` |
| `agent-install` | Rust | `packages/rust/agent-install` |

`suite.json` holds the cases. Each section's `description` says what a case
gives and takes. Write a new case's `input` by hand, then run

```sh
pnpm --filter @osdlc/agent-install conformance:write
```

to write its `expect` or `error`. Never write those by hand.

| Section | TypeScript | Rust |
|---|---|---|
| `tables` | `HARNESSES`, `DEFAULT_VERSIONS`, `VERSION_PATTERNS`, `CURSOR_CHECKSUMS` | `HARNESSES`, `Harness::default_version`, `Harness::version_pattern`, `CURSOR_CHECKSUMS` |
| `is_harness` | `isHarness` | `is_harness` |
| `version_pattern` | `VERSION_PATTERNS[h].test` | `Harness::accepts_version` |
| `plan_install` | `planInstall` | `plan_install` |
| `describe_step` | `describeStep` | `describe_step` |
| `cli` | `main` in `src/cli.ts` | `cli::run` |

`plan_install` crosses each harness with five platforms, eight architecture
names and three kinds of version, and adds the cleaning of workflow inputs
(carriage returns, and exactly the white space JavaScript's `trim` takes) and
every check's refusal.

## Error kinds

An `error.kind` is the TypeScript `AgentInstallError` kind with `-` written
`_`: `usage`, `unsupported`, `no_checksum`. The Rust crate's
`ErrorKind::as_str` spells them as TypeScript does (`no-checksum`), and its
runner makes the same change. Plan errors also compare the message.

## Not in the suite

- Running a plan (downloads, the checksum of a file, unpacking, links, the
  installers, the `--version` check) and the GitHub Actions files the command
  appends to. They need a disk and programs, so each implementation tests
  them with a fake runner in its own tests.
- Errors the command's argument parser reports itself, such as an unknown
  option or a missing `--sha256` value. The TypeScript command uses Node's
  `parseArgs`, whose wording can change between Node releases, and the Rust
  command uses clap. Both exit 2 with code `usage`; the Rust command words the
  common ones as Node does, and each side's tests check them.
- Defaults read from the machine: the home folder, the temp folder, and this
  machine's platform and architecture. Every case passes them. A relative home
  or work folder starts at the current folder, so its plan is the machine's too.
- Plans and dry runs on Windows: a plan's paths are joined with the
  platform's separator, so those cases are marked `unix`.
- Paths with `..` or repeated separators: Node's `path.join` normalizes them
  and Rust's `Path::join` does not, so a plan from such a home, work folder or
  `RUNNER_TEMP` differs in spelling, not in the folder it names, unless a `..`
  follows a symbolic link.
