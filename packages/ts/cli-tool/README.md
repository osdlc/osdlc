# @osdlc/cli-tool

What a standalone CLI needs before it does anything of its own.

It implements the osdlc [CLI interface standard](../../../standards/cli-interface.md):
help with progressive disclosure, `--json` on every command as a versioned
document, `--output jsonl` for lists, a `schema` command, `--version`, fixed
exit codes, and stream discipline. The same command tree can be served to an
agent over MCP and to a local page over HTTP.

A command-line tool written in TypeScript tends to repeat the same groundwork:
a way to write output that a test can capture, one rule for exit codes, flags
and help text that agree with each other, and a launcher that can run the tool from
a development checkout. This package holds that groundwork so each tool does not
write it again. It is a library of parts. A tool's own `main` stays its own.

It is for CLIs that other people run on their machines and that you want to test
without spawning a process.

When not to use it:

- You want plugins: commands loaded from other packages at run time. The
  command tree here is the tool's own.
- You need Windows support today. See Platforms.
- You are writing a one-off script. `node:util` `parseArgs` is enough.
- You do not want `commander` in your dependency tree. `defineCli` builds on it.

## Install

```sh
npm install @osdlc/cli-tool
```

`pnpm add @osdlc/cli-tool` and `yarn add @osdlc/cli-tool` work too.

ESM only. Node.js 22 or later. Bun also works.

## Quick start

```ts
import { defineCli, runMain, EXIT, type CliContext } from '@osdlc/cli-tool'

const cli = defineCli({
  name: 'sweep',
  summary: 'Say what has been merged and can go away.',
  flags: {
    all: { kind: 'boolean', help: 'every repository in the config file' },
    gh: { kind: 'boolean', negatable: true, help: 'use GitHub evidence' },
    output: { kind: 'enum', choices: ['text', 'json'], default: 'text', help: 'report format' },
  },
  positionals: [{ name: 'path', variadic: true, help: 'a checkout, or a directory of them' }],
})

export function main(argv: readonly string[], ctx: CliContext): number {
  const parsed = cli.parse(argv, ctx.io)
  if (parsed.status === 'help') return EXIT.ok
  if (parsed.status === 'error') {
    ctx.io.stderr(`sweep: ${parsed.message}\n\n${cli.help()}`)
    return EXIT.error
  }
  const { all, gh, output } = parsed.values // boolean, boolean, 'text' | 'json'
  ctx.io.stdout(sweep(parsed.positionals, { all, gh, output }))
  return EXIT.ok
}
```

The bin shim is the only thing that touches the process:

```js
#!/usr/bin/env node
import { runMain } from '@osdlc/cli-tool'
import { main } from '../dist/cli.js'

await runMain(main, { name: 'sweep' })
```

## Entries

| Import | What it holds |
|---|---|
| `@osdlc/cli-tool` | The basics described below: output interface, context, exit codes, flag declaration, help wrapping, bin shim |
| `@osdlc/cli-tool/command` | A CLI as a tree of declared commands, with `help`, `schema`, `--json` and `--version` generated from it |
| `@osdlc/cli-tool/config-command` | `config list/get/set/unset/path` over a tool's own config store |
| `@osdlc/cli-tool/trust-command` | `trust`, `--untrust`, `--show`, `--list` over a tool's trust store |
| `@osdlc/cli-tool/guide` | `guide [topic]` from a list of topics |
| `@osdlc/cli-tool/testing` | Running an app in process and the checks every tool's tests share |
| `@osdlc/cli-tool/mcp` | The command tree as an MCP server over stdio. Needs `@modelcontextprotocol/sdk` |
| `@osdlc/cli-tool/http` | The command tree over local HTTP, with a token |
| [`@osdlc/cli-tool/devlink`](./devlink/README.md) | Running a system-installed tool from a development checkout, with link history |

The command entries load `zod`, a peer dependency. The root entry does not.
The `mcp` entry also loads `@modelcontextprotocol/sdk`, an optional peer
dependency: install it only in a tool that serves MCP. No other entry loads it.

The tool's project and machine config files are a separate package,
`@osdlc/config-layers`. The root re-exports its directory and did-you-mean
helpers (`systemDirs`, `TieredDirs`, `TieredDirsError`, `homeDir`,
`envVars`, `closestMatches`, `didYouMean`) and their types, taken from the
light `@osdlc/config-layers/dirs` and `/did-you-mean` subpaths so importing the
root does not load yaml or zod.

To import only what a tool uses, the root's modules are also subpaths:
`@osdlc/cli-tool/define-cli`, `/io`, `/prompt`, `/exit` and `/wrap`.

A bin shim asks devlink which checkout should run and then calls `main`.
`main` reads its config and writes through `CliIo`.

## The basics

### Output goes through `CliIo`

```ts
export interface CliIo {
  stdout(text: string): void
  stderr(text: string): void
}
```

`processIo` writes to the real streams and is the only thing that names one.
`captureIo()` collects the text instead, so a test checks output without
monkeypatching a global. A patch that leaks on a missed `finally` breaks every
other test in the process.

Exit codes are not part of `CliIo`. They are return values. There is no
`stdin` member. Other values a command needs beyond output are passed in
`CliContext`:

```ts
export interface CliContext {
  io: CliIo
  cwd: string
  env: Record<string, string | undefined>
}
```

`cwd` and `env` are passed as values rather than read from the process. That
lets a test run a whole command against a temporary directory.
`processContext()` is the real context. `captureContext()` is the one for
tests.

### Exit codes

| Code | Meaning |
|---|---|
| `EXIT.ok` (0) | The command did what it was asked |
| `EXIT.error` (1) | A well-formed command that failed against the state it found |
| `EXIT.usage` (2) | The command cannot run as typed |
| `EXIT_FAILURE` (22-25) | A classified failure, the same in every tool. See below |
| 10-63 | This tool's own outcomes. `isDomainExit` checks the range. Avoid 22-25 |
| 64+ | Not available. `sysexits.h` uses 64-78 and the shell uses 126+ |

A script can act on the difference. 2 means fix the command line, and 1 means
look at the state. A malformed command (an unknown flag or subcommand, a wrong
argument count, a value of the wrong type) is decided from the argument list
and the tool's own schema with nothing read, so running it again can only fail
the same way. It is the same 2 in every tool. 2 is the usual choice: argparse
and most GNU tools already use it.

The 10-63 range is for outcomes of the work ("nothing to sweep" versus
"something failed to delete"), declared by the tool and documented at its own
`main`. It is not another spelling of the three universal codes above.

A command on the command tree can say what a shared code means for it, such
as `exits: { 1: 'the terms matched nothing, or any other failure' }`.
`help --full` (and its JSON form) then shows that line in place of the shared
one, so each code is listed once: the shared codes in order, then the
command's own. The entry changes only the help. The code the run exits with,
and what the code means across tools, stay the same.

Because the line replaces the shared one, its wording must still cover the
shared meaning. Any thrown error exits 1, so an entry for 1 ends with "or any
other failure". An entry for 2 or 22-25 keeps what the shared line says and
names this command's cases only as examples ("the command cannot run as
typed, for example: ...").

### Failures

A library below the CLI reports a missing tool, a signed-out `gh` or a network
failure as a `Failure` from [`@osdlc/result`](../result#readme): a `kind`, a
`message` and a `hint`. This package turns one into a line on stderr and an exit
code, the same in every tool built on it. Four categories get a code each, the
ones a script acts on differently:

| Code | `EXIT_FAILURE` | Kinds | A script should |
|---|---|---|---|
| 22 | `missingTool` | `not-installed`, `not-executable` | install the program |
| 23 | `service` | `not-authenticated`, `missing-token`, `not-found`, `tls`, `http`, `unreadable`, `unsupported` | fix the credentials or the name |
| 24 | `repository` | `not-a-repo`, `no-remote`, `bad-remote`, `bad-cwd` | run it somewhere else, or name a repository |
| 25 | `unreachable` | `network`, `remote-unreachable`, `timeout`, `rate-limited` | try again later |

Any other kind (`exit`, `spawn`, `signal`, ...) is an ordinary failed run and
exits 1. `FAILURE_EXIT` is the table by kind and `exitCodeFor(failure)` reads it.

`runMain` does this for a thrown failure (a `FailureError`, which includes
`CommandFailed`). It prints `<name>: <message> <hint>` and sets the category's
exit code. The code follows the `kind` the thrown failure carries, so it is only
as specific as the layer that threw it. `@osdlc/typed-git`, `@osdlc/typed-gh`
and `@osdlc/code-host` throw the classified failure (a signed-out `gh` or
`git push` is 23). A bare `CommandFailed` from elsewhere carries only
command-seam's kinds (`not-installed`, `timeout`, ... and a generic `exit`,
which is 1). Classify before throwing if you want more. A `main` that holds a
`Result` returns instead of throwing:

```ts
const listed = host.listPrs({})
if (!listed.ok) return failWith(ctx, listed.error, { name: 'sweep' })
```

`failWith` prints the same line and returns the code. The line carries only
the message and the hint. The raw `detail` (a tool's stderr) is left to a
caller that asks for it, since this package has no verbose switch. Any other
thrown error prints its message and exits 1.

Every error line is rendered by `renderError(message, name)`: `<name>:
<message>` and a newline, with terminal controls removed (line feeds and tabs
stay), since a message may quote repository or service text. `renderFailure`,
`failWith`, `runMain` and an app's own error lines all go through it. A tool
printing an error line of its own should too. Each of the name, message and
hint is made safe by itself, so a sequence left unfinished in one cannot take
the next.

### Flags are declared, not parsed

`defineCli` builds a [commander](https://github.com/tj/commander.js) command
underneath, so `--flag=value`, short flags, `--no-x` negation and
required-value checking are not reimplemented here. It adds three rules:
nothing writes to a process stream, nothing calls `process.exit`, and a usage
error comes back as a value.

| Kind | Parses to | Notes |
|---|---|---|
| `boolean` | `boolean` | `negatable: true` starts it at `true` and spells it `--no-<name>` |
| `string` | `string`, or `string \| undefined` with no default | `required: true` refuses the run when absent |
| `number` | `number`, or `number \| undefined` with no default | decimal text only; `integer`, `min` and `max` limit it, and the help states the limits |
| `enum` | one of `choices` | commander rejects anything else |
| `list` | `string[]` | comma-separated and repeatable; `valueAfterEquals: true` takes a value only after `=`, so a bare `--remote` adds `''` and `--remote x` leaves `x` a positional |
| `count` | `number` | `-vv` is 2 |
| `tristate` | `boolean \| undefined` | `--x`, `--no-x`, or neither |

A port or a limit is a `number` flag, so the tool never parses text itself:

```ts
port: { kind: 'number', integer: true, min: 1, max: 65535, default: 8080, help: 'port to listen on' },
```

`--port 80x` is then a usage error that names the flag and says it takes a
whole number from 1 to 65535. Empty text, `NaN`, `Infinity` and `0x50` are
refused too.

Keys are camelCase and the flag is the kebab of the key: `binDir` is
`--bin-dir`. `parse` returns one of three states: `ok` with typed values and
positionals, `help` when `--help` was asked for and already written, or
`error` with commander's own wording and no prefix, so the caller decides how
to present it.

A flag with no default parses to `undefined` when the command line does not
mention it, and this matters. A `tristate` or a `list` with no default lets a
value from a configuration file apply when the flag is absent. A flag that is
always present would overwrite the configured value on every run.

The declaration is also the help text. A hand-written usage string next to a
hand-written `switch` are two things to keep in step, and they drift apart.

### Two help tiers

A tool with more surface than a first-time reader needs prints a short help by
default and a complete one on request. Both render from the one declaration,
so a flag cannot be in the parser and missing from the complete help.

| Piece | Effect |
|---|---|
| `hidden: true` on a flag | Left out of the short help. Still parsed, and still shown by `help({ all: true })` |
| `shortEpilogue` | Used instead of `epilogue` in the short tier |
| `autoHelp: false` | Commander stops owning `-h, --help`, so the tool can render the tier itself |

`autoHelp: false` is what makes the second tier possible. Commander acts as
soon as it reads `--help`, so it can never see `--help --all` together. A
two-tier tool turns it off, declares `help` and its modifier as ordinary
flags, and picks the tier after parsing:

```ts
const cli = defineCli({ name: 'tooly', autoHelp: false, flags: {
  help: { kind: 'boolean', short: 'h', help: 'the short form' },
  all: { kind: 'boolean', help: 'with --help: every flag and every note' },
  // …
}})
const USAGE = cli.help()
const SHORT_USAGE = cli.help({ all: false })
```

For a tool called `tooly`, `tooly --help` can show the ways in and the common
flags, and `tooly --help --all` every flag and every note. A usage error prints
the short tier, because answering a mistyped flag with the whole surface makes
the reader hunt for the error. A one-tier tool declares neither and lets
commander own `--help`.

### Help is wrapped when it is rendered

Given a `width`, `defineCli` wraps its help to it and reflows its epilogues
each time it renders help. Without one, commander picks the width (the
terminal's, or 80) and the epilogues print as written, as before.
`wrapText(text, width)` reflows any text. Lines of prose are joined and filled
again, and a line ending in `:` ends its paragraph. These are kept as written:
an indented line, a list item (`- a`, `1. a`), a shell example (`$ cmd`), a
table row (`| a |`), a heading (`# a`), a quote line (`> a`) and a fenced block (``` or ~~~, indented or not,
through a fence of the same character that is at least as long). So prose
with names interpolated into it never comes out ragged. Widths are terminal
columns: a wide character counts 2 and an escape sequence nothing, through
`@osdlc/ux`'s `displayWidth`. `helpWidth(columns)` picks the width for a
terminal: its width kept between 40 and 100, or 80 when stdout is not a
terminal. `columns(rows, width)` lays out a two-column list, no line wider
than `width` unless a term or a single word is too long for its column.

### Terminals and color

`CliContext.terminal` says which streams are terminals and how wide stdout is.
`processContext()` fills it in. A context without it reads as "no terminal".
`colorEnabled(ctx, { json })` says whether stdout gets color. It is
`@osdlc/ux`'s `detectColorLevel` for stdout, which reads `NO_COLOR`,
`FORCE_COLOR`, `TERM=dumb` and whether stdout is a terminal, so a tool and its
terminal UI follow one rule. A JSON answer is never colored. cli-tool adds no
`--color` flag: a tool that declares one passes it as
`colorEnabled(ctx, { override })`, and it wins over the environment. For the
color level as well, call `detectColorLevel` directly.

### Showing untrusted text as it is

Removing controls hides that they were there. To show a person exactly what
some text holds, such as a file name in an error report, use `reveal` or
`revealLine`, re-exported from `@osdlc/ux`. Nothing is removed. Each hidden
character shows as `\u{XXXX}`:

```ts
import { reveal, revealLine } from '@osdlc/cli-tool'

reveal('\x1b[31mred') // '\\u{001B}[31mred'
revealLine('file\u202etxt.exe\n') // 'file\\u{202E}txt.exe\\n'
```

`reveal` keeps line feeds and tabs; `revealLine` shows them, and carriage
returns, as `\n`, `\t` and `\r`. The characters shown are listed under
"Untrusted text" in [`@osdlc/ux`](../ux#readme). Both are experimental. The
Rust twin has `reveal` and `reveal_line`.

### Printing a line of untrusted values

To print a line made of paths, names or messages from outside the tool, clean
each value on its own with the `stripEach` template tag, re-exported from
`@osdlc/ux`. If you clean the joined line instead, a value that ends in an
unfinished escape sequence takes the text after it along:

```ts
import { stripEach } from '@osdlc/cli-tool'

const path = '/tmp/a\x1b]'
stripEach`cannot remove ${path}: ${'denied'}` // 'cannot remove /tmp/a: denied'
```

`stripEach({ newline: true, tab: true })` returns a tag that keeps line feeds
and tabs. The template's own text is left as written. Experimental.

### `runMain`

Assigns `process.exitCode` rather than calling `process.exit`, because
exiting at once truncates buffered stdout, and the bug only shows under a
pipe. An error thrown by `main` or the `devlink` hook becomes one line on
stderr and exit 1. A thrown failure becomes its line and its category's exit
code (see Failures). It prints no stack trace, because a trace says where the
code was, not what the person who typed the command should do.

When it uses the process's own streams (no `context`), a closed pipe on
stdout or stderr, as in `tool --json | head -1`, is not an unhandled `EPIPE`:
the rest of the output is dropped, `main` runs to its end, and the exit code
is `main`'s. A tool that changes things is never stopped between two steps
because its reader went away. `quietOnBrokenPipe(stream, exit)` is the guard
on its own: pass `null` for `exit` to drop the error and carry on, as
`runMain` does, or an exit function to end a read-only run at once.

Pass `version` and a first argument of `--version` prints `<name> <version>`,
as `defineApp` does, and exits 0
without calling `main`. With `update` as well, it names a newer published
version and prints a notice when the tool is behind (see "Saying when a newer
version is published").

A first argument of `--where` says which code is answering, and also exits 0
without calling `main`:

```
$ tool --where
tool 1.4.0
file      /home/me/src/tool/bin/tool.js
from      checkout /home/me/src/tool
chosen by link (/home/me/.config/tool/home)
```

`file` is the realpath of the running script (`process.argv[1]`); for a
bun-compiled binary, whose script path is virtual, it is `process.execPath`,
marked `(compiled binary)`. `from` is `install <package dir>` when that path
goes through `node_modules`, `checkout <root>` when devlink finds the tool's
checkout above it, and otherwise the nearest `package.json` directory.
`chosen by` appears only with devlink (see "Running from a checkout"). Add
`--json` for one object with the same facts. The `script` and `execPath`
options stand in for `process.argv[1]` and `process.execPath` in tests.

### The version

`cli-tool-stamp-version`, run in a package's directory, writes
`src/version.generated.ts` with `export const VERSION` from that package's
`package.json` (`--out <path>` writes elsewhere). Run it first in `build`, so
`prepublishOnly` stamps the version that is being published, and commit the
file so a fresh checkout typechecks. `--check` exits 1 when the file does not
match `package.json`. The version is compiled in, so it is right in a bundled
or single-file build too, where reading `package.json` at run time is not.

```jsonc
// package.json
"scripts": {
  "build": "cli-tool-stamp-version && tsc -p tsconfig.build.json",
  "stamp-version": "cli-tool-stamp-version"
}
```

```js
// bin/tool.js
import { runMain } from '@osdlc/cli-tool'
import { main } from '../dist/cli.js'
import { VERSION } from '../dist/version.generated.js'

await runMain(main, { name: 'tool', version: VERSION })
```

An app from `defineApp` takes the same `VERSION` as its `version`.

### Saying when a newer version is published

Give the npm package as `update`, on `defineApp` or, for a tool not on
`defineApp`, on `runMain`:

```ts
const app = defineApp({ name: 'tool', version: VERSION, update: { package: '@acme/tool' }, ... })
// or
await runMain(main, { name: 'tool', version: VERSION, update: { package: '@acme/tool' } })
```

Then `--version`, with stdout on a terminal, names a newer published version
and the command that installs it:

```
$ tool --version
tool 0.20.5 (0.27.1 available: npm i -g @acme/tool)
```

A run with stderr on a terminal ends with a notice on stderr, after the
command's own output, when the tool is a minor version or more behind. It is
printed at most once a day per tool. Before 1.0 a minor version may break, and
from 1.0 on a major one may, so the notice then names the changelog sections
to read, from the first version that may break:

```
tool: 0.27.1 is available; this is 0.20.5. Upgrade with: npm i -g @acme/tool
tool: 0.21.0 to 0.27.1 may change commands and flags; read those sections of the package's CHANGELOG.md.
```

- **The upgrade command** follows how the tool was installed, read from the
  path of the running script: `npm i -g` for npm's global directory (also
  under a Node that mise or nvm manages), `pnpm add -g`, `yarn global add`,
  `bun add -g`, `volta install`, `mise use -g npm:<package>@latest` for mise's
  npm backend, and `npx <package>@latest` for npx's cache. Any other install,
  such as a project's own dependency run through `pnpm exec` or a script, gets
  the version and no command, since a global install would not change it.
  `install` sets the kind instead.
- **The lookup** asks the npm registry (`npm_config_registry` when set) for the
  package's `latest` dist-tag, at most once a day per tool, and waits at most
  a second. The answer is cached in `update-check/latest.json` under the
  tool's cache directory (`~/.cache/<tool>/` on Linux). A lookup that fails or
  times out prints nothing and is not tried again that day. It runs while the
  command runs, so it adds no time unless the command ends first. When the
  cache directory cannot be written, there is no notice, since it could not be
  kept to once a day.
- **Off** when stderr is not a terminal, under `CI`, and with
  `OSDLC_NO_UPDATE_CHECK=1`. `--version` piped to a script prints the plain
  line. Under `--json`, `--jsonl`, or `--output` or `--format` set to `json`,
  `jsonl` or `ndjson`, there is no lookup and no notice,
  and the version document is unchanged. `App.call` never checks. A prerelease
  version and a checkout that runs its TypeScript source do not check either.
- **Give it to one of them.** When `main` is the `main` of an app given
  `update`, the app owns the check: `runMain` leaves `--version` and the
  notice to it, and ignores its own `update`.
- **In tests**, pass `fetchLatest`, `now` and `cacheDir`, so a test makes no
  network call and controls the day. A context with no `terminal`, such as
  `captureContext()`'s, never checks.

### Running from a checkout, or a project's pinned copy

Pass `devlinkHook(spec)` as `devlink` and the tool can run from a development
checkout in place of its installed copy, as `way` and `sdlc` do:

```ts
// src/bin.ts: built to dist/bin.js; bin/tool.js is `import '../dist/bin.js'`
import { envVars, runMain } from '@osdlc/cli-tool'
import { devlinkHook, validateSpec } from '@osdlc/cli-tool/devlink'
import { main } from './cli.ts'
import { VERSION } from './version.generated.ts'

const spec = validateSpec({
  name: 'tool',
  marker: 'src/cli.ts',
  packageName: '@acme/tool',
  entry: 'src/bin.ts',
  launcher: 'bin/tool.js',
  vendorDirs: { vendor: 'tool', envVars: envVars('TOOL') },
})

await runMain(main, { name: 'tool', version: VERSION, devlink: devlinkHook(spec) })
```

Then `tool dev link <checkout>` (or `TOOL_HOME=<checkout>`) makes every
`tool` run that checkout's `src/bin.ts` under Bun, and `tool dev status` says
which code runs and why. `tool dev off` goes back to the installed copy.
The hook finds the checkout it runs from by walking up from the script, never
through `node_modules`, so a link to itself is a no-op. The process it hands
off to is told so through `TOOL_LAUNCH_LAYER` and runs its own `main`.
Under Bun the hand-off reuses the running bun. A checkout whose
`node_modules` is missing or incomplete is refused with exit 1 and a line
saying to run `bun install` there. A tool whose source runs under node sets
`runtime: 'node'` in the spec, and a checkout then runs its `.ts` entry under
Node 22.18 or later, which strips the types itself; `tool dev link` refuses a
checkout whose entry that node cannot run.

Outside a link, the copy you installed runs, whatever the project you stand in
has in its `node_modules`. To run the version a project pins, use
`npx --no-install tool` or `pnpm exec tool` there. A spec with
`projectLayer: true` does that by itself: the installed command then runs the
project's copy, and `TOOL_PROJECT=0` turns it off for a shell. A cloned
repository can then choose the code that runs, so turn it on only for a tool
that people run in projects they trust.
The order is:

| Order | Layer | Runs |
|---|---|---|
| 1 | `TOOL_HOME` | that checkout |
| 2 | cwd (only with `cwdLayer: true`) | the checkout you stand in |
| 3 | `tool dev link` | the linked checkout (with `onDeadLink: 'newest-surviving'`, the newest earlier one left when it is gone) |
| 4 | project (only with `projectLayer: true`) | the copy in the project's `node_modules` |
| 5 | local | this copy |

See [devlink](./devlink/README.md) for the details and the verbs, and
[launch order](./docs/guide/launch-order.md) for the decision drawn out, one
run step by step, tools with their own entry script (such as sdlc), and a
checklist for adopting devlink in a new CLI.

`tool --where` is handed on like any other argument, so the process that
answers is the one that runs. Its `chosen by` line names the layer: `env
($TOOL_HOME)`, `cwd`, `link (<link file>)`, `project install (<dir>)`, `local` for a bash launcher's own
checkout, or `this install` / `this checkout` when nothing handed off. The
hook reports this through its `describe()`, which `runMain` calls; a custom
`DevlinkHook` without one gets no `chosen by` line.

### Asking

The prompts are synchronous, so a caller inside a synchronous loop can ask
between two steps. Each writes its question to stderr and reads one line from
stdin. On a terminal, keys typed before the question are thrown away first, so
a key pressed while a long step ran cannot answer it.

- `askYesNo(question, { defaultYes })` adds a `[y/N]` or `[Y/n]` hint. An
  empty answer takes the default. `y` or `yes` is yes and `n` or `no` is no, in
  any case. On a terminal, any other answer says to type y or n and asks again.
  When stdin is not a terminal, any other answer is no, whatever the default
  is, and the question is not asked again.
- `askText(question, { default })` returns the line, trimmed. An empty answer
  gives the default, shown in brackets, or the empty string.
- `askChoice(question, choices, { default })` prints the choices as a numbered
  list and returns the one named by its number or its text (in any case, when
  only one choice matches). A number in range is read as a position first.
  On a terminal, anything else says what to type
  and asks again. When stdin is not a terminal it throws instead, so
  `yes | tooly` cannot loop and a bad line does not eat the next question's
  answer.
  The return type is the union of the choices.
- `askChecklist(question, items)` prints the items as a numbered checklist,
  `[x]` ticked, `[ ]` not, `[-]` not selectable with its reason, and reads
  lines of item numbers or ranges (`2`, `1 4`, `3-5`) that toggle them, showing
  the list again each time; an empty line, or end of input, accepts it. It
  returns the ticked indexes. A bad line is asked again on a terminal and
  throws otherwise, as with `askChoice`.

```ts
const format = askChoice('Output format?', ['text', 'json'], { default: 'text' })
// Output format?
//   1) text
//   2) json
// Choose 1-2 [1]:
```

A default, and each choice, is printed on one line with terminal controls
removed (a line feed or tab shows as `\n` or `\t`), since it is often data from
outside the tool. The question is printed as given.

At the end of input each prompt gives its default; `askChoice` with no
default throws `NotInteractiveError`. Check `canPrompt()` before asking. It is
true only when stdin and stderr are both terminals. The [CLI
standard](../../../standards/cli-interface.md) asks a tool not to prompt
otherwise, and to take a flag instead.

**Requiring an answer.** With `required: true`, a prompt throws
`NotInteractiveError` rather than let a pipe or the end of input answer for a
person: reason `no-terminal` before asking, when the input is not a terminal
(or, writing to stderr, stderr is not), and `end-of-input` when input ends
before an answer. Pass `flag` to name the flag that answers instead.
`runMain` and a command tree's `run` print the error's message and exit with
its `exit`: 2 for `no-terminal`, as the standard asks, and 1 for
`end-of-input`. Under `--json` the error document's `code` is
`not-interactive`.

```ts
if (!flags.yes && !askYesNo('Delete 3 branches?', { required: true, flag: '--yes' })) return EXIT.ok
// with stdin piped: "tooly: cannot ask: there is no terminal to answer on. Pass --yes instead." and exit 2
```

**Asking when stdin is a pipe.** A command that reads its data from stdin
(`generate | tooly apply`) can still ask the person at the keyboard.
`openTty()` returns stdin and stderr when both are terminals, and otherwise
opens the controlling terminal, `/dev/tty`, for reading and writing. It
returns `null` when there is none: in CI, under cron, on Windows.
`requireInteractive({ flag })` does the same but throws `NotInteractiveError`
instead of returning `null`; call it before the work starts, so a run that
will need an answer fails at once. Hand the terminal's `fd` and `write` to the
prompts, and close it when done:

```ts
const tty = requireInteractive({ flag: '--yes' })
try {
  const plan = readPlan(0) // the data, from the pipe
  if (askYesNo(`Apply ${plan.length} changes?`, { fd: tty.fd, write: tty.write, required: true })) apply(plan)
} finally {
  tty.close()
}
```

Use `openTty` only where stdin carries data. A command that only asks should
read the answer from stdin, so a script can still answer it. See
[D-04](docs/planning/decisions/D-04-prompts-fail-instead-of-guessing.md) for
why.

### Whose directories

A tool's machine config file and its devlink state live in the config home of
its standalone tier. The vendor and the override variables that move that home
belong to whoever ships the tool, so the tool passes them as a `VendorDirs`:

```ts
import { envVars } from '@osdlc/cli-tool'

const vendorDirs = { vendor: 'com.example', envVars: envVars('EXAMPLE') }
```

`systemDirs(vendorDirs)` resolves them through `@osdlc/tiered-dirs`. A devlink
spec can keep its state under a directory of its own instead, with
`stateDir: '~/.tool'`; the override variables still move it (see
[devlink](./devlink/README.md)).

## The command tree

`@osdlc/cli-tool/command` declares a CLI as a tree. Each command declares its
flags, its arguments and its output once. The app routes a command line to the
command, parses it with `defineCli`, runs it, and prints the answer.

```ts
import { z } from 'zod'
import { commandKit, defineApp, outcome } from '@osdlc/cli-tool/command'
import { runMain } from '@osdlc/cli-tool'

const GLOBALS = {
  dir: { kind: 'string', short: 'C', valueName: 'path', help: 'the repository (default: cwd)' },
} as const
const { command, group } = commandKit({ globals: GLOBALS })

const list = command({
  summary: 'the branches, and which are merged',
  flags: { merged: { kind: 'boolean', help: 'only merged branches' } },
  output: z.object({ branches: z.array(z.object({ name: z.string(), merged: z.boolean() })) }),
  kind: 'branches',
  run: async ({ flags, globals }, ctx) => ({ branches: await read(globals.dir ?? ctx.cwd, flags.merged) }),
  text: (o) => o.branches.map((b) => `${b.name}\n`).join(''),
})

const app = defineApp({
  name: 'sweep',
  version: '0.3.0',
  summary: 'say what has been merged and can go away',
  globals: GLOBALS,
  commands: { branch: group({ summary: 'work with branches', default: list, commands: { list } }) },
})

await runMain(app.main, { name: 'sweep' })
```

| A command line | Does |
|---|---|
| `sweep branch` | runs `list`, the group's default, and prints its `text` |
| `sweep -C ../x branch list --json` | prints `{ "schemaVersion": 1, "kind": "branches", "branches": [...] }` |
| `sweep help`, `sweep --help` | lists the top-level commands, one line each |
| `sweep help branch`, `sweep branch --help` | one node: its usage, flags and subcommands |
| `sweep help --depth 2`, `--depth all` | expands that many levels of subcommands |
| `sweep help branch list --full`, `sweep branch list --help --all` | adds the long description, hidden flags, exit codes and examples |
| `sweep help --json` | the same help as one JSON document |
| `sweep schema [command...]` | each command's input JSON Schema (from its flags) and output JSON Schema (from its Zod output) |
| `sweep branch --output jsonl` | one JSON line per branch, for a command that declares `items` |
| `sweep --version` | `sweep 0.3.0`, or a `version` document with `--json`. With `update`, a newer published version too |

What a command declares:

| Field | Meaning |
|---|---|
| `summary` | one line, for lists |
| `description` | the long explanation, for `help --full`, wrapped at render time |
| `flags`, `positionals` | as for `defineCli`. `json`, `output`, `help` and `version` are the app's. A command may declare `all` as its own flag (a scope, say): `--all` is then the command's, and `--help --all` still shows the full help |
| `output` | a `z.object`: the `--json` contract and the `schema` output. It may not declare `schemaVersion` or `kind` |
| `kind`, `schemaVersion` | the document's `kind` (default: the path joined with `-`) and version (default 1) |
| `run(input, ctx)` | returns the output, or `outcome(output, exit)` to print it and exit non-zero |
| `text(output, ctx)` | the text form. Default: the output as indented JSON |
| `exits` | what its exit codes mean. An entry for a shared code (0, 1, 2, 22-25) words that code for this command, still covering the shared meaning (see [Exit codes](#exit-codes)), and replaces the shared line in `help --full`; any other code is the command's own, in 10-63 |
| `examples`, `hidden`, `readOnly` | shown under `help --full`; left out of lists; changes nothing |
| `destructive` | deletes or overwrites something that cannot be got back. MCP's `destructiveHint` |
| `items: { field, kind }` | the array field `--output jsonl` prints one line per element of, and each line's `kind` |
| `events: { schema, kind, text }` | the events a long-running command sends with `ctx.emit` |
| `exposure`, `exposureOf(input)` | `all` (default) or `cli-only`: see [Exposure](#exposure) |
| `foreignFlags` | flags the command does not take, each with the message to refuse it with in place of "unknown option": `{ '--sizes': '--sizes is a status flag' }`. Not listed in help or the schema |
| `interactive: true` | for a terminal UI or a server: no `output`. It takes no `--json` or `--output`, and its help and schema do not list them; either, in any form, is refused with exit 2, as "is interactive and has no JSON form" |

`input` holds `flags`, `globals` (typed by the kit), `positionals` and `rest`,
the words after `--`. Only a required positional still missing takes words
from after `--`; a command whose arguments may start with a dash, such as
paths, reads `[...positionals, ...rest]`. `ctx` is the `CliContext` plus `app` (the `App`),
`path`, `globals` (the same values as `input.globals`), `json`, `output`, `surface` (`cli`, `mcp` or `http`), `signal`,
`color`, `width`, `emit`, and `warn`/`note`, which write `<name>: ...` lines to
stderr. A command writes nothing to stdout itself.

### Output modes

`--output text|json|jsonl` picks the form. `--output json` is `--json`.
`jsonl` prints one JSON object per line, each with `schemaVersion` and `kind`:

- A command that declares `items: { field: 'branches', kind: 'branch' }`
  prints one `branch` line per element of `output.branches`. The other fields
  of the output are not printed.
- A command that declares `events` prints each event as a line when it is
  sent, then the document as the last line.
- Any other command refuses `jsonl` with exit 2.

A long-running command declares `events` and calls `ctx.emit(event)` as it
goes. In text mode each event is printed with `events.text`; under `--json`
only the document is printed. `ctx.signal` is aborted when the caller cancels:
an MCP cancel, an HTTP client that disconnects, or the `signal` on the
`CliContext`.

Global flags may come before or after the command word: `sweep -C x branch`
and `sweep branch -C x` are the same. A group's `default` command takes any
word that names no subcommand as a positional, so a root default can take a
directory: `sweep ../repo`.

Errors:

| Thrown from `run` | Prints on stderr | Exit |
|---|---|---|
| a parse error, or `UsageError` | `<name>: <message>`, the usage line and where the help is | 2 |
| `CommandError(message, { exit, hint, code })` | `<name>: <message>` and the hint | `exit`, default 1 |
| a `Failure`, or an error carrying one | the failure line | its category code (22-25), else 1 |
| `NotInteractiveError`, from a prompt nobody could answer | `<name>: <message>` | 2 with no terminal, 1 when input ended |
| anything else, such as a plain `Error` | `<name>: <message>` | 1 |

A group with no default, run with no command word, is a usage error too
(exit 2): `<name>: '<group>' needs a command` and the group's help. Every
message and hint has terminal controls removed before it is printed, since it
often quotes a file from the repository.

Under `--json` or `--output jsonl`, each of these also prints an error
document on stdout, where a caller reads data:
`{ schemaVersion: 1, kind: "error", code, message, exit, hint }`. `code` is
`usage` for exit 2, the failure's kind for a `Failure`, the `CommandError`'s
`code`, `not-interactive` for a `NotInteractiveError`, or else `error`.
`ErrorDocumentSchema` is its Zod schema, and `App.call` and the HTTP adapter
answer a failed call with the same fields.

`fullHelpAlias: 'extended'` on the app makes `--help --extended` the same as
`--help --all`, for a tool whose users already type that word. Every command
takes it; on its own it is a usage error.

`checkOutput: true` on the app checks each output against its schema before
printing it. `runApp` in `@osdlc/cli-tool/testing` always checks a `--json` (or `--output json`)
answer. A strict, loose or catchall `output` says which other fields are
allowed: a field that a `z.strictObject` does not declare fails the check.

### Commands as files

`loadCommandTree(dir, { summary })` builds the tree from a directory: the
directory tree is the command tree.

| File | Is |
|---|---|
| `commands/serve.ts` | `serve`: its default export, from `defineCommand` |
| `commands/config/get.ts` | `config get` |
| `commands/config/index.ts` | the `config` group's `defineGroup` (summary, order, no commands), or a command that runs as `config` |
| `commands/index.ts` | the root's group declaration, or the root's default command |
| `_helpers.ts`, `.d.ts`, `*.test.ts` | ignored |
| other files (`.md`, `.json`, ...) | ignored |

```ts
const tree = await loadCommandTree(new URL('./commands/', import.meta.url), { summary: 'sweep' })
const app = defineApp({ name: 'sweep', version, summary: 'sweep', commands: tree })
```

It imports the files under `dir` only, and `dir` must be a `file:` URL or an
absolute path, so the tree never depends on the working directory. Symbolic
links are skipped, a file without a `.ts`, `.mts`, `.js` or `.mjs` extension
is ignored, and a directory or module file name that is not a command word
(letters, digits, `-` and `_`) is an error. `treeFromFiles` takes the same files as
a list, for a bundler that collects the modules itself.

### Shared commands

| Entry | Mount it as | The tool supplies |
|---|---|---|
| `config-command` | `config: configCommands(store)` | a `ConfigStore`: `layers`, `defaultLayer`, `keys`, `list`, `locations`, `set`, `unset`, and optionally `cliOnlyKeys`, `resolveKey`, `dryRun` and `explain` |
| `trust-command` | `trust: trustCommand(service)` | a `TrustService`: `trust`, `untrust`, `show`, `list`, and optionally `untrustAll`, `scopes` for `--scope`, and `parseRepo` for a repository argument |
| `guide` | `guide: guideCommand(topics, { title })` | `GuideTopic`s: `{ id, title, summary, body(ctx) }` |

Each store method receives the command context, so it can read `ctx.cwd`,
`ctx.env` and the tool's global flag values in `ctx.globals` (`-C <dir>` is
`ctx.globals.dir`). Pass the app's globals to the command too
(`configCommands(store, { globals })`), so its input is typed against them.

- `config explain <key>` (when the store has `explain`) shows each layer from
  the default up, the value it sets, which layer won and why. When the highest
  value is an object, the answer is the effective value from the store's
  `list`, as `config get` gives it, and each layer it was merged from has
  `won: true` and is in `source` (`default,user`). A layer marked
  `allowed: false`, such as a user-only key in a project file, is shown as
  ignored. It answers `{ key, value, source, reason, layers }` and exits 1 when
  no layer sets the key.
- `cliOnlyKeys` on the store names keys `set` and `unset` write from the
  command line only, such as `trust`. The adapters refuse a write of one, of
  a key under one or of a key above one. Keys are compared without regard to
  case, spaces or `a[b]` for `a.b`. A store that accepts other spellings
  (aliases, say) gives `resolveKey(key)`, and the check runs on the key it
  names; a key it does not know is refused. When the store lists `keys`, a
  key under none of them is refused too.
- `config` with no subcommand lists. Each writable layer is a flag
  (`--user`, `--project`). A value is read as JSON, else as the bare string; a number too large for JSON (`1e400`) is a usage error.
  An unknown key or a wrong value exits 2 with a did-you-mean, from every
  command: a key the store's `resolveKey` answers `undefined` for (`get`,
  `unset`), or a `ConfigUsageError` from `set`, `unset` or `explain`. `unset`
  asks the store first, so it can remove an unknown key that a typo or an older
  version left in the file; the usage error is for a key the store did not
  remove. The adapters refuse an `unset` of a key that `resolveKey` does not
  know. A known
  `get` with no value or an `unset` of a key not set in that layer exits 1. A
  store without `resolveKey` cannot tell an unknown key from an unset one, so
  `get` then exits 1 for both. `get` of a key below a listed setting reads it out of that
  setting's value. Every answer names the key as `resolveKey` gives it, so a
  store with a shorthand (`strategy` for `pr_update.strategy`) shows the full
  key. `unset` names the `key` in the store's answer instead when it has one,
  so a store can give the full key for one that `resolveKey` does not know.
- `dryRun: true` on the store adds `--dry-run` to `set` and `unset`. The store
  then gets `{ dryRun: true }` as their last argument, checks the change and
  writes nothing. The answer has `dryRun: true`, and the text says `would set`
  or `would remove`.
- `trust` answers `{ action, changed, roots }` for every mode, so a script does
  not branch on the flag it passed. `action` names the mode: `trust`,
  `untrust`, `untrust-all`, `show` or `list`. Granting trust is `cli-only`; `--show`,
  `--list`, `--untrust` and `--untrust-all` are open to the adapters.
  `--untrust` removes one grant: the whole-repository one, or with `--scope`
  that scope's. `--untrust-all` (when the service has `untrustAll`) removes
  every grant of the root. Either one with nothing to remove prints the answer
  and exits 1. The text names an entry's scope after its root, `/repo (moon)`,
  and `--show` names the policy rule that matched. A `--scope` that is empty, `*` or has controls or space at
  either end is a usage error.
- `parseRepo` on the trust service adds an optional `repository` argument, so
  a person can grant trust to a clone by its name rather than its folder:
  `tooly trust github.com/acme/api`. Every mode but `--list` takes it, and the
  service gets it as `req.repo`, as `parseRepo` returned it. With
  `@osdlc/trust-repo`, pass `parseTrustRepo` and call the store with
  `{ repo: req.repo }`. A repository `parseRepo` refuses is a usage error, and
  so is one given with `--list`. Without the argument the command acts on the
  working directory, or `-C`, as before. A service without `parseRepo` takes
  no argument, so it never grants its working directory in place of a
  repository it cannot read. Any word after `--` is a usage error, so
  `trust -- github.com/acme/api` never grants the working directory either.
  An entry for a repository has `kind: 'repo'`.
  Through an adapter the argument is the `repository` property.
- `guide` prints every topic; `guide topics` lists them; `guide <topic>` prints
  one. An unknown topic exits 2.

## Serving commands to agents and pages

The same tree runs from a JSON object instead of a command line.
`app.call(path, args, ctx, { surface })` checks `args` against the command's
flags and positionals (`app.argsSchema(path)`), runs it, and returns its
document. It never writes to the process streams. The MCP and HTTP adapters
are built on it. Neither takes the app's global flags from a caller: they are
fixed when the server starts, from the command line that started it.

### MCP

```ts
import { mcpCommand } from '@osdlc/cli-tool/mcp'

const app = defineApp({ ..., commands: { ...commands, mcp: mcpCommand({ globals: GLOBALS }) } })
// `sweep -C ../repo mcp` serves the tree over stdio. `--read-only` serves only readOnly commands.
```

Each data command is a tool:

| Tool field | From |
|---|---|
| `name` | the path joined with `_` (`branch_list`), or the app's name for the root |
| `title`, `description` | the command line, and the summary and description |
| `inputSchema` | the command's own flags and positionals |
| `outputSchema`, `structuredContent` | the `--json` document |
| `readOnlyHint`, `destructiveHint` | `readOnly`, `destructive` |

Tool names must be unique once joined: a group `a` with a command `b` and a
root command `a_b`, or a command named after the app, make `mcpTools` and
`createMcpServer` throw, naming both commands. A call to a name that is no
tool is a JSON-RPC request error (`-32602`), as the protocol says.

A failed run is an error result whose text is the error document as JSON
(`code`, `message`, `exit`, `hint`), with `code` and the exit code in `_meta`.
It is not `structuredContent`, because the SDK client checks that against the
tool's output schema even when `isError` is set. A document
with a non-zero exit is an error result that keeps `structuredContent`; the
exit code is in `_meta.exitCode`. Events go to the client as progress
notifications when it asked for progress, and a cancel aborts `ctx.signal`.

`createMcpServer(app, ctx, options)` builds the server without a transport,
for a test or another transport. `serveMcp(app, ctx, options)` serves stdio
until the client goes away. `mcpTools(app, options)` lists the tools.

The entry uses the official `@modelcontextprotocol/sdk` (its low-level
`Server`, since the schemas here are JSON Schema, not Zod). It is an optional
peer dependency. Loading it costs about 100 ms, paid only by `mcp`. Installing
it adds its transitive packages to a tool, so only a tool that serves MCP
should depend on it.

### HTTP

```ts
import { httpApiCommand } from '@osdlc/cli-tool/http'

commands: { ...commands, 'serve-api': httpApiCommand({ globals: GLOBALS }) }
// `sweep serve-api` prints the address and a token made for this run, and a
// `printf ... | curl -H @-` line that keeps the token out of the process list.
```

| Route | Answers |
|---|---|
| `GET /schema` | the callable commands, each with its `args` and output JSON Schema |
| `GET /help[/<command>...]` | the help document; `?depth=n\|all`, `?full` |
| `POST /commands/<command>...` | the `--json` document, from a JSON body of flags and positionals |

A call answers 200 with the document and its exit code in `X-Exit-Code`. A
failure answers the error document, `{ schemaVersion, kind: "error", code, exit, message, hint }`: 400
for wrong arguments, 422 for a failed run, 403 for a call that `exposureOf`
makes `cli-only` or an `X-Confirm` that is not valid, and 404 for a command
that does not exist or is not served: an interactive one, one declared
`cli-only` that the mount does not list in `confirm` (see
[Exposure](#exposure)), or under `--read-only` one that is not `readOnly`.

The server binds 127.0.0.1 only. Every request passes, in order:

1. `Host` names a loopback address (`127.0.0.1`, `localhost`, `[::1]`), so a
   site that rebinds its domain to 127.0.0.1 is refused (403). Given the
   `port` option (`serve-api` gives it), `Host` must name that port too; a
   `Host` with no port means 80.
2. `Origin`, when sent, is the server's own origin, and `Sec-Fetch-Site` is
   not `cross-site` or `same-site` (403).
3. `Authorization: Bearer <token>` (401, the same for every path; the scheme
   name is case-insensitive). A header,
   so a page on another origin needs a CORS preflight, which is never
   answered. There is no CORS.

The body is read only after these checks, up to 1 MiB (413), and must be
`application/json` (415).

`serveHttp` hands its handler a web `Request`, so it refuses what a `Request`
cannot hold before these checks, the same way on every path: a request target
that is not a valid URL, such as `http://[bad` (400), and the `TRACE` method
(405). The handler does not run.

With `Accept: application/x-ndjson`, a call streams: one line per event, then
the document or the error as the last line. A call that fails or is refused
before its first event answers as it would without streaming, with its own
status; only a failure after an event is an in-stream line. Closing the connection aborts
`ctx.signal`. NDJSON rather than Server-Sent Events, because `EventSource`
can only GET and cannot send the token header, while `fetch` can read NDJSON
line by line from a POST.

To serve a page of its own, an app mounts the API under a prefix and shares
its checks:

```ts
const api = createHttpApi(app, { context: { cwd, env }, prefix: '/api', globals })
const server = await serveHttp(async (req) => {
  if (api.handles(req)) return api.fetch(req)
  const refused = api.checkOrigin(req)
  if (refused !== null) return refused
  return page(req) // the app's own sign-in for its page, then api.token for its calls
})
```

The pieces the API is built from are exported for those routes: `newToken()`
(128 random bits, hex), `tokenEquals(a, b)` (no early exit) and
`readBody(request, max)` (the body as text, or null past `max` bytes, read as
a stream so an oversized chunked body is never buffered).

### Exposure

A command declares who may call it. `exposure: 'all'` (the default) is the
command line and both adapters. `exposure: 'cli-only'` is the command line
only: such a command is not an MCP tool and is not served over HTTP (404),
unless the mount lists it in `confirm`.
`exposureOf(input)` decides per call, after the input is parsed, for a command
whose risk depends on it; over HTTP a refused call answers 403. Interactive
commands are never exposed.

Changing trust is `cli-only`, because an agent or a web page must not grant
itself trust. The shared `trust` command refuses a grant through the
adapters and allows `--show`, `--list`, `--untrust` and `--untrust-all`. `config set` and
`config unset` refuse a key in the store's `cliOnlyKeys`.

A person-facing page may need to grant trust. Its mount lists the command in
`confirm: [['trust']]`. A call then answers 428 with
`{ kind: "confirm", nonce }`, and runs only when the same request (same path,
same body) is sent again with `X-Confirm: <nonce>` within 60 seconds. A nonce
works once. The page asks the person between the two requests. This stops a
single request from granting trust and makes the page ask; it does not stop a
caller that holds the token from sending both. Mount `confirm` only where the
token reaches nothing but that page. The generic `serve-api` and `mcp`
commands never confirm.

### Testing

`runApp(app, argv, { cwd, env, terminal })` runs in process and returns
`{ exit, out, err, json() }`. `checkApp(app)` reports a command whose help does
not render or a `schema` document that does not render (a missing output
schema already fails when the app is declared). `checkGuide(app)` runs the
checks every guide shares: each topic prints, an unknown topic exits 2,
`guide --help` works, and the prose names no flag that no command takes.

## Runtime

The bin of a CLI built on this runs under node over its built `dist/`, with
`engines.node` declared. A bun program can import the library too. It loads
the same compiled `dist/`.

Nothing in this package touches a `Bun.*` global, because every node-run bin
imports it.

## How it compares

commander, yargs, citty, cac and clipanion parse arguments, and most route
subcommands and render help. They are good at that, and this package does not
replace them. It builds on commander for parsing.

What they do not cover, as far as their documentation shows:

- A stated exit-code rule: 0 for success, 1 for a failed run, 2 for a command
  that cannot run as typed, and a band for the tool's own outcomes.
- Running an installed tool from a development checkout, with link history.
- A JSON document with `schemaVersion` and `kind` for every command, and the
  JSON Schema of each one, generated from the same declaration as the parser.

Where they overlap, the difference is the default. commander offers
`exitOverride` and `configureOutput`, yargs offers `exitProcess(false)`, and
clipanion passes streams in through its context. Each is a setting you turn on.
Here, no stream is written and no `process.exit` is called by default, and a
usage error comes back as a value.

Pick one of the others when you want plugins or shell completion. Pick this
package when you want a CLI you can test end to end in-process, whose flags,
help, JSON output, schemas and exit codes follow one stated rule.

This comparison is from each project's public documentation and may be out of
date. Check their current documentation before you decide.

## Stability

The package is 0.x, so any minor release may break the API. Within that, each
export is stable or experimental. A breaking change to a stable export is
listed in the CHANGELOG under "Breaking". Any release may change or remove an
experimental export.

Stable: the basics in the root entry, which are the output interface, the
context, the exit codes, `defineCli` and its types, `runMain` and the yes/no
prompt.

Experimental: the `devlink`, `command`, `config-command`, `trust-command`,
`guide`, `testing`, `mcp` and `http` entries; the wrapping and color helpers;
`reveal`, `revealLine` and `stripEach`;
the text and choice prompts, `openTty`, `requireInteractive`,
`NotInteractiveError` and the `required` and `flag` prompt options; and
`systemDirs`, `VendorDirs`, `closestMatches` and `didYouMean`, which the root
re-exports from `@osdlc/config-layers`. `TieredDirs`, `TieredDirsError`, `homeDir`, `envVars` and their
types follow `@osdlc/tiered-dirs`.

The experimental exports of `@osdlc/cli-tool`:

`AskChecklistOptions`, `AskChoiceOptions`, `AskTextOptions`, `AskYesNoOptions`, `ChecklistItem`, `DEFAULT_WIDTH`, `DevlinkWhere`, `InstallKind`, `MAX_WIDTH`, `NotInteractiveError`,
`NotInteractiveReason`, `OpenTtyOptions`, `PromptTerminal`, `RequireInteractiveOptions`, `StripEachTag`, `Terminal`, `UpdateCheck`, `VendorDirs`, `askChecklist`, `askChoice`, `askText`,
`closestMatches`, `colorEnabled`, `columns`, `didYouMean`, `helpWidth`, `openTty`, `requireInteractive`, `reveal`,
`revealLine`, `stripEach`, `systemDirs`, `wrapText`

The experimental exports of `@osdlc/cli-tool/command`:

`App`, `AppSpec`, `BUILTIN_FLAGS`, `CallOptions`, `CallResult`, `Command`, `CommandCommon`, `CommandContext`, `CommandError`,
`CommandFile`, `CommandInput`, `CommandKit`, `CommandResult`, `DataCommand`, `DataCommandSpec`,
`ErrorDocument`, `ErrorDocumentSchema`, `EventsSpec`, `Exposure`, `Group`, `GroupSpec`, `HelpEntry`, `HelpEntrySchema`, `HelpExit`, `HelpFlag`, `HelpPositional`,
`InteractiveCommand`, `InteractiveCommandSpec`, `JsonSchema`, `Node`, `Outcome`, `OutputMode`,
`OutputSchema`, `SchemaEntry`, `Surface`, `UNIVERSAL_EXITS`, `UsageError`, `commandKit`, `defineApp`, `defineCommand`,
`defineGroup`, `errorDocument`, `isGroup`, `isInteractive`, `loadCommandTree`, `outcome`, `treeFromFiles`

The experimental exports of `@osdlc/cli-tool/config-command`:

`ConfigExplainSchema`, `ConfigLayerValue`, `ConfigLocation`, `ConfigSetting`, `ConfigStore`,
`ConfigUsageError`, `configCommands`, `parseConfigValue`

The experimental exports of `@osdlc/cli-tool/trust-command`:

`TrustEntry`, `TrustOutputSchema`, `TrustRequest`, `TrustService`, `trustCommand`

The experimental exports of `@osdlc/cli-tool/guide`:

`GuideOptions`, `GuideOutputSchema`, `GuideTopic`, `guideCommand`

The experimental exports of `@osdlc/cli-tool/testing`:

`AppRun`, `CheckGuideOptions`, `acceptedFlags`, `checkApp`, `checkGuide`, `flagTokens`, `runApp`

The experimental exports of `@osdlc/cli-tool/mcp`:

`McpOptions`, `McpTool`, `createMcpServer`, `mcpCommand`, `mcpTools`, `serveMcp`, `toolName`

The experimental exports of `@osdlc/cli-tool/http`:

`HttpApi`, `HttpApiOptions`, `HttpServer`, `ServeHttpOptions`, `createHttpApi`, `httpApiCommand`,
`newToken`, `readBody`, `serveHttp`, `tokenEquals`

The experimental exports of `@osdlc/cli-tool/devlink`:

`CANDIDATES_FILE`, `DevlinkError`, `DevlinkHookOptions`, `ExecOptions`, `GitHead`, `HISTORY_FILE`,
`HOME_FILE`, `HistoryEntry`, `HistoryEvent`, `HistoryKind`, `InstallInput`, `InstallResult`, `InstalledLink`, `LauncherOptions`,
`LinkInput`, `LinkResult`, `LinkStatus`, `Local`, `OffResult`, `OpOptions`, `ResolveOptions`,
`RunOptions`, `Selected`, `Selection`, `ShimStatus`, `Source`, `StateOptions`, `StatusResult`,
`ToolSpec`, `UseInput`, `UseResult`, `appendHistory`, `candidatesPath`, `clearActive`, `cwdCheckout`, `cwdDevVar`,
`defaultBinDir`, `devlinkHook`, `entryOf`, `envStem`, `execSelection`, `findOnPath`, `gitHead`, `history`,
`historyPath`, `homePath`, `homeVar`, `install`, `installDir`, `isCheckout`, `isOnPath`, `launchLayerVar`,
`launcherCheckout`, `launcherDrift`, `link`, `missingDependency`, `off`, `pathNames`, `processIo`, `projectVar`, `quietVar`,
`readActive`, `readCandidates`, `readHistory`, `readShimTarget`, `renderLauncher`, `renderShim`, `resolve`,
`runDevCli`, `samePath`, `stateDir`, `status`, `suppressed`, `use`, `validateSpec`,
`writeActive`, `writeCandidates`

A test compares each list with the `@experimental` tags in the source.

## Platforms and runtimes

Linux and macOS for the 0.x line. Windows support is planned before 1.0. The
devlink launcher is a POSIX shell script, so `<tool> dev` reports itself
unavailable on Windows and exits 1.

Node.js 22 or later, ESM only. Bun also runs it, through the compiled `dist/`. The tests run
on Vitest under Node.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
