# @osdlc/cli-tool

## [Unreleased]

## [0.29.1] - 2027-01-02

### Fixed

- 21d1aef: on a terminal, `askYesNo` asks again when an answer is not yes, no or an empty line. Before, `sure` at a `[Y/n]` prompt was taken as no. When stdin is not a terminal, such an answer is still no.

## [0.29.0] - 2026-12-29

### Changed

- 276da54: **Breaking:** the `dev` verbs of `@osdlc/cli-tool/devlink` run on the command model, so `<tool> dev` has generated help, `help` and `schema` commands, `--output text|json|jsonl`, `--version` and error documents, like every other command.

  A tool that mounts `dev` with `devlinkHook` changes nothing in its code. What changes:

  - `runDevCli` returns a promise of the exit code. Write `await runDevCli(…)`.
  - `usage(spec)` is removed. The help is `<tool> dev --help`; `--help --all` adds the resolution order.
  - A `DevlinkHook` may return a promise, and the one from `devlinkHook` does for `dev`. `runMain` waits for it. Code that calls a hook itself must `await` it.
  - The `--json` documents have `schemaVersion` and `kind` (`dev-install`, `dev-link`, `dev-use`, `dev-off`, `dev-status`, `dev-history`). `dev history --json` is an object with the rows in `checkouts`, no longer a bare array. `dev use --json` says `checkout` or `canonical` in `selected`, where `kind` said it.
  - `dev` with no verb prints the help on stderr, not stdout. It still exits 2.
  - An extra argument, such as `dev off now`, is a usage error. It was ignored. A `--label` or `--bin-dir` value that starts with `-` is refused in the `=` form too; write `--bin-dir=./-x`.
  - `--label` and `--bin-dir` go after the verb: `dev link --label x`, not `dev --label x link`.
  - `dev` needs `zod`, a peer dependency of this package. The other commands of the tool still do not load it. A tool that mounts `dev` lists `zod` in its own dependencies.

## [0.28.0] - 2026-12-28

### Added

- 459e6af: a flag can be `kind: 'number'`, with optional `integer`, `min` and `max`. It parses to a `number`. Empty text, `NaN`, `Infinity`, trailing letters and numbers outside the limits are usage errors that name the flag and the limits, and the help states the limits. The command tree's `help`, `schema`, MCP and HTTP surfaces know it too.

### Changed

- ff840d0: The comment on the help text's width no longer says that every nonspacing mark counts 0.

## [0.27.0] - 2026-12-25

### Added

- 9e6d414: `stripEach`, experimental, from the root entry, re-exported from `@osdlc/ux`: a template tag that removes terminal controls from each value on its own.

  Fixed: `config list`, `set`, `unset`, `path` and `explain` print the whole line, and `unset` its whole error, when a file, key or note ends in an unfinished escape sequence. Such a value used to hide the text after it.

  Fixed: `config` prints a value's DEL, C1 and bidirectional controls as `\uXXXX`, so `config get` still prints JSON that parses to the value. They used to be removed, and one in a list could hide the items after it.
- b00c58d: `ConfigStore.unset` may answer with `key`, the key it removed as the store names it, for a store that adds a section to a key that `resolveKey` does not know. `config unset` prints it.

### Changed

- 22d672e: `reveal` and `revealLine`, experimental, from the root entry, re-exported from `@osdlc/ux`: untrusted text with each hidden character shown as `\u{XXXX}` (uppercase hex, at least four digits) instead of removed, so `ESC [31m` shows as `\u{001B}[31m`. They cover the C0, DEL and C1 controls, the bidirectional controls, the zero-width characters, the invisible format and filler characters, the line and paragraph separators and the tag characters. `reveal` keeps line feeds and tabs. `revealLine` shows them, and carriage returns, as `\n`, `\t` and `\r`, so the text stays on one line. The Rust twin has `reveal` and `reveal_line`, and both run the same conformance cases.
- 70189a0: `safeLine` removes terminal controls before it shows line feeds and tabs as `\n` and `\t`. Before, an unfinished CSI such as `ESC [31` ended on the `\` of an escaped line feed, and the line break vanished from the output.

  `renderError` and `renderFailure` each make their own parts safe by themselves, then join them: the name and the message for `renderError`, and the hint too for `renderFailure`. Before, an escape sequence left unfinished in one part could take the next part, as an unfinished title in the message took the hint.

  `renderError` and `renderFailure` leave out the `<name>: ` prefix when the name is empty once made safe. Before, a name of controls alone, such as `ESC [31m`, left the line starting with `: `. `renderFailure` likewise leaves out a hint that is empty once made safe, where it used to leave a trailing space.

  The first two follow the Rust twin, `osdlc-cli-tool`, which has the name fix too. Both now run the shared `cli-tool` conformance suite.
- ff10ebb: `serveHttp` answers 400 to a request target that is not a valid URL, such as `GET http://[bad`, and 405 with an `Allow` header to a `TRACE` request. Before, both answered 500, as if the handler had failed. The handler does not run for either.
- d9d72ac: `ConfigStore.unset` also receives a key that the store's `resolveKey` does not know. Remove it when the file has it, answer `removed: false` when it does not, or throw `ConfigUsageError` for one the store cannot remove. For a store with `resolveKey`, the MCP and HTTP adapters refuse an `unset` of such a key.
- c255fbc: `wrapText` closes a fenced block only with a fence of the same character, at least as long and with nothing after it. Before, a line such as ` ```js ` inside a block, or a shorter fence inside a longer one, ended the block, and the lines after it were joined and filled as prose. Backticks with another backtick later on the line, such as ` ```a``` `, are inline code, as in CommonMark, and no longer open a block. Help text and epilogues that `defineCli` and the command model wrap get the same fix.
- Updated dependencies:
  - @osdlc/command-seam@0.16.3
  - @osdlc/config-layers@0.13.3
  - @osdlc/ux@0.2.0

### Fixed

- d9d72ac: `config get` of a key more than one level above the listed settings nests them, `{"b":{"c":1}}`. It used to give `{"b.c":1}`.
- d9d72ac: four answers of the shared `trust` and `config` commands, which `way` uses too.

  - `trust` names the scope of a one-tool grant in its text, `trusted /repo (moon)`, for a grant and `--show`, and in the messages of `--untrust`. A grant used to print the line of a whole-repository grant. `--untrust --scope` in a repository trusted as a whole says that the whole repository is trusted; it used to say that there was no marker. The JSON is unchanged.
  - `trust --show` names the policy rule that matched: `trusted /work/app (by path '/work/**')`.
  - `config explain` of an object, such as a key above settings, gives the merged value that `config get` gives. Each layer it was merged from has `won: true` and is in `source`, as `default,user`. It used to give the highest layer's part alone.
  - `way config unset` removes an unknown key that the file has, so a typo or a setting from an older version no longer needs an edit by hand. An unknown key that is not in the file is still a usage error.

### Security

- fd7f7a4: **Breaking:** `./devlink` runs the installed copy by default. The project layer, which hands an installed command off to the copy in the `node_modules` of the project you stand in, is on only when the spec sets `projectLayer: true`. It used to be on for every spec with a `packageName`, so a cloned repository could choose the code that ran.

  - To keep the old behaviour, set `projectLayer: true` in the spec. Do that only for a tool that people run in projects they trust. `<NAME>_PROJECT=0` still turns the layer off for a shell.
  - With the layer off, `dev status` leaves out its `project:` line and gives `project.install` as `null` in `--json`, `dev --help` does not list the layer, and a project that lists the package without installing it gets no hint.
  - `dev link`, `<NAME>_HOME`, `npx`, `pnpm exec` and package scripts work as before.

## [0.26.1] - 2026-12-23

### Changed

- 9aa99c2: Fixes, and corrections to the README, guides and TSDoc.

  - A command tree reads clusters of short flags as the parser does. `-fh` shows the help; it used to run the command. In `tool -vC ../x branch`, `../x` is the value of `-C`; it used to be reported as an unknown command. Before the command word, only the app's global flags are read this way.
  - `defineCli`: a `valueAfterEquals` flag's name given as another flag's value (`--message --remote`) is passed on as written, not as `--remote=`.
  - The document schema of a strict or loose output, or one with a catchall, keeps that, so `schema`, `App.documentContract`, `checkOutput`, `runApp` and the MCP and HTTP schemas say which other fields are allowed.
  - `config get` of a key above settings that have no value exits 1 instead of printing `{}`, and naming two layers names the flags as they are typed (`--project-local`).
  - `runMain` reports an error thrown by the `devlink` hook as one line and exit 1, as it does for `main`. It used to end with an unhandled rejection and a stack trace.
  - `./http`: with `port` 80, a `Host` with no port is accepted. `serveHttp` sends every `Set-Cookie` of a response, not only the last, and the request URL's host is always `127.0.0.1`, also for a target such as `//name/path`.
  - `./devlink`: `dev --help` lists the project layer for a spec that has it. `renderLauncher` with `cwdLayer` and no `suppressors` writes a whole sentence in its header comment; such a tool renders its committed launcher again.
- Updated dependencies:
  - @osdlc/command-seam@0.16.1
  - @osdlc/config-layers@0.13.2
  - @osdlc/etag-write@0.3.2
  - @osdlc/result@0.1.1
  - @osdlc/tiered-dirs@0.5.1
  - @osdlc/ux@0.1.2

## 0.26.0

### Minor Changes

- 04325d0: `update` on `defineApp` and `runMain` says when a newer version of the tool is published. `--version` on a terminal adds the latest version and the command that installs it, such as `tool 0.20.5 (0.27.1 available: npm i -g @acme/tool)`. A run with stderr on a terminal ends with a notice on stderr, at most once a day, when the tool is a minor version or more behind, with the upgrade command for how it was installed (npm, pnpm, yarn, bun, volta, mise or npx; none for a project's own dependency). The lookup asks the npm registry at most once a day, is cached in the tool's cache directory, waits at most a second, and is silent when it fails. It is off under `CI`, with `OSDLC_NO_UPDATE_CHECK=1`, and for JSON output.

## 0.25.0

### Minor Changes

- 323f422: A command may declare `all` as its own flag, such as a scope that takes in everything. `--all` is then that command's: it is parsed into the command's flags, listed once in its help and its input schema, and is no longer a usage error without `--help`. `--help --all` still shows the full help. Every other builtin, and a global flag named `all`, is still refused.
  
  `fullHelpAlias` on `defineApp` names another word that, after `--help`, asks for the full help as `--all` does: `fullHelpAlias: 'extended'` makes `tool cmd --help --extended` the same as `tool help cmd --all`, read from the same flag positions as `--help` and answered as JSON under `--json` or `--output json`. Without `--help` it is a usage error. A command or global flag may not declare it, under either spelling (`extendedHelp` is `--extended-help`).
  
  `foreignFlags` on a command maps a flag it does not take to the message to refuse it with, in place of "unknown option", so a flag of a sibling command can say where it belongs. The flag is not declared, so help and the input schema do not list it.
  
  An interactive command no longer lists `--json` and `--output` in its help or its input schema, and no longer accepts `--output text`, which it ignored: `--json` and `--output` in any form are refused with exit 2, as "is interactive and has no JSON form". Since such a command does not take `--output`, the word after it is no longer read as its value, so `tool cmd --output --help` shows the help.
  
  A list flag with `valueAfterEquals` is shown in generated help as `--name[=<value>]`, as `defineCli` shows it, and the app no longer reads the word after a bare `--name` as its value when it looks for `--help`: `tool cmd --remote --help` shows the help instead of running the command.

## 0.24.1

### Patch Changes

- 0760346: `dev install`'s usage text and the devlink README now say what the default shim directory is: `$XDG_BIN_HOME` when it is an absolute path, else `~/.local/bin`. They said `${XDG_BIN_HOME:-$HOME/.local/bin}`, which a relative `XDG_BIN_HOME` does not follow.

## 0.24.0

### Minor Changes

- 258b109: A command can say what a shared exit code means for it. An `exits` entry for 0, 1, 2 or a shared failure code 22-25 now replaces that code's shared line in `help --full` and in the help JSON, so each code is listed once: the shared codes in order, then the command's own. Before, an entry for 1 added a second line for 1, and 0, 2 and 22-25 were refused. The entry changes only the help, never the code a run exits with, and its wording must still cover the shared meaning: an entry for 1 ends with "or any other failure", since any thrown error exits 1. Codes that are not shared must still be in 10-63. Commands that already declare 1 (`config explain`, and some in other tools) now show one line for it instead of two; `config explain`'s line now ends with "or any other failure".

## 0.23.0

### Minor Changes

- f65f8b3: **Breaking:** a word after `--` in the `trust` command is now a usage error,
  where it was ignored. Drop the words after `--`, or give the repository
  before it to a service with `parseRepo`.
  
  The shared `trust` command can take a repository by name, such as
  `tooly trust github.com/acme/api`, for a clone whose folder the tool may
  prune and make again. A tool turns this on by giving its `TrustService` a
  `parseRepo` (with `@osdlc/trust-repo`, its `parseTrustRepo`). The service then
  receives the repository as `req.repo` in `trust`, `--untrust`,
  `--untrust-all` and `--show`, and `--scope` works with it. A repository the
  service refuses, or one given with `--list`, is a usage error, and so is
  any word after `--`, which before was ignored. With no
  repository the command acts on the working directory, as before, and a
  service without `parseRepo` takes no argument at all. `untrustAll` now also
  receives the request, and an entry can say `kind: 'repo'`.

### Patch Changes

- Updated dependencies [9c11a22]
- Updated dependencies [34cba08]
- Updated dependencies [7c6766a]
  - @osdlc/command-seam@0.16.0
  - @osdlc/config-layers@0.13.0

## 0.22.0

### Minor Changes

- 0b3fbfa: Re-export `TieredDirsError` and `homeDir` next to `systemDirs`, so a tool can match the errors of its directory resolution with `instanceof` and expand `~` against the home its directories are built on.

### Patch Changes

- Updated dependencies [0b3fbfa]
  - @osdlc/config-layers@0.12.0

## 0.21.0

### Minor Changes

- 976bbee: New experimental `askChecklist(question, items)`: a numbered checklist on one terminal line at a time. Typed numbers and ranges toggle items, an empty line accepts, and items that cannot be ticked show why. Returns the ticked indexes.
- 976bbee: A `list` flag can take its value only after `=` (`valueAfterEquals: true`). A bare `--remote` adds an empty entry, `--remote=upstream` adds `upstream`, and in `--remote upstream` the word stays a positional, so a flag whose usual form has no value cannot swallow the next argument. Help shows `--remote[=<name>]`.

### Patch Changes

- Updated dependencies [6d37030]
- Updated dependencies [0297b95]
- Updated dependencies [2ee6d62]
  - @osdlc/command-seam@0.15.1
  - @osdlc/config-layers@0.11.0

## 0.20.0

### Minor Changes

- acf57e6: devlink: a `ToolSpec` can set `runtime: 'node'` so a checkout chosen by `<NAME>_HOME`, the cwd or `dev link` runs `node <entry>` instead of `bun run`, in `execSelection` and in the bash launcher from `renderLauncher` (which also runs its own source under node then, except that with a `builtEntry` a checkout under a `node_modules` folder, such as an `npm i -g` install, runs the built entry). A `.ts` entry runs from source through Node's type stripping, which needs Node 22.18 or later. `dev link` and `dev use` now check the entry before writing the link: it must be a file (under bun too), and for a node spec with a TypeScript entry it must not sit under `node_modules` and the `node` that will run it must be 22.18 or later. `validateSpec` refuses another runtime, and a `.tsx` or `.jsx` entry under node. A missing dependency in a node checkout says to run its package manager's install. A spec without `runtime` behaves as before and renders the same bash launcher, byte for byte.

## 0.19.0

### Minor Changes

- 55b4303: Prompts for text and for one of a list, a way to require a person, and a way to ask on the terminal when stdin is a pipe (all experimental). `askText(question, { default })` reads a line. `askChoice(question, choices, { default })` prints a numbered list, takes a number or the text, and asks again on a bad answer at a terminal (from a pipe, a bad answer throws). `required: true` on any prompt (including `askYesNo`) throws `NotInteractiveError` instead of letting piped input or end of input answer, and `flag` names the flag that answers instead. `runMain` and a command tree's `run` print that error and exit 2 when there was no terminal (1 when input ended); under `--json` its code is `not-interactive`. `openTty()` returns stdin and stderr when both are terminals, else opens `/dev/tty`, else `null`; `requireInteractive()` throws instead of returning `null`.

## 0.18.2

### Patch Changes

- Updated dependencies [e1a5941]
  - @osdlc/command-seam@0.15.0

## 0.18.1

### Patch Changes

- Updated dependencies [65605cb]
  - @osdlc/config-layers@0.10.0

## 0.18.0

### Minor Changes

- 0703abd: devlink: a `ToolSpec` can set `onDeadLink: 'newest-surviving'` so that a link naming a deleted checkout runs the newest earlier checkout that still exists, in place of the install. `dev link` and `dev use` then keep a plain-text `candidates` file beside the link (newest first, one path per line, rebuilt from the history, at most 32), and both `resolve()` and the bash launcher from `renderLauncher` walk it. No link (`dev off`) still runs the install, and a suppressor still turns the layer off. The default, `'local'`, keeps today's behaviour, and a launcher rendered without the option is unchanged. New exports: `CANDIDATES_FILE`, `candidatesPath`, `readCandidates` and `writeCandidates`.

### Patch Changes

- Updated dependencies [a148598]
  - @osdlc/config-layers@0.9.0

## 0.17.0

### Minor Changes

- 25c1c72: devlink: a `ToolSpec` can set `stateDir: '~/.tooly'` to keep its link and history under a directory of its own in place of `${XDG_CONFIG_HOME:-~/.config}/<name>`. `stateDir()` uses it, and `renderLauncher` bakes the same path into the bash launcher, so `dev link` and the launcher read one file. The vendor's `<P>_CONFIG_DIR` and `<P>_ROOT` still win on both sides, `XDG_CONFIG_HOME` is not read when it is set, and in a test runner the tiered-dirs test root still wins. The value must be `~/` and then a relative path of letters, digits, `.`, `_` and `-`; `validateSpec` and `renderLauncher` refuse anything else. A launcher rendered from a spec without `stateDir` is unchanged.

## 0.16.0

### Minor Changes

- 41439a6: `askYesNo` throws away input typed before the question when it reads from a terminal, so a key pressed during a long step cannot answer it. A line still being typed is thrown away too: the terminal leaves canonical mode for a moment through `stty`, and its saved mode is put back. The question says so when something was thrown away. Pass `discardTypeAhead: false` for the old behaviour. `discardTypeAhead()` is exported on its own. Without `stty` (Windows) nothing changes.

## 0.15.0

### Minor Changes

- a3ef86d: devlink: a hand-off from a process running under Bun reuses that bun, so a proto shim first on `PATH` no longer breaks it. `devlinkHook` refuses a checkout chosen by the env, cwd or link layer whose `node_modules` is missing or incomplete, with the bash launcher's "Run 'bun install' there" lines and exit 1. A checkout with no dependencies needs no `node_modules`, in the hook and in `renderLauncher`'s `need_deps`. An `execve` that fails for a reason other than `ENOENT` or `EACCES` falls back to a spawn. New exports from `@osdlc/cli-tool/devlink`: `missingDependency` and `installDir`. The launch-order guide gains "One run, step by step", "A tool with its own entry script" and "Adopting devlink in a new CLI".

## 0.14.0

### Minor Changes

- 9948d90: devlink: a project that installs a tool in its own `node_modules` now runs that copy, so a project can pin the version it uses. The order is `<NAME>_HOME`, the cwd checkout (when on), `dev link`, the project's copy, then the running copy. The project copy is the nearest `node_modules` copy above the cwd (not `NODE_PATH` or Node's global folders), and its bin runs under the runtime its `#!` line names, by path. `<NAME>_PROJECT=0` or `projectLayer: false` turns it off; suppressors turn it off as they do the cwd and link layers. A project that lists the package but has not installed it gets one hint line. `dev status` shows the project copy, and `--where` reports `project install (<dir>)`.
  
  The `running … (why)` line now appears only on a hand-off to another copy, never for the local copy, in both the JavaScript hook and the generated bash launcher. A project hand-off to the same version is silent.
  
  On macOS and Linux every hand-off (env, cwd, link and project) now replaces the process with `process.execve` instead of spawning a child, so signals and the exit status reach the program that runs: a SIGTERM to the tool's pid no longer leaves the child running. Windows, and Node without `execve`, still spawn. Under Deno there is no hand-off; the copy that started runs.

## 0.13.0

### Minor Changes

- 14d4351: `runMain` no longer crashes on an unhandled `EPIPE` when the reader of stdout or stderr goes away (`tool --json | head -1`): the rest of the output is dropped, `main` runs to its end, and the exit code is `main`'s, so a tool is never stopped between two steps. The guard is exported as `quietOnBrokenPipe(stream, exit)`, where an exit function ends a read-only run at once; wayfinder now uses it in place of its own copy.
- dd2265e: `runMain` answers a first argument of `--where`: the running file, the checkout or install it belongs to, and, with devlink, which layer chose it. `--where --json` prints the same facts as one object. `devlinkHook` now keeps the `<NAME>_LAUNCH_LAYER` it reads and reports it through a new optional `DevlinkHook.describe()`; a plain-function hook still works and gets no `chosen by` line. New `script` and `execPath` options stand in for `process.argv[1]` and `process.execPath`.

## 0.12.0

### Minor Changes

- 43a4097: `runMain` takes a `devlink` hook, and the devlink entry's `devlinkHook(spec)` makes one. With it, `<name> dev …` links, installs and reports a development checkout, and a linked checkout (or `<NAME>_HOME`) runs in place of the installed code, as `way` and `sdlc` do. The hook finds the checkout it runs from by walking up from the script, never through `node_modules`. `execSelection` now sets `<NAME>_LAUNCH_LAYER` in the process it starts, as the bash launcher does, and the hook does not hand off again from such a process. The root entry does not load devlink; only a tool that passes the hook does.

## 0.11.0

### Minor Changes

- bb61f10: Adds `cli-tool-stamp-version`, a bin a CLI's `build` runs to write `src/version.generated.ts` with `VERSION` from its `package.json`, so `--version` is compiled in and matches the published version. `--check` exits 1 when the file is stale. `runMain` takes an optional `version`: a first argument of `--version` prints it and exits 0 without calling `main`.

## 0.10.1

### Patch Changes

- Updated dependencies [da5e6a3]
  - @osdlc/command-seam@0.14.0

## 0.10.0

### Minor Changes

- b835ae4: A hyphenated flag key (`'project-local'`) is read back under its own key, not commander's camelCased one. `--output json` before the command word routes like `--json`. `captureContext` passes the abort `signal` through. `failWith` strips terminal control characters from what it prints. A command that is both a file and a directory in the command tree is an error.
  devlink (experimental): a relative `--bin-dir` resolves against the given cwd. `validateSpec` is stricter: `marker`, `entry` and `launcher` may not hold `.` or empty segments (so `./bin/x` and a trailing slash are refused), and each alias must be a single path segment. `CliIo` from the devlink entry is now the package's stable `CliIo`.
  Exit code change: through `@osdlc/command-seam`, a working directory that cannot be entered is now `bad-cwd` rather than `not-executable`, so a CLI built on cli-tool exits with the `repository` code there instead of `missingTool`.
  devlink (experimental), stricter: `findOnPath`, and so `dev status`, now reports only an executable file on an absolute `PATH` entry, through `@osdlc/command-seam`'s `which`. A relative entry, a file without the execute bit and a dangling symlink are no longer reported. `dev status`'s "move it" line quotes paths with `@osdlc/command-seam`'s `shellQuote`, so a path of plain characters is printed bare and a `\` is quoted so the line also pastes into fish.
  New: `renderError(message, name?)`, the one renderer for an error line (`<name>: <message>` and a newline, terminal controls removed). `renderFailure`, `failWith`, `runMain` and an app's own error lines all go through it. Behaviour change: `renderFailure` itself now strips terminal controls from what it returns, not only the callers that print it.
  http (experimental): `newToken`, `tokenEquals` and `readBody`, the token and capped-body helpers the API is built from, are exported for an app's own routes.
  config-command (experimental): a store with `dryRun: true` gets `--dry-run` on `config set` and `config unset`; the store's `set` and `unset` receive `{ dryRun: true }` and the answer carries `dryRun: true` (text: `would set`, `would remove`). Behaviour change: `get`, `set`, `unset` and `explain` name the key as the store's `resolveKey` gives it, and `get` looks it up under that name. Behaviour change: `config get` of a key below a listed setting (`runners.order` when `runners` is listed) reads it out of that setting's value instead of exiting 1.
  config-command (experimental), behaviour change: a key the store's `resolveKey` cannot resolve is a usage error (exit 2) for `config get` and `config unset`, as it already was for `set` and `explain`, and `unset` reports a store's `ConfigUsageError` as a usage error instead of exit 1. A known key with no value still exits 1.

### Patch Changes

- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
  - @osdlc/command-seam@0.13.0
  - @osdlc/config-layers@0.8.0
  - @osdlc/etag-write@0.3.0
  - @osdlc/ux@0.1.1

## 0.9.1

### Patch Changes

- 7addea1: Doc comments only. `ToolSpec.vendorDirs` no longer says the bash launcher ignores the vendor's override variables: it reads `<P>_CONFIG_DIR`, then `<P>_ROOT`, then the `xdg` default, as `dev link` does. `StateOptions.dirs` says the launcher cannot see it, and points at those variables for moving the state.
- Updated dependencies [f013f38]
  - @osdlc/command-seam@0.12.1

## 0.9.0

### Minor Changes

- 9616994: A command tree can now be served to an agent over MCP and to a local page over HTTP, and lists print as JSON lines.
  
  - `--output text|json|jsonl` on every command. `--output json` is `--json`. A command that declares `items: { field, kind }` prints one JSON line per element of that list under `jsonl`, each with `schemaVersion` and `kind`.
  - A long-running command declares `events` and sends them with `ctx.emit`. They print as they happen, stream over HTTP and go to MCP clients as progress. `ctx.signal` is aborted when the caller cancels. `CliContext` takes an optional `signal`.
  - Commands declare `destructive`, and `exposure: 'cli-only'` (or `exposureOf(input)` per call) for commands the adapters must not run. The shared `trust` command makes granting trust `cli-only`. `ConfigStore.cliOnlyKeys` does the same for `config set` and `config unset` of trust keys.
  - `App.call(path, args, ctx, options)` runs a data command from a JSON object of its flags and positionals and enforces exposure. `App.argsSchema(path)` is the JSON Schema of that object. `schema` entries now carry `description`, `readOnly`, `destructive`, `exposure`, `items` and `events`.
  - New entry `@osdlc/cli-tool/mcp`: `mcpCommand()` (mount it as `mcp`), `serveMcp`, `createMcpServer`, `mcpTools`, `toolName`. It needs `@modelcontextprotocol/sdk` 1.32 or later, an optional peer dependency; no other entry loads it.
  - New entry `@osdlc/cli-tool/http`: `httpApiCommand()` (mount it as `serve-api`), `createHttpApi` for a handler an app mounts under a prefix beside its own page, and `serveHttp`. It binds 127.0.0.1, checks `Host` and `Origin`, requires a bearer token, and reads a body only after those checks. A mount may run named `cli-only` commands behind a one-time confirmation nonce.
  - `config explain <key>`, when the store has an `explain` method: each layer's value, which one won and why, including a layer that may not set the key.
  - MCP: two commands whose paths join to the same tool name (`a b` and `a_b`) make `mcpTools` and `createMcpServer` throw; rename one. A call to an unknown tool is a protocol error (`InvalidParams`). A failed call is an error result whose text is the error document as JSON, with `code` and the exit code in `_meta`.
  - HTTP: an error body is the error document, with `code`, `message` and `exit`. A streamed (`application/x-ndjson`) call that fails before its first line answers with the error's own status and JSON body. `HttpApiOptions.port` makes the `Host` check require that port; `serve-api` sets it. `Authorization: bearer` is matched case-insensitively. `serve-api` prints a `curl` line that keeps the token out of the process list.
  - `App.call` returns `code` on an error result. Its error text and the notes it captures have terminal controls removed.
- 9616994: A CLI can now be declared as a tree of commands. The new `@osdlc/cli-tool/command` entry has `defineCommand`, `defineGroup`, `commandKit` (for typed global flags) and `defineApp`. Each command declares its flags, arguments and a Zod output once. The app routes the command line, prints the output as text, or under `--json` as one document that starts with `schemaVersion` and `kind`, and adds `help` (with `--depth`, `--full`, `--all` and a JSON form), `schema` (each command's input and output JSON Schema), `--help` on every command and `--version`. `loadCommandTree` builds the tree from a directory of command files. Zod is a peer dependency of these entries; the root entry still does not load it.
  
  Shared commands: `@osdlc/cli-tool/config-command` (`configCommands(store)`), `@osdlc/cli-tool/trust-command` (`trustCommand(service)`) and `@osdlc/cli-tool/guide` (`guideCommand(topics, { title })`). Each takes the tool's own store, trust service or topics. `@osdlc/cli-tool/testing` has `runApp`, `checkApp` and `checkGuide` for a tool's tests. All of these are experimental.
  
  Every command's context has `ctx.globals`, the app's global flags (such as `-C <dir>`), parsed once before the command runs. A command may throw a `UsageError`, a `CommandError`, a classified failure or any other error; each prints one line on stderr with terminal controls removed, and a plain `Error` exits 1. A group with no default, run with no command word, is a usage error. Under `--json` or `--output jsonl`, a failure prints one error document on stdout, `{ schemaVersion, kind: 'error', code, message, exit, hint? }`, as well as the message on stderr. `ErrorDocument`, `ErrorDocumentSchema` and `errorDocument()` describe it, and `CommandError` takes a `code` (a `UsageError` is `'usage'`). The `kind` and `schemaVersion` of a document always come from the command, whatever the output object holds.
  
  Checks when the app is declared: a flag may not reuse a built-in name (`help`, `json`, `output`, `version`) or the short `-h`, two flags may not share a short letter across the globals and a command, exit codes 22-25 are reserved, and an `items` element must be an object, or a union of objects, none of which declares `schemaVersion` or `kind`. `loadCommandTree` takes an absolute directory only, skips symbolic links, and refuses a file or directory name that is not a plain word (letters, digits, `-` and `_`).
  
  Shared-command details:
  - `trust --scope` is checked: `TrustService.parseScope` (pass `@osdlc/trust-repo`'s `parseTrustScope`) or a default check, and `*` is refused; either refusal exits 2. A service with `untrustAll` adds `trust --untrust-all`, whose answer has `action: 'untrust-all'`. `trust --untrust` on a root that policy still trusts says so.
  - `ConfigStore.resolveKey` maps a typed key to its canonical name, so `cliOnlyKeys` cannot be dodged by case or `a[b]` spelling. Without it, keys are compared lowercased with `[x]` read as `.x`. `parseConfigValue` refuses a number that is not finite, such as `1e400`.
  - Text from a repository or a config file is printed with control characters removed.
  - `runApp` runs in a scratch working directory and a scratch home by default, so a test never reads the real `~/.config`. Pass `cwd` and `env` to choose your own. Under `--json` or `--output json` it checks the document against the command's schema, and an error document against `ErrorDocumentSchema`.
  
  The root entry adds `wrapText`, `helpWidth`, `columns`, `colorEnabled` and an optional `CliContext.terminal`, which `processContext()` fills in; the new `@osdlc/cli-tool/wrap` entry has the text helpers alone. `wrapText` keeps list items, `$ ` command lines, tables, headings, quote lines, fenced code and lines ending in `:` as they are. `colorEnabled` uses `@osdlc/ux`'s `detectColorLevel`, now a dependency: a tool's own `--color` flag, passed as `override`, wins; then a non-empty `NO_COLOR` turns color off; then `FORCE_COLOR`, where `0` or `false` turns color off even on a terminal and any other value (`1`, `yes`, `4`, empty) turns it on, in a pipe too; then `TERM=dumb`; then whether stdout is a terminal. cli-tool adds no `--color` flag itself. `defineCli` takes an optional `width`; with it, epilogues are reflowed and help wraps at that width. Without it, help renders as before.
  
  Breaking, for devlink users on macOS: link state moves from `~/Library/Application Support/<tool>/` to `${XDG_CONFIG_HOME:-~/.config}/<tool>/`, the `xdg` convention, and the launcher reads it there. Run `<tool> dev link` again to restore a link, or move the `home` and `history.jsonl` files. Linux paths do not change. The convention is fixed: devlink sets `conventionFromEnv: false`, so a `<TOOL>_CONVENTION` variable does not move the state away from where the launcher reads it. The vendor's `<P>_CONFIG_DIR` and `<P>_ROOT` still move it, and the launcher reads them too. When a link is still in the old macOS place, `dev status` says so and prints the `mv` command that moves it. `runDevCli` on Windows now prints that `<tool> dev` is not available there and exits 1. A committed launcher must be rendered again (`launcherDrift` reports it).

### Patch Changes

- d243a32: A command can name the words it takes after `--` with `rest: { name: 'args' }`. Its usage line then ends in `[-- <args>...]`. Every command still gets those words as `rest`; the declaration only documents them.
  
  `trustCommand` takes `scopeHelp`, the help for `--scope`, so a tool can say which scopes it has.
  
  `config explain` says "no file, environment variable or flag sets it, so the default applies" when only the default sets a key, instead of "default is the highest layer that sets it".
- Updated dependencies [9616994]
- Updated dependencies [d243a32]
- Updated dependencies [d243a32]
- Updated dependencies [9616994]
- Updated dependencies [9616994]
  - @osdlc/command-seam@0.12.0
  - @osdlc/ux@0.1.0
  - @osdlc/config-layers@0.7.3

## 0.8.1

### Patch Changes

- Updated dependencies [0cf31de]
  - @osdlc/command-seam@0.11.0

## 0.8.0

### Minor Changes

- 910deca: Security fixes in devlink. A checkout it hands off to can no longer be chosen, or changed, by the directory the tool runs in.
  
  - The cwd layer is now off unless a spec turns it on. It ran any directory above the cwd that had the spec's marker, so with a common marker such as `src/cli.ts`, running the tool inside an unrelated repository ran that repository's code. Two optional `ToolSpec` fields are new:
    - `cwdLayer: true` turns the cwd layer back on. Set it to keep the old behaviour, and only when your marker cannot match another project. A tool with a bash launcher that relies on the cwd layer must now set it.
    - `packageName` makes a directory a checkout only when its `package.json` has that `name` as well as the marker. It applies to every layer. `renderLauncher` throws for a spec that sets it, because the bash launcher cannot read JSON; use a JavaScript launcher with `execSelection`. So a bash-launcher tool has only its marker to tell its checkout apart, and the marker must be unique.
  - `status()` now reports `cwd.suppressed: true` whenever the spec does not set `cwdLayer`, and `dev status` leaves out the `cwd:` line for such a spec.
  - `execSelection` and the rendered bash launcher run Bun as `bun --no-env-file --config=<null device> run <entry>`. Bun read `.env*` and `bunfig.toml` from the cwd, so a repository the user stood in could set the tool's environment and run its own code through a `bunfig.toml` `preload` before the tool started. A checkout's own `bunfig.toml` is not read either, because Bun resolves the paths in it against the cwd.
  - `execSelection` and the rendered bash launcher find `bun` (and the bash launcher `node`) on absolute `PATH` entries only, and fail with a message when there is none. A relative entry such as `bin` was searched from the cwd, and on Windows a bare-name spawn searches the cwd first, so a repository the user stood in could ship the `bun` that ran. `ExecOptions.bun` is still used as given. `@osdlc/command-seam` is now a dependency.
  - A relative `<NAME>_HOME` is now ignored, in `resolve()` and in the rendered bash launcher. It was documented as an absolute path but resolved against the cwd. Under Git Bash, MSYS or Cygwin the bash launcher also takes a drive path (`C:/x`), as `resolve()` does on Windows.
  - A relative `HOME` counts as unset in the bash launcher's link lookup and in `defaultBinDir`, and the account's home is used. Before, the link file was read from under the cwd.
  
  A tool with a committed bash launcher should regenerate it with `renderLauncher` (the drift test will say so).

### Patch Changes

- Updated dependencies [910deca]
- Updated dependencies [910deca]
  - @osdlc/command-seam@0.10.0
  - @osdlc/config-layers@0.7.1

## 0.7.0

### Minor Changes

- 007d8ee: Importing `@osdlc/cli-tool` no longer loads yaml and zod. The root now takes its directory helpers from a new `@osdlc/config-layers/dirs` subpath, and `closestMatches` and `didYouMean` from a new `@osdlc/config-layers/did-you-mean` subpath. The root's exports are unchanged.
  
  `@osdlc/cli-tool` also adds the subpaths `./define-cli`, `./io`, `./prompt` and `./exit`, so a tool can import only the parts it uses.

### Patch Changes

- 96b7144: Declare `zod` (`^4`) as a peer dependency. Parts of cli-tool load `@osdlc/config-layers`, which needs zod. cli-tool did not declare it, so consumers had to find and install it themselves.
- Updated dependencies [007d8ee]
  - @osdlc/config-layers@0.7.0

## 0.6.0

### Minor Changes

- d9b0f77: **Breaking:** a classified failure now sets the exit code of its category. A classified failure is reported the same way by every CLI. `runMain` renders a thrown `FailureError` (including `CommandFailed`, which carries command-seam's kinds only) as `<tool>: <message> <hint>` and exits with the code for its kind from one shared table: 22 for a missing tool, 23 when a service refused the caller or answered unusably, 24 when there is no repository or remote, 25 when the service could not be reached or rate-limited. Any other kind, such as the generic `exit` of a bare `CommandFailed`, exits 1, and a thrown non-failure keeps its message and exit 1. New exports: `FAILURE_EXIT`, `EXIT_FAILURE`, `exitCodeFor`, `failureOf`, `renderFailure` and `failWith` (report a `Result` failure and return its exit code without throwing). `@osdlc/result` is a new dependency.
- d9b0f77: **Breaking:** typed-git's plain door throws the classified failure, as typed-gh's does. A failed git call (any verb, `rawChecked`) now throws a `FailureError` whose `failure` is the `GitFailure` and whose `failure.cause` is the `CommandFailed`, where it threw the `CommandFailed` itself. The bare `CommandFailed` had only command-seam's generic `exit` kind, so a signed-out `git push` exited 1 from `runMain` instead of 23. Read `error.failure.argv` and `error.failure.cause.result` where you read `error.argv` and `error.result`.
  
  New `GitFailureKind` `tls`: `unable to access … SSL certificate problem` is no longer `remote-unreachable`. The host answered, so retrying cannot help until the system clock, the CA certificates or the remote's certificate is fixed. `@osdlc/cli-tool` numbers `tls` 23, with the other "fix it" failures; `@osdlc/pr-update` accounts for it in its exit-table check and reads a push failure through the `FailureError`'s cause.

### Patch Changes

- fb712e0: Ship the compiled `dist/` only. The `bun` export condition and the TypeScript source are no longer in the package, so Bun, Node and every bundler load the same compiled ESM and `.d.ts` files. Bun still works through the compiled `dist/`.
- fb712e0: Make every package follow the same conventions. The published manifests and READMEs change; the runtime code and the `dist/` files do not.
  
  - `author` is `sksizer` in every manifest (`@osdlc/typed-gh` had none).
  - `engines.node` is no wider than any dependency's. `@osdlc/typed-gh` and `@osdlc/code-host` now declare `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of `@osdlc/typed-git` and its dependency `hosted-git-info`. `@osdlc/cli-tool` and `@osdlc/trust-repo` declare `>=22`, not `>=22.18`: a `dist/` install needs no TypeScript stripping.
  - `@osdlc/tsconfig` and `@osdlc/prettier-config` are ESM with `sideEffects: false`, and ship SECURITY.md and CONTRIBUTING.md. `@osdlc/prettier-config` has an `exports` map (`.` is `index.json`) in place of `main`.
  - Every README has `## Install` and `## Licence` sections, and every CHANGELOG starts `# @osdlc/<name>`.
  - `@osdlc/color` and `@osdlc/markdown-contract` no longer set a coverage threshold.
  - `@osdlc/yaml-splice` reaches its WebAssembly glue through a `#wasm` entry in `imports`. The shipped `dist/` files are the same.
- Updated dependencies [fb712e0]
- Updated dependencies [fb712e0]
- Updated dependencies [d9b0f77]
  - @osdlc/etag-write@0.2.1
  - @osdlc/config-layers@0.6.1
  - @osdlc/result@0.1.0

## 0.5.0

### Minor Changes

- d093384: **Breaking:** `./trust` moved to `@osdlc/trust-repo`. Import from `@osdlc/trust-repo` instead of `@osdlc/cli-tool/trust`.

## 0.4.0

### Minor Changes

- 7a92833: First public release. `@osdlc/cli-tool` is what a standalone CLI needs before it does anything of its own. It moves here from the development repository, where it was `@sksizer/cli-tool`.
  
  - The CLI substrate: `CliIo` with `processIo` and `captureIo`, the `CliContext` a `main` is handed, the `EXIT` codes (`ok` 0, `error` 1, `usage` 2) with a 10-63 band for a tool's own outcomes, and `runMain` for the bin shim. `runMain` sets `process.exitCode` and never calls `process.exit`.
  - `defineCli`: flags declared once over commander, so the parser and the help text cannot disagree. Kinds: `boolean`, `tristate`, `string`, `enum`, `list` and `count`. `parse` returns `ok`, `help` or `error` as a value and writes nothing to a process stream.
  - A yes/no prompt: `askYesNo`, `canPrompt`, `readLine` and `isYes`.
  - Close-match suggestions and directory helpers, re-exported from `@osdlc/config-layers`.
  - `@osdlc/cli-tool/devlink`: run an installed tool from a development checkout, with `install`, `link`, `use`, `off`, `status` and `history`, and a generated `sh` or bash launcher.
  - `@osdlc/cli-tool/trust`: a per-repository trust store, a standing policy over it, and an exec gate.
  - Depends on `@osdlc/config-layers`, `@osdlc/etag-write`, `@osdlc/path-guard` and `commander`. ESM with `.d.ts` types, for Node 22.18 or newer; Bun also runs it. Licence `MIT OR Apache-2.0`.
