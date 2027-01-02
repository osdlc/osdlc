# @osdlc/workstation-cleaner

All notable changes to `@osdlc/workstation-cleaner` are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses
[Semantic Versioning](https://semver.org/) with 0.x rules: a minor release may break.

## [Unreleased]

## [0.12.0] - 2027-01-02

### Changed

- f9ac4a6: a target may be a folder of checkouts for every plugin, and `cargo` finds more `target/` folders.

  - `cargo`, `node` and a descriptor's `project` entries now search a target that is not itself a checkout, so `"targets": ["~/dev/repos"]` sweeps every repository below it, up to three levels down, with each repository's worktrees and the clones nested in it. Before, such a target gave those plugins nothing and no warning. If you already have one, `cargo` and `node` list rows they did not list before, under the same checks; look at `status` before your next `clean`. `plugins.node.enabled: false` leaves `node`'s out.
  - A target that leads to no checkout, a folder that cannot be read, a search that stopped at its depth or time limit, and a repository git does not answer for are now warnings. Each question to git has a 10 second limit, so one stuck repository does not hold up the rest.
  - `cargo` finds the `target/` beside any `Cargo.toml` in a checkout, such as `packages/rust/target`, not only the one at its top.
  - `cargo` reads the fingerprints of cargo 1.100 and later, which are in a new place. Before, a `target/` built only with such a cargo was never listed, and one first built with an older cargo counted as idle although it was in use.
  - `cargo` no longer passes over a `target/` with no `CACHEDIR.TAG` in silence. One beside a `Cargo.toml` that cargo filled, that git ignores and that holds nothing else is a candidate; one with weaker proof is held for review and costed `lost`, so it needs a pick and `--allow discard-user-data`.
  - `cargo` and `node` refuse a folder with files git tracks in it, such as a committed `node_modules` (`tracked-files`), or that git cannot be asked about (`git-unknown`).
  - `cargo config get`, asked to see whether incremental builds are off, no longer lets rustup install the toolchain a checkout pins.
  - Added: `ctx.warn(text)` in a plugin's `discover`, which adds a line to the run's warnings.
- Updated dependencies:
  - @osdlc/cli-tool@0.29.1
  - @osdlc/typed-git@0.25.4
  - @osdlc/repo-cleaner@0.32.5

### Fixed

- 21d1aef: `discoverCheckouts` and `scanForCheckouts` find a checkout whose folder name starts with a dot, such as a clone of an owner's `.github` repository. Dot-named folders that are not checkouts are still not entered. A scan of a home folder now also finds clones such as `~/.oh-my-zsh`. The locator in `@osdlc/ecosystem`, a directory target of `@osdlc/repo-cleaner` and the checkout search of `@osdlc/workstation-cleaner` find them too.

## [0.11.2] - 2026-12-29

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.29.0
  - @osdlc/repo-cleaner@0.32.4

## [0.11.1] - 2026-12-28

### Changed

- 685442e: The message for a worktree whose commit changed since the sweep no longer says that it is on no branch. It can be on one.
- Updated dependencies:
  - @osdlc/cli-tool@0.28.0
  - @osdlc/repo-cleaner@0.32.3

## [0.11.0] - 2026-12-26

### Added

- ae239a4: a shipped `bun` descriptor, and two descriptor fields it needs.

  - `bun` prunes bun's package cache with `bun pm cache prune --max-age 30`, which removes the package versions bun downloaded more than 30 days ago. The cache is found as bun finds it: `BUN_INSTALL_CACHE_DIR`, `install.cache.dir` in the global bunfig, `BUN_INSTALL`, `XDG_CACHE_HOME`, then `~/.bun/install/cache`. Its cost is `re-download`, since bun does not record when an install last used a version. A running `bun` or `bunx` refuses it as `in-use`.
  - `removes: old` marks a command that removes only what is older than an age it sets. It runs with no idle check, as `removes: unused` does, but may not say `costDescription: none`.
  - `minVersion` names the first version of the command's program that has the command. The program's `--version` is read once per survey, and an older program, one that prints no version, or one whose `--version` fails or times out, counts as not on PATH: a prune is listed with a `no-prune-tool` protest and left alone. bun before 1.4.4 reads `bun pm cache prune` as `bun pm cache` and removes nothing, so the `bun` descriptor sets `minVersion: 1.4.4`.

### Changed

- 376267a: The main entry exports the types its public signatures use: `ResultSummary` and the types inside it (`ResultOutcome`, `ResultSection`, `ResultCard`, `ResultRow`, `Tally`), `Tilde`, `GrantedFor`, `MountOptions` and `DescriptorSettings`, so a caller can name what `summarize`, `outcomeOf`, `CleanOptions`, `ToolchainsOptions` and `descriptorPlugin` take and return. The TSDoc of `RunOutcome`, `DropReason`, `DeleteOutcome` and `Level` says that more values may be added in a minor release. Tests pin the exports of the main entry and `./testing`, values and types, as one already pins `./plugin`'s. No export is removed.
- 0ee4c72: Every export of each entry point has TSDoc, so the shipped `.d.ts` files explain each item in an editor; a test keeps it so. The README has one Install section, for the command and the library, a library quick start right after the command line's, and an API reference: a table of the entry points and their main items, with a link to the shipped declaration files.
- 70002d1: The README links three short decision notes written for readers outside the project: the plugin model, why it runs only when a person runs it, and the name.
- e8fbd7c: The examples run against the built package, as a user's program would, with `pnpm run examples` (CI runs it as `check:extra`, after the build), and no longer against the source. Every TypeScript block in the README is in an example that runs it, and a test fails when one is not. That fixed two blocks that did not compile as shown: the `readDescriptor` example now uses what it reads, and the delete example drops an unused parameter. New examples cover the built-in plugins, saved plans and receipts, descriptors and the plugin helpers. The README lists the exports no example runs, as reference only, and a test keeps that list complete.
- 3aa6614: The README, the shipped `.d.ts` comments and the error messages no longer name internal ids or tools a reader outside the repository cannot look up, and the README's links to the package's guides use absolute GitHub URLs, so they work on npm too. A descriptor command that names no folder is refused with `must name the checked folder, as a {path} argument or in env`, without the trailing `(D13)`.
- 949f917: The package's npm keywords add `disk-space`, `cache`, `git` and `cli`, so a search for those finds it.
- e7c9a05: The README states the platforms: macOS and Linux; Windows untested. It says what to expect on Windows today: the package installs and runs, but the plugins that check running programs refuse what they cannot check, since Windows has no `ps` or `lsof`, and the shipped descriptors have no Windows folders.
- 369f4bd: The README opens with the problem it solves, who it is for and when not to use it, and a "Compared with" section: npkill, kondo, disk-space-saviour, single-tool prune commands and repo-cleaner on its own, each with when to pick it instead.
- 05cc7ce: The README has a Stability section. The package stays on 0.x. `./plugin`, `./testing` and the rest of the main entry are stable: a change that breaks one comes only in a minor release marked **Breaking:**. The main entry's command-line and web-view parts are marked `@experimental` and may change in any minor release: the plan and receipt file functions, the result summaries (`summarize`, `summaryText`, `outcomeOf`), the selection checks, loading plugins and descriptors as the command line does, and a few helpers the built-in plugins share. Nothing is removed. A test fails when the README's list and the `@experimental` tags disagree.

## [0.10.10] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.27.0
  - @osdlc/command-seam@0.16.3
  - @osdlc/config-layers@0.13.3
  - @osdlc/path-guard@0.3.3
  - @osdlc/repo-cleaner@0.32.2
  - @osdlc/typed-git@0.25.3
  - @osdlc/ux@0.2.0

### Fixed

- 91cb080: One worktree that cannot be read no longer stops the sweep of its whole repository. It is `blocked`, and the other worktrees and branches are judged as usual.

  - A worktree with a broken submodule is `blocked` with `submodule-unreadable`. Before, the repository failed with "This is not a git repository", and when the submodule's `.git` was an empty directory, the sweep hung.
  - One with a damaged index, or a `.git` file that names a git dir that is gone, is `blocked` with the new blocker `worktree-unreadable`. `evidence.readError` says why, and `evidence.dirtyFiles` and `evidence.unpushedCommits` are absent.
  - So is one whose directory you may not enter. Before, it was taken for a worktree that is gone, and its record was offered for a prune.
  - So is one inside the main checkout whose `.git` is no repository. git reads the main checkout there, so it was judged by that one's files.
  - `workstation-cleaner` explains the new blocker.

## [0.10.9] - 2026-12-23

### Changed

- b809abb: Three kinds of work that git does not show, or shows as something else, no longer go with a worktree without a grant for them.

  - A repository in a directory that also holds tracked files (`git init` run in a tracked folder), or in the place of a tracked file, makes the row `blocked` as `nested-repository`.
  - Files in the directory of a submodule that is not checked out make it `review` with `discard-changes`, and a repository there makes it `blocked`.
  - A worktree whose directory was missing when it was judged is refused when the directory is there again.
  - Every remove of a worktree's directory, forced or not, looks for nested repositories, hidden index flags and submodule work once more just before it runs.
- de64901: Fixes, and corrections to the README, guides and comments.

  - A root of a code plugin that is a file, or is below one, or that cannot be read, is left out with a warning. It used to end the whole `status`, `plan`, `plugins` or `clean` with `ENOTDIR` or `EACCES`. Nor does a linked worktree in such a folder end it. A candidate that no root or target holds, in a folder that cannot be read, is refused `outside-roots`.
  - A descriptor's command gets the folder's own path for `{path}` when the path has `$&`, `$$` or the like in it. It used to get another path. The commands a row suggests keep such a path too.
  - `serve --port 80`, where the system lets you use that port, answers. It used to refuse every request, since clients leave port 80 out of `Host`.
  - `config` prints no version for a package that has none. It used to print `null`.
  - "What these mean", in the web view and `report`, leaves out a step that names one row's folder, such as `git -C <repository> worktree unlock <path>`.
  - The results leave out "removed <path>; freed N bytes", which the row shows, for a path with a space too, and keep the `https:` of a web address in a message.
  - A plugin package whose `exports` has only a `node-addons` entry loads, as it does under Node.
- Updated dependencies:
  - @osdlc/command-seam@0.16.2
  - @osdlc/repo-cleaner@0.32.1
  - @osdlc/typed-git@0.25.2

## [0.10.8] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/repo-cleaner@0.32.0

## [0.10.7] - 2026-12-23

### Changed

- ea45f21: A clean worktree with a detached HEAD on the default branch, or on a branch of a fetched remote, is now `delete` once its HEAD has not moved for 7 days ("clean; detached at a commit on origin/main, and HEAD has not moved for 12 days"), not `review`. A younger one stays `review`, since `git worktree add ../x origin/main` makes one for work about to start; a detached one whose commits landed by a patch match, or all match by subject, now waits the 7 days too. `evidence.headMovedAt` gives the later of the newest time in its HEAD reflog and the time its `HEAD` file was written, and a note on the `delete` row names the ignored files that go with it. One whose HEAD no ref holds stays `review` with `abandon-unmerged`.

  A worktree with a rebase, `git am`, bisect, merge, cherry-pick or revert in progress is no longer `delete`, on a branch or detached: it is `review` with `abandon-unmerged`, and `evidence.operations` names the operation. So is a detached worktree whose HEAD reflog alone holds commits (`evidence.reflogOnlyCommits`). Both hold for a worktree whose directory is gone too. A local branch that an unfinished rebase or bisect will come back to is `keep`; it could be `delete`, since git lists it as checked out nowhere.

  A row planned as `review` no longer runs without a pick when it has become `delete` by the time the plan runs. A remove stops when a git operation was begun in the worktree since it was judged, or its detached HEAD moved; `RemovalReason` has the new codes `operation-in-progress` and `head-moved`, and workstation-cleaner explains both.
- Updated dependencies:
  - @osdlc/cli-tool@0.26.1
  - @osdlc/command-seam@0.16.1
  - @osdlc/config-layers@0.13.2
  - @osdlc/etag-write@0.3.2
  - @osdlc/path-guard@0.3.2
  - @osdlc/repo-cleaner@0.31.0
  - @osdlc/typed-git@0.25.1
  - @osdlc/ux@0.1.2

## [0.10.6] - 2026-12-22

### Changed

- 938ffc6: An `XDG_*` folder from the environment is trusted only when the run's home is your account's real home. Before, a run with a throwaway `HOME` that inherited `XDG_CACHE_HOME` from the real home treated the real cache as cleanable. `jetbrains` (its `XDG_*` folders on Linux), `vscode` and `cursor` (`VSCODE_APPDATA`, and `XDG_CONFIG_HOME` on Linux) and `agent-history` (`CLAUDE_CONFIG_DIR`) now use the default under a throwaway `HOME` when the variable points outside it; `vscode` and `cursor` now find their folders under the run's home rather than `HOME` alone. Plans, receipts and the run log are written mode 0600, and the folders workstation-cleaner keeps them in are made 0700; a folder or log an older version left readable by others is narrowed on the next write.

## [0.10.5] - 2026-12-22

### Changed

- 4e0deac: CHANGELOG.md is in Keep a Changelog form, with a dated heading for each version and its changes grouped as Added, Changed and Fixed. It says that 0.10.2 was never published, so 0.10.3 lists its changes, and that the versions before 0.10.0 were never published.

## [0.10.4] - 2026-12-22

### Changed

- Depends on `@osdlc/cli-tool` 0.26 and `@osdlc/repo-cleaner` 0.30.

## [0.10.3] - 2026-12-21

### Changed

- Depends on `@osdlc/cli-tool` 0.25 and `@osdlc/repo-cleaner` 0.29.
- Takes in the dependency updates versioned as 0.10.2, which was never published:
  `@osdlc/repo-cleaner` 0.28.

## [0.10.1] - 2026-12-13

### Changed

- Depends on `@osdlc/typed-git` 0.25 and `@osdlc/repo-cleaner` 0.27.2.

## [0.10.0] - 2026-12-08

### Added

- First public release on npm. `npx @osdlc/workstation-cleaner` runs the command.

## Before the first release

Versions 0.1.0 to 0.9.0 were never published to npm. Their notes stay here for the record.

### 0.9.0

#### Minor Changes

- 26093d7: Clean results say what happened. A receipt records an `outcome` beside its `status` (`done`, `partly-done`, `nothing-deleted`, `stopped`); older receipts are read from their steps. The web result card, History, the CLI clean summary and the `report` page share one summary: a headline such as "Partly done: 14 deleted, 16 GB freed · 10 refused · 1 skipped", and rows grouped into Deleted, Refused, Failed, Skipped and Notes, with rows of the same cause on one card, short names with the full path in a fold, and sizes in a person's units.
  
  A plugin's `delete()` may return `{ text, outcome?, freed? }`, with `outcome` one of `removed`, `already-gone` or `freed-nothing`; a `deleted()` hook may return `{ outcome: 'not-tracked' }`. The built-in plugins and descriptors report them, `kit.removeFolder` returns one, and orca reports a record it no longer has as already gone or not tracked. The git plugin gives each of repo-cleaner's refusal codes its own explanation and fix; a prune that would drop other broken worktrees names them all and the `git -C <repo> worktree prune` that finishes the job.
- 650aea7: Broken worktrees of one repository can be cleaned together. Each one's prune drops only its own record: the git plugin passes the repository's other worktrees in the run to repo-cleaner, which locks them for the prune and unlocks them after. So a row whose `prepare` or `delete` failed, or that is still to come, keeps its record and goes only by its own delete. A prune that would drop a worktree that is not in the run, such as one left out or dropped by the re-check, is still refused, and the explanation says to tick all of them together.

#### Patch Changes

- c21200e: A row ticked on the web page and left out by the dry run is named in the clean's result and receipt, under Skipped or left out with its reason, instead of being missing. The docker plugin's `delete` reports what it came to: removed, already gone, or the bytes `docker builder prune` freed.
  
  Headlines count rows already gone and rows that freed nothing apart from rows deleted ("Done: 1 deleted, 4 KB freed · 2 already gone"), and a run whose re-check left rows out is partly done. History reads each receipt's plan, so its line says the sizes the receipt view does, and its Deleted column counts as the headline does. Result cards group rows on the explanation as written, so two places that shorten alike stay apart, and rows of one card whose short names collide are named with enough of their path. Removing only git's record of a worktree reports freed nothing. Orca reports a record as already gone only when, asked again, it no longer lists it. The git plugin explains a prune refused as `prune-unreadable` and gives the dry-run command to check. A receipt's `status` can be `complete` with `outcome: partly-done` when only the re-check left rows out; the README says so.
- Updated dependencies [650aea7]
- Updated dependencies [26093d7]
- Updated dependencies [fba8690]
  - @osdlc/repo-cleaner@0.27.0
  - @osdlc/typed-git@0.24.0

### 0.8.0

#### Minor Changes

- 3fc86ca: `serve` can clean now. Each row the clean could delete has a tick; group ticks take a plugin's or a
  cost's rows that the filters show and that delete by default. A held or protested row is ticked on
  its own, and that tick is a yes for that row alone, as in `clean -i`. Clean shows a dry run of the
  ticked rows after the re-check (every row it would delete, the size by plugin, each held or
  protested row you say yes to with its protests, each `lost` row, and what the re-check left out),
  and deletes only once you confirm, as `clean --plan` does: same re-check, receipt and run log. A real
  clean saves the plan of the ticked rows (the survey's plan with them as its selection, and none of
  the page's yeses) in the state folder's `plans/` as `plan-<time>.json`, and the receipt names that
  file, so History sizes and explains a web clean's rows as it does a CLI one. The page shows each step as it runs, then the receipt. The server takes `POST /api/clean` with the
  survey's number and the ticked ids, never a plan; it refuses a stale survey, an id the survey did not
  find or refused, an allow for a code a row does not carry, a real clean of rows the last dry run did
  not show, and any request while a survey or another clean runs. Ctrl-C during a clean stops it after
  the current row, with a `failed` receipt, and `serve` exits once it has stopped; a third Ctrl-C quits at once. For a library
  caller, `clean` takes `onProgress` (`CleanEvent`, with `checked` sent once the first receipt is saved) and
  `signal`, and `recheck` takes the survey's
  options.

#### Patch Changes

- Updated dependencies [258b109]
  - @osdlc/cli-tool@0.24.0
  - @osdlc/repo-cleaner@0.26.3

### 0.7.0

#### Minor Changes

- 3b5598f: A fourth cost label, `none`: deleting the candidate costs nothing you would miss, because the data is unused or belongs to something already gone. Of the cost labels, only `lost` holds a candidate, as before; `none` holds nothing. Plans, receipts and descriptors may say `none`. A descriptor may use it only on a prune (`removes: unused`); anywhere else, or on a build folder, the descriptor is refused. `status` shows it in the cost column, and the web page and report give it a quiet pill of its own, apart from "not said".
  
  Plans written before `none` still load. A plan that has a `none` row is refused by an older workstation-cleaner, which says it cannot read the plan: sweep again with that build.
  
  These now say `none`, where they said `re-download`: `vscode` storage for a folder that is gone and holds no chat history, and the shipped `uv` cache, which `uv cache prune` prunes. The `pnpm` store stays `re-download`: its prune also removes packages a lockfile needs when that project has no `node_modules` right now. What is deleted, held or refused does not change.

### 0.6.3

#### Patch Changes

- Updated dependencies [f65f8b3]
- Updated dependencies [9c11a22]
- Updated dependencies [34cba08]
- Updated dependencies [7c6766a]
- Updated dependencies [e4fd2d8]
- Updated dependencies [7d512a5]
- Updated dependencies [5561c33]
- Updated dependencies [bfb3e24]
- Updated dependencies [d232f10]
  - @osdlc/cli-tool@0.23.0
  - @osdlc/command-seam@0.16.0
  - @osdlc/config-layers@0.13.0
  - @osdlc/typed-git@0.23.0
  - @osdlc/repo-cleaner@0.26.2

### 0.6.2

#### Patch Changes

- 0c73454: The web view and `report` can show the raw data. In `serve`, a Raw JSON button on the survey and on each receipt shows the plan (as `plan -o` would save it) or the receipt's data, pretty-printed, with Copy and Download .json; it is fetched only when asked for. Each row has a `raw` fold with its own JSON: a candidate with the objections to it, or a receipt's step. `report --raw` puts the same folds in the file and ends with the whole file's data; without `--raw` the report has no raw JSON. The raw JSON hides nothing, full paths included.
- 3f7be38: The plan summary in `report` and `serve` ("What a plain `clean` would delete") is one table: each plugin with its items, size and the cost of deleting its rows. A plugin whose rows have more than one cost shows each with its count and size. One line under it gives the totals by cost. Before, a separate cost table sat beside the plugin table and its rows read as the plugins' costs.
- 2dcac6f: A git branch or worktree whose commits look merged into the default branch, squashed or one by one, but whose content `git merge-tree` did not confirm, now explains itself as that (`held:squashed-unconfirmed` or `held:rebased-unconfirmed`) rather than as holding work no remote has. Its `heldBecause` gives a `git diff` to check it against the default branch, then the usual `--pick … --allow abandon-unmerged`. What is held, protested or deleted does not change.

### 0.6.1

#### Patch Changes

- f101563: workstation-cleaner explains its held, refused, skipped and failed states. Each plugin has a `legend` of its codes (title, what it means, what to do with the exact flag), and the core keeps an explanation on objections, held rows (`heldBecause`), detect notes, dropped rows and receipt steps (`ExplainedError`). `report` and `serve` fold each one under its row and end with a "What these mean" card. What a row tells you to type is checked against the plan: an `--allow` covers every row with that code, so a step given for one row adds a `--spare` for each other row it would run, or points to `clean -i`, and a step that would not run its row is left out. Every id, path and branch name in a step is shell-quoted (`shellQuote`), so a name such as `topic$(id>PWNED)` cannot run as a command when pasted. On macOS and Linux a word with a backslash is quoted too, since a POSIX shell drops a bare one. `legendEntry` and `shellQuote` are exported from `/plugin`.
  
  The terminal text is unchanged, except:
  
  - `clean -i` allows a protest only for the row it asked about (a yes no longer allows the same code on every ticked row). A ticked row left out because of a no is listed as `not-allowed`, in the preview and the receipt.
  - `clean --plan <file> -i` asks about the protests as they are now, not as the saved plan saw them.
  - A yes in `clean -i` covers only its row at delete time too: a row that gains the code while the delete prompt waits is dropped as `not-allowed` (`CleanOptions.grantedFor`).
  - A failure that runs over several lines stays indented under its row in the receipt.
  - The hints for a plugin left out for the home, or disabled, say that `--plugin` runs only the plugins it names, and name `plugins.<name>.outsideHome: true` first.
  - A `needs --pick <id>` hint quotes an id that needs it.
  
  repo-cleaner keeps each row's advice notes on its candidates, no longer suggests `git branch <name> 000…` for a gone worktree whose commit is not known, and its README describes the untracked-files fix the right way round.
- a8e7e7a: A prototype web view. `workstation-cleaner report <plan.json|receipt.json> -o out.html` writes a saved plan or a receipt as one HTML file (styles inline, no script): each plugin's candidates with cost, size, idle time, default action and objections, and what a plain `clean` would delete; or each step of a clean and the space freed. `workstation-cleaner serve` opens a read-only page on 127.0.0.1, signed in by a one-time link: the plugins and their settings, the survey on a button with filters and live progress per plugin, and the receipts and run log. Nothing on the page deletes. `scripts/demo-home.mjs` builds a demo home to try them on.
  
  `survey` takes an optional third argument, `{ onProgress }`, called with each step as it happens: a hook running, done or failed with its time and what it found, and each warning.
- Updated dependencies [f101563]
  - @osdlc/repo-cleaner@0.26.1

### 0.6.0

#### Minor Changes

- 93e864e: The `git`, `cargo` and `node` plugins now say what deleting their candidates costs. A `cargo` `target/` or `incremental` folder is `rebuild`, and a `node_modules` is `re-download`. A git worktree with `abandon-unmerged` or `discard-changes`, and a local or remote branch with `abandon-unmerged` whose tip no other local or remote-tracking branch holds, is `lost`, so the core holds it. No cost on a git row means no risk the sweep checks applies; it does not cover ignored files, which a worktree's remove also deletes.
  
  An objection may say `coversLoss: true`: its plugin protests by name what deleting a `lost` candidate loses, and the core then adds no `discard-user-data` protest. Git's `abandon-unmerged` and `discard-changes` protests say so, so picking such a row takes only that allow, as before. `clean --plan` words a protest the plan did not allow as `needs --allow <code> when the plan is made`, since `--plan` takes no `--allow`.
  
  A git worktree's reason in `status` and `plan` reads as repo-cleaner now words it, such as `1 commit ahead of origin/main`.
- 1a9b3e1: Behaviour change in a throwaway `HOME`. The `orca`, `docker`, `ollama` and `toolchains` plugins read or change state outside the home folder that a throwaway `HOME` does not move: the running Orca app, the Docker daemon, the Ollama server, and the `rustup` and `node` on `PATH` with the folders `RUSTUP_HOME`, `NVM_DIR` and `VOLTA_HOME` name. When the run's home is not the account's own (its password entry's, by real path, which `HOME` and `USERPROFILE` do not change), they no longer run, and their note says `skipped: HOME is not your real home, and this plugin reads state outside it`, or `skipped: your real home could not be found, …` when the password entry cannot be read, which counts as another home. `--plugin <name>`, or the new setting `plugins.<name>.outsideHome: true`, runs one anyway; `enabled: true` does not, so a config copied from `config --format json` keeps them out. With the real home nothing changes.
  
  Refusals are kept. A plugin left out this way runs none of its hooks but the new `objectOffline`, asked in place of `object`, which makes the objections it can without reading outside the home folder: `orca` refuses every `git` worktree under Orca's workspaces folder with `orca-unreachable`, as when Orca cannot be asked, and asks Orca nothing. `docker`, `ollama` and `toolchains` object only to their own candidates, which are not proposed while they do not run. A `clean` from a plan made where such a plugin ran blocks every candidate it objected to in the plan (an `orca-managed` worktree too) and drops every one it owns as `gone`, each saying the plugin was skipped, so nothing goes without its `prepare` and `deleted`.
  
  New API: `Plugin.readsOutsideHome` and `Plugin.objectOffline` (and `objectOffline` in `HOOKS`), `PluginDefinition.readsOutsideHome`, which adds the `outsideHome` setting, `RunCtx.outsideHome` and `RunCtx.accountHome`, `Survey.guarded`, `PluginState.guarded`, `MainDeps.accountHome`, and `outsideHomeNote`.
- 9e556f2: Close the remaining review items. A plan is now version 3: it records each descriptor behind the plugins it ran (`descriptors`: name, source, path and sha256), and `clean --plan` refuses (exit 2, sweep again) when one of them is replaced, edited or no longer loaded, or when a plugin the plan's candidates belong to is now a descriptor it does not record; a version 2 plan is refused as any other version is. A plan and its receipt keep the setup's warnings (a descriptor left out, a config not read) and the packages that did not load. New exports: `agentHistoryDefinition`, `FOLDER_UNREADABLE`, `OLLAMA_UNREACHABLE`, `VAR_FILE_LIMIT_BYTES`, `DescriptorRecordSchema` and `DescriptorRecord`. A folder whose idle time cannot be read, such as one with a folder in it that gives EACCES, is now listed and refused `folder-unreadable` by the `cargo`, `node` and descriptor plugins instead of giving no row. An Ollama that cannot be reached in `object` is refused `ollama-unreachable`, not `ollama-ps-failed`. A descriptor command argument that is an absolute path not built from `{path}`, such as `[rm, -rf, '{path}', /]`, is refused. A descriptor `file` source over 1 MiB gives its variable no value, with no later source tried, and an `env` source of an `XDG_*` folder that is not absolute gives none, as the built-in. On Linux, mount options that cannot be read make the `toolchains` plugin propose nothing for that folder, with a warning. Docker's build cache is labelled `rebuild`. `config` lists only the descriptor parts whose threshold is not the `idleHours` setting. The `vscode` and `cursor` plugins treat a `HOME` that is not absolute as no home. The podman example gives `podman info` 20 seconds.

#### Patch Changes

- ccbebe2: A descriptor command runs from the home folder, so a command argument or `env` value that is not built from `{path}` is now refused when it has a `/` or `\` in it, such as `Library/Caches`, `--dir=dev/x` or a URL. Plain words such as `cache`, `.cache` or `--all` are still allowed. The README now says these checks catch paths, not every folder name, and that a descriptor's command is code you trust, like a plugin.
- 8c48ab2: A descriptor command argument whose option value after `=` is an absolute path not built from `{path}`, such as `--cache-dir=/`, is refused, as `--cache-dir /` already was.
- fd2c047: A descriptor command runs from the home folder, so a command argument that is not built from `{path}` is refused when it is `.` or `~`, or starts with `./`, `.\`, `~/` or `~\`, as is an option's value after `=`, such as `--dir=.`. An `env` value not built from `{path}` is refused when it is absolute, such as `GOCACHE: /`, or one of those relative or `~` paths. `stamp-version` now also writes the version range in the podman example and the plugin guide, so a release moves them with the version.
- Updated dependencies [f75dee2]
- Updated dependencies [b120464]
- Updated dependencies [93e864e]
- Updated dependencies [3b7fc6b]
  - @osdlc/repo-cleaner@0.26.0
  - @osdlc/typed-git@0.22.1

### 0.5.0

#### Minor Changes

- 7ddb02d: Rename `@osdlc/host-cleaner` to `@osdlc/workstation-cleaner` (#1032). The command is now `workstation-cleaner`; the config, state and log folders are named `workstation-cleaner` (`~/.config/workstation-cleaner/config.json`, `~/.local/state/workstation-cleaner/`); the variables are `WORKSTATION_CLEANER_*`; the entries are `@osdlc/workstation-cleaner/plugin` and `@osdlc/workstation-cleaner/testing`; the descriptor schema is `https://unpkg.com/@osdlc/workstation-cleaner/schemas/descriptor-1.json`; and the core's own refusals say `by: workstation-cleaner`. Nothing under the old name is read or moved. A config or user descriptors in the old `host-cleaner` folder (`~/.config/host-cleaner/`, or `~/Library/Application Support/host-cleaner/` on macOS), and any `HOST_CLEANER_*` variable, make every command warn. `clean` without `--dry-run` refuses with exit 2 while one of the variables is set, or while the old config is the only one and no `--config` is given, or while the old `descriptors/` folder holds descriptors and the new one holds none: move the file or the descriptors to the new folder, and rename or unset the variable. On Windows a variable matches in any case.

### 0.4.0

#### Minor Changes

- 0852ed3: Add the config's `agentFolders`: folders where coding agents keep their own worktrees. The core refuses (`agent-worktree`) every candidate in or holding one, for every plugin, and the list adds to a built-in one that always applies: Cursor's `~/.cursor/worktrees` and the Codex app's `~/.codex/worktrees`. Cursor's agent worktrees are refused by the core, as `host-cleaner`, not by the `cursor` plugin.
- e102a33: `host-cleaner clean --archive` pushes unlanded work to an archive branch on the remote before deleting it, as `repo-cleaner clean --archive` does: one archive per repository a run, made before another plugin acts on the repository's candidates or on a candidate inside one of its worktrees. `--archive-exclude` leaves matching files out of a worktree's snapshot. `Ctx.run` gives `roots`, `prepare`, `delete` and `deleted` the candidates the run deletes. A `prepare` may return a sentence, which the receipt keeps in the step's `prepared`.
- 0953325: Add the `agent-history` plugin, which proposes Claude Code's history folders for projects whose folder no longer exists, held as `lost`. The kit gains `kit.alive(pid, startedAt?)`, which asks the process probe whether a process is still the one that started then.
- fb14ce2: Add the `cursor` plugin, which removes Cursor's storage for workspaces that no longer exist only when picked and `discard-user-data` is allowed, since that storage holds chat history, and refuses any `git` worktree in Cursor's agent worktrees (`~/.cursor/worktrees`) and any `git` worktree a busy process works in, since the `cursor-agent` CLI runs as `node`.
- 9453563: Add the `docker` plugin, which has Docker remove volumes no container uses (held, as lost data), dangling images no container uses, and its reclaimable build cache.
  
  A candidate may set `capped: true`: the re-check drops it as `changed` when its `bytes` are more than the plan showed.
- b3cb7c9: Add the `jetbrains` plugin, which cleans the caches and logs of JetBrains IDE versions no longer installed and the caches of projects that are gone. The re-check drops as `changed` a candidate its owner holds for review now and did not hold in the plan, such as a folder used in between.
- dfef233: Add the `ollama` plugin, which proposes models not pulled or changed for `idleHours`, refuses a loaded one, protests every other one `ollama-use-unknown` (ollama does not record when a model was last run) and removes them with `ollama rm`.
- 0144ad3: Add the `toolchains` plugin, which proposes rustup toolchains and nvm or Volta Node versions that no checkout in the targets asks for and that were not used in the last `idleHours`. It proposes nothing unless the targets were given in the config or on the command line. On a volume mounted `noatime`, and on macOS unless the volume is mounted `strictatime`, where last use can't be measured, it keeps every version and says so. A Node version holding global npm packages is held for review, since they go with it. A version with a process working in its folder is refused.
- b482595: Add the `vscode` plugin, which removes VS Code's storage for workspaces that no longer exist (holding for review, as `lost`, storage that keeps chat or agent history) and refuses to delete a worktree a VS Code window has open, or may. `kit.running` also returns each process as `{ pid, command }`.
- 87f1cd4: **Breaking:** the plugin contract for the first version. Every hook may return a promise and runs under a time limit, a candidate is a path or a ref, and every path candidate is held to its plugin's roots or the targets.
  
  Removed or changed, and what replaces each:
  
  - `survey`, `recheck`, `clean` and the command line's `main` return promises: `await` them. They take a `RunCtx`; `Ctx`, what a hook gets, adds `signal` and `targetsGiven`.
  - `PLUGIN_ORDER` and `orderPlugins` are gone: plugins run in the order given, and the shipped ones are `BUILT_IN_PLUGINS`, in run order.
  - `--adapter` is gone: use `--plugin`.
  - `Candidate` is `PathCandidate` (`path`) or `RefCandidate` (`ref`, optional `at`), so `path` may be unset. A git branch is a ref named by its branch with its repository as `at` (its path was `<repo>:<name>`, which `--spare` still takes), and an Orca record a ref to Orca's id with the gone directory as `at`.
  - A plugin without `roots` is held to the targets (it was not checked), so a path candidate outside them is refused `outside-roots`: declare `roots`.
  - Plans are at version 2. A plan of another version, or without a field this version needs (`targetsGiven`), is refused: sweep again.
  - `ArtifactOptions.command` is gone: `cargoPlugin` and `nodePlugin` take the kit's options (`runner`, `which`) instead. Artifact evidence no longer holds the newest modification time or the size.
  - `detect` may answer `{ active, note }` as well as a boolean.
  - `host-cleaner status`, `plan` and `clean` refuse to run as root; `config`, which only reads the settings, still answers.
  
  New:
  
  - Each plugin is one `definePlugin` value holding its settings schema (its own refinements kept) and factory.
  - Each hook's time limit aborts its own `ctx.signal`. A limit stops a hook that waits; one that works synchronously and answers past its limit is timed out then, and its answer dropped, except `delete`'s, which counts, since it has deleted by then. `cargo` and `node` let their limit fire between checkouts, and `git`, `cargo` and `node` give `discover` 10 minutes.
  - A path, whatever the plugin, must sit inside its owner's roots, a target, or a linked worktree of a repository a target is in or whose main checkout is inside a target (so with `~/dev` as the target, a worktree of a repository in `~/dev` is inside wherever it is). `git` declares a worktree whose folder is gone, or left without its `.git`, as a root `{ path, self: true }`, since no checkout is left to find its repository from, so its record can still be pruned. It is checked on real paths at the survey, right before `delete` and in `kit.remove`. A linked worktree whose folder has become a link holds nothing.
  - Paths are compared by `realpathSync.native`, so where the filesystem ignores case `~/documents` is `~/Documents`.
  - A root may be declared `{ path, self: true }`, so the store folder itself may be a candidate. The core leaves out with a warning a root that is `/`, is or holds the home folder, is a personal folder such as `~/Documents`, is or holds a target or a linked worktree, or is a checkout (and a self root that is a symlink), checked at the survey, right before `delete` and in `kit.remove`.
  - A candidate may say what deleting it costs (`costDescription`: `re-download`, `rebuild` or `lost`). `lost` is held and needs `--allow discard-user-data`, and `status` shows the cost.
  - Two candidates with the same id or the same real path are one, the first plugin's. A path candidate with others inside it requires them, so they go first, and one that does not run (refused, spared, held or not allowed) keeps the outer one too, which is then blocked with a reason naming that candidate and what would let it run (`--allow <code>`, `--pick <id>` when the plan is made, or that it is refused or spared) in the clean preview, the `clean -i` checklist and the receipt.
  - An objection a plan would refuse (an unknown level, a reason that is not a string) refuses its candidate instead, with a warning, so a plan always reads back.
  - `create` gets the plugin kit, the safety helpers `cargo` and `node` are now built on (`idle`, `size`, `running`, `onPath`, `candidate`, `run` and `remove`). The core binds it each run to the plugin's roots and the targets, so `kit.remove` takes only the path and an unbound kit removes nothing; a kit the plugin built itself is bound too. `clean` unbinds it when it is over, and given `delete`'s `ctx`, `kit.remove` holds to that call's bounds while another run binds the same plugin. `coveredBy`, `present`, `idleHoursSetting` and `idleHoursOr` are exported beside it.
  - Idle time counts in fractions of an hour (`idleHours: 0.5` is half an hour). A folder whose idle time cannot be measured within the time budget is proposed `unmeasured` and needs `--allow unmeasured`. A cargo `target/` is dated within one budget, whatever the number of its profiles.
  - `kit.running({ name })` matches the name against the words of each process's command line, so `pnpm` under `node` and the Gradle daemon under `java` are found, while host-cleaner's own process and the launchers above it that name it (the `npm exec` or `pnpm dlx` that started it) are left out. A process table that cannot be read stays unknown for the rest of the hook call.
  - git's `delete` refuses a worktree whose folder has become a symlink.
  - Right before `delete` the core asks git for the linked worktrees again, so a root that holds one made since the survey is refused then.
  - `clean` (the command, also with `--plan`) deletes exactly what its preview showed as `delete`: one shown as `skip` is not deleted when what blocked it clears before the delete. The library's `clean` takes `dropped`, the skips a preview showed, and its receipt lists them ahead of its own.
  - `@osdlc/host-cleaner/testing` gives a plugin's tests a fake context, fake programs for the kit, a temporary home and `contractSuite`, which checks a plugin against the contract, a `delete` given its own candidate moved outside behind a symlink included, and which every shipped plugin passes.
  - The survey keeps a `detect` note in `notes`; `status`, `plan` and `clean` print it as a warning naming the plugin, and `status` and `clean` carry them under `notes` in `--format json`. The `orca` plugin gives as its note why it runs without asking Orca (it is not running, or its status cannot be read).
  - Every hook's `ctx` carries `targetsGiven`, false when the command line fell back to the directory it runs in, kept in the plan.
  - The text output writes the home folder in ids as `~`, and `--pick` and `--spare` take that form, also when `HOME` goes through a symlink.
- 7126d08: Add `descriptorPlugin`, which turns a tier 1 descriptor into a plugin built on the plugin kit: its folders per OS, globs, prunes and wipes, `inUse`, `project`, `supersededBy` and `system`, with the home and personal-folder checks. The re-check drops as `changed` a candidate that is held now and was not in the plan. The kit gains `overBudget()`, and `kit.idle` ages a path that is a file by itself.
- 331b229: Load descriptors from the package, the config folder's `descriptors/` and `--descriptor <file>`, after the built-ins and in one namespace, where a user file replaces a shipped one of the same name and any other clash is a file that can't be used. `config` reports such a file and goes on; `status`, `plan` and `clean` stop on it (exit 2) unless the run leaves its name out. A config entry that names no plugin is a warning for `status`, `plan` and `config`, and stops `clean`. A plan records the `--descriptor` files behind the plugins it ran, and `clean --plan` stops unless each is given. In `detect`, `ctx.running` holds the plugins found active so far.
- 356aaba: Load a code plugin from the package `plugins.<name>.package` names, checking its name and plugin api, and refuse `clean` when one fails to load unless it is skipped.
- de95945: Add `host-cleaner plugins`, which lists every plugin with its source, whether it is detected and why not, and its roots.
- 3c74c7a: `host-cleaner plugins` shows each descriptor's variables, with the value, the source that gave it and why each source before it failed, and names where each descriptor came from. A `detect` answer may carry `vars`, which `inspect` returns on each `PluginState`, and `inspect` says in `rootsFailed` why a detected plugin with a `roots` hook has no roots. A disabled plugin's JSON `reason` is `plugins.<name>.enabled is false`. A descriptor that can't be used has a row in `plugins`, and `DescriptorProblem` says where its file was found in `source`.
- 84169d2: Add the `@osdlc/host-cleaner/plugin` entry for writing a plugin, with `z` and `CommandFailed` re-exported (the main entry exports all of it too), and a guide to writing, testing and publishing one; `create` no longer gets `only`, which the `git` plugin now takes as an option: `gitDefinitionWith({ sweep: { only } })`, exported from the main entry.
- 0b9503c: Add the descriptor format (`descriptor: 1`): a zod schema, a YAML or JSON reader that names the field path and line of each problem, and the JSON Schema shipped as `schemas/descriptor-1.json`.
- aaf8f03: Ship descriptors for eight stores on their default folders: pnpm, uv, Hugging Face Hub, Gradle, npm, pip, Yarn and Maven. Maven's local repository, Hugging Face models and Gradle wrapper distributions are held: they go only when picked.
  
  A `plugins.<name>.idleHours` the user sets now wins over a descriptor entry's own `idleHours`, and a top-level `idleHours` can only raise it; `config` prints each such entry's threshold. `@osdlc/host-cleaner/testing` adds `fakeProcesses` and `ageTree`.
- 57718f3: Find the shipped stores where their documented variables, config files and commands moved them, and ship a descriptor for Go's module and build caches. A variable's `command` source takes `env` entries, a variable set in the config also wins over the sources of the variables built from it, and an `env` source that reads an `XDG_*` folder the environment sets keeps the trust that folder has.
- 99d8145: `clean --plan` refuses a plan whose candidates belong to a plugin this install does not have, and so does the library's `recheck`, which throws the new `StalePlan` (pass it every known plugin name as its fourth argument, and `clean` as its `known` option). A config entry for an unknown plugin name still stops `clean` (with `--plan` and `--dry-run` too) with exit 2 before anything is deleted; `status`, `plan` and `config` now warn of it (also in `status --format json`'s `warnings`; a plan, and the receipt of a run from it, records that no plugin had the name when the plan was made) and go on, and `config` shows only the plugins a run would build.
- 08b9f75: Read descriptor variables: a `${VAR}` in a folder is worked out on each survey from the config, then the environment, a TOML, JSON or YAML file, a command or a fixed value, with `HOME` and the `XDG_*` folders built in.
- 733e5db: Use the `xdg` folders on macOS as on Linux, so on macOS the config is `~/.config/host-cleaner/config.json` and receipts and the log are under `~/.local/state/host-cleaner/` (Windows keeps its own folders). A config left in `~/Library/Application Support/host-cleaner/` is not read, and a run without `--config` warns about it on stderr; move it to `~/.config/host-cleaner/`. While it is the only config, `clean` without `--dry-run` refuses with exit 2, naming both paths, since its `ignore` list would not apply. Receipts and the log from versions up to 0.3 are not moved: they stay in `~/Library/Application Support/host-cleaner/receipts/` and `~/Library/Logs/host-cleaner/`. `host-cleaner config` prints the config file it looked for and whether it exists. Every command refuses a folder variable it cannot use, such as a non-empty `HOST_CLEANER_CONVENTION` other than `native` or `xdg` or a relative `HOST_CLEANER_CONFIG_DIR`, with exit 2. When `HOME` is unset, empty or relative the OS account's home is used, for the folders and for `~` in `ignore`; a target that starts with `~` takes it only when `HOME` is unset, and is refused with exit 1 when `HOME` is set but empty or relative, so it never sweeps the account's real folder; and `XDG_CONFIG_HOME` with `XDG_STATE_HOME` place the folders without one; with neither, a command that needs the folders exits 1, while `clean --dry-run` does not need them; a `~` in a target or ignore entry with no home is refused with exit 1, not read some other way. On Windows `~\` is expanded as `~/` is, so an ignore entry written `~\dev\keep` covers that folder. With `XDG_CONFIG_HOME` alone and no home, the commands that only read the config (`status`, `plan`, `plugins`, `config`, `clean --dry-run`) read it there. Under a test runner, or with `HOST_CLEANER_REQUIRE_OVERRIDE` set, tiered-dirs' test rules apply to the CLI's own folders when it runs on `process.env`; an env passed to `main()` is read as given.

#### Patch Changes

- 216e064: Fixes from the review rounds of the host-cleaner pull requests:
  
  - A plugin's `scope` answer that is `/`, is or holds the home folder, is a personal folder, or is not an absolute path without `..` is left out with a warning. Before, it became a target, so any path candidate below it counted as inside the bounds.
  - The docker plugin looks at a dangling image once more right before `docker image rm`, and leaves it if it has been tagged since the plan (`image rm` would untag and remove an image with one tag).
  - The vscode plugin counts a workspace storage folder as holding chats when the old chat key is only in a `-wal` or `-journal` log beside its `state.vscdb`, not yet written back to the file.
  - A descriptor command argument or `env` value with a `..` segment, such as `{path}/../..` or `--dir=..`, is refused: it named the checked folder as D13 asks, but pointed the command above it.
  - agent-history no longer proposes the history of a gone path whose user folder is missing beside your home, such as another machine's `/home/<user>/...`.
  - A package plugin whose `exports` target lacks `./` or leaves the package fails to load with "exports no entry for import", as Node refuses it.
  - A package plugin whose import does not finish in 30 seconds fails to load instead of hanging the command.
  - A package plugin whose settings declare `package` is refused, since the loader keeps that key for the npm name.
  - An unusable `--descriptor` file named after a configured package stays a problem even when it sits in the shipped descriptors folder.
  - git: `inspect` after a survey no longer lists that survey's gone worktrees as git roots.
  - The warning for a bad `detect` answer reads `{ active, note?, vars? }`.
  - `kit.running` hides only ancestors that name host-cleaner as a word (a trailing `@version` ignored), so a process whose command line only holds the text, such as a folder named `host-cleaner-notes`, is seen.
  - docker: `volume rm` and `image rm` get the delete limit, not the kit's 30 s default.
  - ollama: an `OLLAMA_HOST` with a scheme other than http or https is named in detect's note, not reported as a server that does not answer.
  - toolchains: a discover stopped while asking rustup what is in use rejects with the hook's abort reason.
  - A descriptor glob or project marker longer than 4096 characters is refused before its braces are expanded (`descriptor-1.json` gains `maxLength`).
  - A descriptor folder that is a home folder under `/System/Volumes/Data`, `/home<n>` or `/data/home` is refused.
  - A descriptor program written with a drive (`C:x`), or as `.` or `..`, is refused as not a name on PATH.
  - A descriptor's detect "set one of" problems are listed beside a type error in the same object.
  - A combined rest whose matches all go while it is checked again is reported already gone, not failed.
  - A descriptor file source's read is stopped at its time limit.
  - A skipped variable source says the variable "comes from the config" rather than "is set in the config".
  - With XDG_CONFIG_HOME set and no home, `status`, `plan`, `plugins`, `config` and a dry-run `clean` read the config instead of refusing; a deleting `clean` still needs a home.
  - The "no home directory" message names USERPROFILE on Windows, and HOME or XDG_CONFIG_HOME with XDG_STATE_HOME elsewhere.
  - With no home, `clean -i` refuses before it shows the checklist.
  - Shell advice in messages (`--plugin`, `--skip-plugin`, `--descriptor`) quotes a name or path a shell would split.
  - `plugins` shows a failed `roots` once, on its row, not again as a warning.
  - A descriptor folder or variable written `~\` is read as under home only on Windows, as ignore entries are.
  - A descriptor trusts the environment's XDG_* folders only for the home it was created for, not for another `ctx.home`.
  - jetbrains is not detected for an empty or relative HOME, and reads XDG_* only when the home is HOME's own.
- 42e56fd: Document the Orca refusal and the folders on macOS and Linux in the README, and add a guide page on how host-cleaner works (`docs/guide/how-it-works.md`), with the nesting reasons, and backlog items for what the first version leaves out.
- Updated dependencies [0b3fbfa]
- Updated dependencies [0b3fbfa]
- Updated dependencies [3f34046]
- Updated dependencies [28799e2]
- Updated dependencies [8be1132]
- Updated dependencies [ac231ce]
  - @osdlc/cli-tool@0.22.0
  - @osdlc/config-layers@0.12.0
  - @osdlc/repo-cleaner@0.25.0

### 0.3.0

#### Minor Changes

- f05fc4e: While Orca is installed but not running, or `orca status` fails or prints no JSON, the `orca` plugin refuses every worktree under its workspaces folder instead of leaving them to `git`.
- b4ab232: Remove profiles (`--profile` and the `profiles` config key) and the `claude-code` plugin for the first version.
- ca89b6e: Remove `schedule` and `clean --auto` for the first version. The `schedule`
  command (the launchd agent), `clean --auto` with its lock and reports, and the
  `unattended` candidate mark are gone; plain `clean` and its receipts stay. A
  candidate a plugin holds for review is now marked `held: true` (it was
  `unattended: false`). The design is kept in
  `docs/planning/backlog/B-0001-unattended-cleaning.md` so it can come back.

#### Patch Changes

- Updated dependencies [ebdb5ad]
  - @osdlc/typed-git@0.22.0
  - @osdlc/repo-cleaner@0.24.1

### 0.2.0

#### Minor Changes

- af704d6: `host-cleaner clean --auto` cleans the unattended subset (candidates their owner marked `unattended: true` that nothing refuses or protests) with no `--allow`, under a lock, only over targets named on the command line or in the config file, and writes a report and a receipt to the state directory. `host-cleaner schedule install|uninstall|status` manages a launchd user agent that runs it. The `git` plugin marks only a clean worktree unattended.
- 2feec64: The `claude-code` plugin: running Claude Code sessions as `session:<pid>` candidates with a `close-session` protest, never unattended. Closing one checks the pid's start time and command, sends SIGTERM and waits for the exit; it never sends SIGKILL.
- af448e0: A machine-wide `ignore` list in the config, and `--ignore <dir>` on `status`, `plan` and `clean`, keep every plugin's candidates out of the listed paths; a saved plan records the list and a re-check drops what falls inside it as `ignored`. A top-level `idleHours` is the default for the `cargo` and `node` plugins, and `0` is now accepted and takes every artifact.
- 853d9bf: A plugin can declare `roots` for cleaning outside any checkout. The core refuses (`outside-roots`) a candidate of such a plugin that is not strictly inside one of them by its real path, and checks again right before `delete`. `containedIn` is exported.
- 8849182: New `orca` plugin. When the Orca app is running, it notes each worktree Orca manages, refuses one with an agent at work, protests (`close-terminals`) one with open terminals and closes them before the `git` plugin removes it, then asks Orca to forget the record. A record whose directory is gone is its own `orca-record` candidate, and `plugins.orca.repos` (default true) sweeps the repositories `orca repo list` names. With `orca` missing or not running the plugin stays out of the run.
- f4c457b: Each plugin's entry in the config's `plugins` is now a validated schema (through `@osdlc/config-layers`): a misspelt key or a wrong type is refused when the config loads, naming the plugin and the key. `plugins.<name>.enabled: false` leaves a plugin out of a run (`--plugin <name>` still runs it). New `host-cleaner config` prints every plugin's effective settings, defaults included.
- b63f74c: `profiles` in the config holds named overrides of `targets`, `ignore`, `idleHours` and `plugins`, chosen with `--profile <name>` on `status`, `plan`, `clean` and `config`. A profile is deep-merged over the config (`ignore` only grows), checked when the config loads, and an unknown name is refused.

### 0.1.2

#### Patch Changes

- Updated dependencies [3f84b08]
  - @osdlc/typed-git@0.21.0
  - @osdlc/repo-cleaner@0.23.2

### 0.1.1

#### Patch Changes

- Updated dependencies [1ba6088]
  - @osdlc/typed-git@0.20.0
  - @osdlc/repo-cleaner@0.23.1

### 0.1.0

#### Minor Changes

- 4e30735: The `cargo` and `node` plugins: idle Rust `target/` directories (and `incremental` directories where incremental builds are off) and `node_modules` in idle linked worktrees, with their size, refused while a build or other process works in the checkout or when the path leads outside it. Settings: `plugins.cargo.idleHours` and `plugins.node.idleHours`.
- 2241bd3: A new package: machine cleanup as plugins. A plugin proposes candidates and objects to other plugins' candidates; the core runs scope, discover, object, decide, re-check, prepare, delete and deleted in a fixed plugin order, with one flat plan and one receipt. What runs is chosen in repo-cleaner's words: the default, `select` (exactly these), `pick` (these as well) and `spare` (ids, paths, names or globs left alone). The `git` plugin is repo-cleaner's sweep and `removeCandidate`. The `host-cleaner` command works in repo-cleaner's phases and flags: `status`, `plan` and `clean` (the bare command explains them and exits 2), `--pick` adds, `--spare` takes away, `clean -i` chooses from a checklist, `--worktrees` and `--branches` narrow the git candidates and `status --all-rows` shows refused ones. Also `--plugin`, `--skip-plugin` (`--adapter` is an alias), config `plugins.<name>`, a receipt in the state directory and a log line per run.

#### Patch Changes

- Updated dependencies [32263e3]
  - @osdlc/repo-cleaner@0.23.0
