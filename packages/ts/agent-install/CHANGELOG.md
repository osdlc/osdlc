# @osdlc/agent-install

## 0.1.0

- First version. `agent-install <harness>[@<version>]` installs claude, codex
  or cursor under `~/.local` on Linux or macOS, checks the cursor tarball
  against its SHA-256, runs the CLI's `--version`, and on a GitHub Actions
  runner adds the CLI's folder to `GITHUB_PATH` and writes `cli-path` and
  `version` to `GITHUB_OUTPUT`. `--dry-run` prints the steps; `--json` prints
  one document. The library exports `planInstall`, `runPlan`, `installAgent`
  and `describeStep`. The default versions and cursor checksums are those of
  osdlc/osdlc's `agent-setup` action: claude 2.1.319, codex 0.162.0, cursor
  2026.11.05-86047df.
