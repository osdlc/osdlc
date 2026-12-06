---
title: Installing an agent CLI in CI
description: Use agent-install from a GitHub Action or a workflow, what each harness's install does, and how to move to a new version.
---

`agent-install` installs one coding-agent CLI at a pinned version and leaves it
on `PATH`. This page shows it in a workflow, lists what each install does, and
says how to move to a new version.

## In a workflow or composite action

The runner needs Node 22 or later, curl, and, for cursor, tar. GitHub's
hosted Ubuntu and macOS runners have all three.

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
  version as its argument. The script puts `claude` in `~/.local/bin`.
- **codex** runs `npm install --global --prefix ~/.local @openai/codex@<version>`,
  so `codex` lands in `~/.local/bin` too.
- **cursor** downloads
  `https://downloads.cursor.com/lab/<version>/<os>/<arch>/agent-cli-package.tar.gz`,
  checks its SHA-256, unpacks it into
  `~/.local/share/cursor-agent/versions/<version>`, and links
  `~/.local/bin/agent` and `~/.local/bin/cursor-agent` to it. That is what
  cursor's own install script does, at the build you chose rather than the
  newest one.

Every install then runs the CLI with `--version` and fails if it does not
answer. Every download uses curl with `--proto =https --tlsv1.2 --retry 3`.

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

A checksum is per platform: a workflow on Linux and macOS runners needs one for
each, and passes the one for the runner it is on.

To move a default, change `DEFAULT_VERSIONS` in `src/harnesses.ts` and, for
cursor, add the new build's four checksums to `CURSOR_CHECKSUMS`. That is a
minor release.

## Failures

The exit code says what to do: `2` means the command line is wrong (an unknown
harness, a malformed version or checksum); `1` means the machine is: an
unsupported platform, a cursor build with no checksum, a download that does not
match its checksum, or a step that failed. The message names the step and
quotes its error. Under `--json` the error document's `code` is the
`AgentInstallError` kind.
