---
title: Installing an agent CLI in CI
description: Use agent-install from a GitHub Action or a workflow, what each harness's install does, and how to move to a new version.
---

`agent-install` installs one coding-agent CLI at a pinned version and leaves it
on `PATH`. This page shows it in a workflow, lists what each install does, and
says how to move to a new version.

## In a workflow or composite action

The runner needs Node 22 or later and, by harness: bash, curl and `env` for claude,
npm for codex, curl and tar for cursor. GitHub's hosted Ubuntu and macOS
runners have them all.

```yaml
- uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0
  with:
    node-version: '24'
- id: agent
  shell: bash
  env:
    HARNESS: claude
    VERSION: '' # empty: agent-install's default
  run: npx --yes @osdlc/agent-install@0.1.0 "$HARNESS${VERSION:+@$VERSION}"
- run: claude --version # on PATH from here on
```

Pass inputs through `env`, not `${{ inputs.* }}` inside `run:`, so an input
cannot inject shell. The step's outputs are `cli-path` and `version`, as
`steps.agent.outputs.cli-path`.

Pin `@osdlc/agent-install` to an exact version. Its default versions and
cursor checksums change only in a new release of the package, so the pin
fixes which CLI a workflow gets when it names no version.

## What each install does

`agent-install <harness> --dry-run` prints the steps for this machine. In
short:

- **claude** downloads `https://claude.ai/install.sh` and runs it with the
  version as its argument and the home folder as `HOME`. The script puts
  `claude` in `~/.local/bin`.
- **codex** runs `npm install --global --prefix ~/.local @openai/codex@<version>`,
  so `codex` lands in `~/.local/bin` too.
- **cursor** downloads
  `https://downloads.cursor.com/lab/<version>/<os>/<arch>/agent-cli-package.tar.gz`,
  checks its SHA-256, unpacks it into
  `~/.local/share/cursor-agent/versions/<version>`, and links
  `~/.local/bin/agent` and `~/.local/bin/cursor-agent` to it. That is what
  cursor's own install script does, at the build you chose rather than the
  newest one.

Every install then runs the CLI with `--version` and fails unless that exits 0.
The downloads of claude's script and cursor's tarball use curl with
`--proto =https --tlsv1.2 --retry 3`; claude's script and npm fetch the rest
their own way.

## Moving to a new version

To install a version other than the default, name it:
`agent-install codex@0.170.0`. A claude or codex version is `X.Y.Z`. A cursor
build is a date and a commit, as in `2026.11.05-86047df`, and needs its
checksum unless the package has it built in:

```sh
url=https://downloads.cursor.com/lab/2026.12.01-abc1234/linux/x64/agent-cli-package.tar.gz
curl -fsSL "$url" | sha256sum
agent-install cursor@2026.12.01-abc1234 --sha256 <the hex above>
```

Where there is no `sha256sum`, as on some Macs, use `shasum -a 256`.

A checksum is per platform: a workflow on Linux and macOS runners needs one for
each, and passes the one for the runner it is on.

To move a default, change `DEFAULT_VERSIONS` in `src/harnesses.ts` and, for
cursor, add the new build's four checksums to `CURSOR_CHECKSUMS`. That is a
minor release. The same versions and checksums are kept in other places of this
repository; search it for the old version and change these together:

- the Rust crate, `packages/rust/agent-install`: `src/harnesses.rs`, the
  example at the top of `src/lib.rs` (a cursor checksum) and `tests/cli.rs`
  (claude's version);
- the actions under `packages/gh-actions`: `agent-setup`'s `setup.sh` and
  `action.yml`, and the default in the `action.yml` of `claude-pr`, `codex-pr`
  or `cursor-pr`. `setup.sh` has checksums for its own default cursor build
  only, so it refuses `cursor-pr`'s default when the two differ;
- the READMEs of both packages and of those actions.

Then run `pnpm run conformance:write` in this package's folder to rewrite the
shared suite.

## Failures

The exit code says what to do: `2` means the command line is wrong (an unknown
harness, a malformed version or checksum); `1` means the install could not be
done: an unsupported platform, a cursor build with no checksum, a download that
does not match its checksum, or a step that failed. `128` plus a signal's number
means SIGINT, SIGTERM or SIGHUP stopped the install. When a program fails, the
message names the step and quotes the program's error, after what ended the
program if it ran out of time or a signal ended it. Under `--json` the error
document's `code` is the `AgentInstallError` kind, or `error` when a folder, file
or link could not be made, removed, read or written.
