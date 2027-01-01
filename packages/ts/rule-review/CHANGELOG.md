# @osdlc/rule-review

## [Unreleased]

## [0.4.25] - 2026-12-29

### Changed

- 9318fda: `rule-review` depends on `zod`, which `rule-review dev` now needs.
- Updated dependencies:
  - @osdlc/cli-tool@0.29.0

## [0.4.24] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/agent-call@0.20.0
  - @osdlc/cli-tool@0.28.0
  - @osdlc/intersect@0.4.0

## [0.4.23] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/agent-call@0.19.2
  - @osdlc/cli-tool@0.27.0
  - @osdlc/command-seam@0.16.3
  - @osdlc/intersect@0.3.3
  - @osdlc/path-guard@0.3.3
  - @osdlc/typed-git@0.25.3
  - @osdlc/ux@0.2.0

### Security

- fa0027e: a path no longer passes for another one through a link whose target holds a `..`, or through folders deeper than the operating system's path limit.

  - `nodeGuard` and `nodeResolver` in `@osdlc/path-guard` read a `..` in a link's target as the OS does, on Linux and macOS. They folded it as text, so a file outside the root could count as inside. On macOS a real path now has the case each name has on disk.
  - On Linux and macOS, a path that is, or whose links lead to one that is, too long for the operating system is `unresolvable`: `PathGuard.resolve` and `PathGuard.realPath` throw a `PathError` of that kind, `tryResolve` returns null and `contains` answers false. The part beyond the limit was read as missing. A `Resolver` of your own reports such a path with an error whose `code` is `ENAMETOOLONG`.
  - `@osdlc/trust-repo` refuses a root that is or leads to such a path: every store method and the gate reject it with that `PathError`, and so does a policy with `paths` rules. A `paths` pattern like that matches nothing. In both cases above a folder could count as trusted because another one was. On macOS a grant made for a root typed in another case than the disk's no longer counts; run the tool's `trust` again.
  - `@osdlc/agent-seat`, `@osdlc/markdown-vault-bases` and `@osdlc/rule-review` handle the new error: such a path is no other path's equal, lies outside the vault, and is not read.
- fd7f7a4: the installed command no longer hands off to the copy of this package in the `node_modules` of the repository you stand in, so a repository cannot choose which copy of the tool runs. To run the version a project pins, start the command there with `npx --no-install` or `pnpm exec`. `dev link` works as before.

## [0.4.22] - 2026-12-23

### Changed

- 9429d5d: Fixes, and corrections to the README, the guide and the help text.

  - An `@path` in a code span or a fenced code block of a `CLAUDE.md` or `AGENTS.md` is no longer imported, as in Claude Code. The file it named was added to the prompt as rules.
  - With `maxImportDepth` 3 or more, files that import each other through a sibling `CLAUDE.md` or `AGENTS.md` are inlined. They were left out, and their rules with them.
  - `--base <branch>` compares with the branch when a tag has the same name. It compared with the tag, which could leave the changeset empty. When `--base main` means `origin/main`, a tag or a local branch with that whole name does not take its place either. `resolveBase` returns the full ref for such a branch, and `defaultBase` no longer takes a tag named `main` for the branch.
  - A file replaced by a symlink counts as changed for `rule-review checks`, `stagedFiles`, and `changedFiles` with `existingOnly`. It was left out, so no check ran on it.
  - `rule-review checks --all` leaves out a tracked file that is not on disk, which a script could not read.
  - `rule-review checks --staged` before the first commit sets `CHECK_BASE` to the empty tree. It was `HEAD`, which does not resolve yet.
  - `readCheckFolder` returns absolute paths for a relative folder, as documented, so `runChecks` finds the scripts when the project root is not the working directory. It reads the whole leading comment block of a script. A header past the first 4096 bytes was ignored, or cut short.
  - The report counts the files whose judgement ran (`1 of 3 changed files`) instead of every changed file, and says when `--exclude` dropped every file that a rule file governs.
  - A judgement that failed keeps the cost and the token count the engine reported.
  - Spaces at the end of a diff's last line reach the judge.
- Updated dependencies:
  - @osdlc/intersect@0.3.2

## 0.4.21

### Patch Changes

- Updated dependencies [04325d0]
  - @osdlc/cli-tool@0.26.0

## 0.4.20

### Patch Changes

- Updated dependencies [323f422]
  - @osdlc/cli-tool@0.25.0

## 0.4.19

### Patch Changes

- 0e9386e: The empty tree a first commit is compared against now comes from typed-git's `objectFormat` and `emptyTreeId`, so rule-review runs no git argv of its own. The id is the same, in SHA-1 and SHA-256 repositories.
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
  - @osdlc/typed-git@0.25.0

## 0.4.18

### Patch Changes

- Updated dependencies [c2736a4]
  - @osdlc/agent-call@0.19.0

## 0.4.17

### Patch Changes

- Updated dependencies [1bc5229]
  - @osdlc/agent-call@0.18.0

## 0.4.16

### Patch Changes

- Updated dependencies [e798e91]
  - @osdlc/agent-call@0.17.0

## 0.4.15

### Patch Changes

- Updated dependencies [cd3c10f]
- Updated dependencies [fba8690]
  - @osdlc/agent-call@0.16.0
  - @osdlc/typed-git@0.24.0

## 0.4.14

### Patch Changes

- Updated dependencies [258b109]
  - @osdlc/cli-tool@0.24.0

## 0.4.13

### Patch Changes

- Updated dependencies [f65f8b3]
- Updated dependencies [9c11a22]
- Updated dependencies [e4fd2d8]
- Updated dependencies [7d512a5]
- Updated dependencies [5561c33]
- Updated dependencies [bfb3e24]
- Updated dependencies [d232f10]
  - @osdlc/cli-tool@0.23.0
  - @osdlc/command-seam@0.16.0
  - @osdlc/typed-git@0.23.0
  - @osdlc/agent-call@0.15.1

## 0.4.12

### Patch Changes

- Updated dependencies [0b3fbfa]
  - @osdlc/cli-tool@0.22.0

## 0.4.11

### Patch Changes

- Updated dependencies [ebdb5ad]
  - @osdlc/typed-git@0.22.0

## 0.4.10

### Patch Changes

- Updated dependencies [3f84b08]
  - @osdlc/typed-git@0.21.0

## 0.4.9

### Patch Changes

- Updated dependencies [1ba6088]
  - @osdlc/typed-git@0.20.0

## 0.4.8

### Patch Changes

- Updated dependencies [fa8118b]
- Updated dependencies [63b5800]
- Updated dependencies [976bbee]
- Updated dependencies [976bbee]
- Updated dependencies [6d37030]
- Updated dependencies [c8470d6]
- Updated dependencies [0ce8abc]
- Updated dependencies [9c0f5ae]
  - @osdlc/agent-call@0.15.0
  - @osdlc/cli-tool@0.21.0
  - @osdlc/command-seam@0.15.1
  - @osdlc/typed-git@0.19.0

## 0.4.7

### Patch Changes

- Updated dependencies [b0ff1b3]
- Updated dependencies [cb56f16]
  - @osdlc/typed-git@0.18.0

## 0.4.6

### Patch Changes

- Updated dependencies [acf57e6]
  - @osdlc/cli-tool@0.20.0

## 0.4.5

### Patch Changes

- Updated dependencies [6236a97]
  - @osdlc/typed-git@0.17.0

## 0.4.4

### Patch Changes

- Updated dependencies [55b4303]
- Updated dependencies [cde222c]
  - @osdlc/cli-tool@0.19.0
  - @osdlc/typed-git@0.16.0

## 0.4.3

### Patch Changes

- Updated dependencies [6c329b7]
  - @osdlc/agent-call@0.14.0

## 0.4.2

### Patch Changes

- Updated dependencies [9a1d13c]
  - @osdlc/agent-call@0.13.0

## 0.4.1

### Patch Changes

- Updated dependencies [912296d]
  - @osdlc/typed-git@0.15.0

## 0.4.0

### Minor Changes

- ee57f10: **Breaking:** first public release, as `@osdlc/rule-review` with the command `rule-review`. Review a change
  against the `CLAUDE.md` and `AGENTS.md` files that govern it: one headless agent judgement per
  rule file, over only the files it governs. `rule-review checks <folder>` runs a folder of
  path-scoped check scripts (experimental). The package was developed, unpublished, as
  `@osdlc/agent-dev` with the command `dfv`; neither name stays as an alias.
  
  **Added**
  
  - Rule sources come from providers. `instructionFiles()` reads `CLAUDE.md` and `AGENTS.md`, each
    governing its own directory, with `@path` imports inlined two levels deep from inside the
    repository. `discoverSources` gathers sources from every provider.
  - `planJobs` pairs each source with the changed files its patterns match and splits a broad
    source into shards of at most `maxFilesPerJob` files.
  - `review` judges each planned job through `@osdlc/agent-call`, read-only, against a findings
    schema (`FINDINGS_SCHEMA`, `buildSpec`). `meetsFloor` and `exitCodeFor` grade the findings.
    `estimateTokens`, `formatTokens` and `jobLabel` describe a run for a dry-run report.
  - `reviewChanges(options)` reads the changeset, the rule sources and the diffs from a checkout and
    runs the review in one call. It throws `ChangesetError` (`kind` `not-a-repository` or
    `bad-base`) when it cannot start, and typed-git's `FailureError` when git itself cannot run.
  - `changedFiles`, `stagedFiles`, `trackedFiles`, `fileDiffs`, `resolveBase` and `defaultBase`
    read the changeset from git. Each takes a directory path or a `Git` from `@osdlc/typed-git`.
  - `ScopeError`: a scope or `--exclude` pattern the matcher cannot read stops the run and names
    the pattern. The command exits 10.
  - `signal` on `review` and `reviewChanges`: aborting kills every running agent. The command
    forwards SIGINT and SIGTERM and exits 130.
  - `--strict` exits 11 when a judgement could not complete.
  - The command line follows the osdlc CLI standard. Exit codes: 0 clean or advisory, 1 findings
    at or above the floor with `--blocking` (a failed check for `checks`), 2 a command line that
    cannot run as typed, 10 a run that could not complete, 11 an incomplete run with `--strict`,
    22 `git` not installed, 24 no repository, 130 interrupted. `--json` prints one document that starts with
    `schemaVersion: 1` and `kind` (`review`, `checks`, `checks-plan`); a failure under `--json`
    prints the standard error document. Flags and help are declared with `defineCli` from
    `@osdlc/cli-tool`, so `-C` is also `--dir`.
  - `rule-review --version` prints the version. `rule-review dev` and `RULE_REVIEW_HOME` run the
    command from a development checkout.
  - `rule-review checks <folder>`, and the experimental check-folder exports, run a folder of numbered
    check scripts selected by the changeset.
  
  **Changed**
  
  - Breaking: `verify` is `review`, and `VerifyConfig`, `VerifyJob`, `VerifyRun` and
    `VerifyOptions` are `ReviewConfig`, `ReviewJob`, `ReviewRun` and `ReviewOptions`.
  - Breaking: no longer exported: `selectByScope`, `ScopeEntry`, `ScopeSelection`,
    `parseFindings`, `mergeFindings`, `BYTES_PER_TOKEN`, `gitFileLister`, `parseCheckName`,
    `parseTimeoutHeader`, `parseAppliesToHeaders`, `nameSkipReason`, `compareChecks`, `checkEnv`,
    `DEFAULT_SCOPE`, `PROMPT_UNSUPPORTED`, `formatDuration`, `checksMain` and `CHECKS_USAGE`.
  - Breaking: `DEFAULT_CONFIG` is frozen. Spread it to change a field.
  - Breaking: `Changeset` is `{ files: readonly string[]; base: string }` and is what `planChecks`
    and `RunChecksOptions.changeset` take. The check-folder exports are marked `@experimental`.
  - Breaking: the package ships compiled ESM only and runs on Node.js
    `^22.22.2 || ^24.15.0 || >=26.0.0`. The `bun` export condition is gone.
  - `review` refuses an unknown engine before any agent starts. The command refuses one as a usage
    error.
  - A reply that is not a findings object fails its judgement and marks the run incomplete, instead
    of reading as clean.
  - Scope patterns match dot paths, so `**` covers `.github/` and `.env`.
  - A renamed file is listed under its old path as well as its new one.
  - `rule-review checks` no longer passes deleted files to check scripts.
  - `ChangesReview` is named `ReviewChangesResult`. `FINDINGS_SCHEMA` and `SEVERITY_ORDER` are frozen.
  - `AgentCallSpec` and `AgentResult` are re-exported, for a custom `Dispatch`.
  - `--json` prints the whole run, with `projectRoot`, `changedFiles` and `config`, also when
    nothing changed.
  
  **Fixed**
  
  - `defaultBase` answers `main`, or `master` when only that exists, in a repository with no
    `origin/HEAD`, instead of throwing.
  - A changeset can be read before the first commit, so a pre-commit hook does not block it.
  - A changed path is read literally, so `pages/[id].vue` is a name and not a character class, and
    a directory named `[id]` scopes to itself.
  - A tracked file whose name only ends in `CLAUDE.md` or `AGENTS.md`, such as `SUBAGENTS.md`, is
    not a rule source.
  - `@path` imports within the depth limit are inlined whatever their order.
  - Findings from two sources at the same depth no longer interleave.
  - A `CLAUDE.md` symlinked to, or importing, its sibling `AGENTS.md` is judged once.
  - A conflicted path appears once in `trackedFiles`.
  - A path git cannot render is left out of `fileDiffs`, and a diff that fails stops the run with
    exit 10 instead of a stack trace.
  - A `configFor` that throws rejects the run before any agent starts. A job that rejects aborts
    the jobs still running, and an aborted run starts no more agents.
  - Settings are checked when a run starts: an unknown engine, a `concurrency` that is not a positive integer or `Infinity`, a negative `maxFilesPerJob`, a non-positive `timeoutMs` or an unknown `severityFloor` rejects the run with the setting's name, before any agent starts. A `NaN` concurrency used to start no judgement at all.
  - A directory path given to the changeset readers reads the whole checkout from its top level, whichever subdirectory it names.
  - The prompt fences the rules and each diff with tags whose suffix is a hash of their contents, so a change that contains `</file>` or `</rules>` cannot close its block early.
  - A judgement none of whose files has a diff is not sent to the agent; it is recorded as not judged, in a dry run too.
  - An error that stops a run exits 10, never 1, so a CI step can tell findings from a run that could not complete.
  - `rule-review checks --base <rev>` sets `CHECK_BASE` to the fork point the files were measured from, so `git diff "$CHECK_BASE"` shows the same change; with no changeset, an inherited `CHECK_BASE` is unset.
  - A branch named like a sha or containing `@` is resolved as a branch.
  - `DEFAULT_CONFIG.exclude` is frozen too.
  - A `CLAUDE.md` that imports its sibling `AGENTS.md` inlines it whole, deep imports included, so the two are judged once; discovery reads only the instruction files whose directory holds a changed file.
  - What the command prints has terminal controls removed, so a finding, an agent error or a check's output cannot move the cursor or recolor the terminal.
  - A check script's headers are read from its first 4 KiB without reading the whole file.
  - After an abort, `runChecks` no longer reports skip rows for files that never had a turn.
  - `--concurrency` and `--max-files` refuse `1.5`, `1e2` and `0x10`.
  - A `-C` directory that does not exist exits 24, as a directory outside git does.
  - A flag's value cannot be another flag: `--base --json` is refused, not read as the ref `--json`.

## History before the first public release

These versions were never published. They are rebuilt from the git history, under the
development name `@osdlc/agent-dev` and the command `dfv`.

### [0.3.1] - 2026-10-18 (unpublished)

#### Fixed

- The error text of a failed judgement carries more detail. A nonzero exit joins the parser's
  text and the stderr tail, and a caller abort reads `aborted by the caller`.

### [0.3.0] - 2026-10-17 (unpublished)

#### Changed

- Breaking: `defaultBase`, `resolveBase`, `changedFiles`, `stagedFiles`, `trackedFiles` and
  `fileDiffs` take a `Git` from `@osdlc/typed-git`.

### [0.2.5] - 2026-10-14 (unpublished)

#### Fixed

- `dfv checks` says why a script check errored: `timed out after <n>s`, `interrupted`,
  `failed to start` or `terminated by <signal>`, and the runner's own message when the script
  wrote nothing to stderr.

### [0.2.4] - 2026-10-11 (unpublished)

#### Added

- `dfv checks` selects script checks by the changeset: `--base <rev>`, `--staged` and `--all`,
  `# applies_to: <glob>` script headers, the in-scope files on stdin and `CHECK_BASE` in the
  environment. A script with no matching file is skipped with `no changed files in scope`.
- `selectByScope`, `stagedFiles` and `trackedFiles` are exported.

### [0.2.3] - 2026-10-11 (unpublished)

#### Added

- `extraArgs` in the settings: flags handed to the agent before the prompt.

### [0.2.2] - 2026-10-11 (unpublished)

#### Added

- `dfv checks` runs a folder of numbered script checks one at a time and reports a verdict for
  each.

### [0.2.1] - 2026-10-11 (unpublished)

#### Fixed

- Instruction files and their `@path` imports are read only from inside the project root.

### [0.2.0] - 2026-10-10 (unpublished)

#### Changed

- Breaking: `--engine gemini` is now `--engine antigravity`.

### [0.1.1] - 2026-09-28 (unpublished)

#### Added

- `resolveBase` is exported, and `--json` carries `resolvedBase`.

#### Fixed

- A branch ahead of or diverged from its remote is diffed against the local branch, not the
  remote's older tip. The remote is preferred only when the local branch is behind it.

### [0.1.0] - 2026-09-05 (unpublished)

#### Added

- Review a changeset against the `CLAUDE.md` and `AGENTS.md` files whose scope covers it, one
  agent judgement per file, with rule sources from providers. The `dfv` command with
  `--base`, `--engine`, `--model`, `--json`, `--dry-run`, `--blocking`, `--exclude`,
  `--severity`, `--concurrency`, `--max-files` and `-C`.
