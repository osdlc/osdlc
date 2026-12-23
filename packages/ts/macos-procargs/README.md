# @osdlc/macos-procargs

Reads how a process on macOS was started: every argument, apart and whole,
the path of the executable, and the environment it started with.

It asks the kernel, from TypeScript, through Node.js's `node:ffi`. It has no
native build, no helper binary, no child process and no dependencies.

## Why

`ps` joins a command line's arguments with spaces. These two processes print
the same line:

```sh
tool --prompt "fix the login bug"
tool --prompt fix the login bug
```

So a program cannot read back a prompt, a commit message, an empty argument,
or a path under `/Applications/My App/` from `ps`. Linux keeps the arguments
apart in `/proc/<pid>/cmdline`. macOS keeps them apart too, and gives them
only through a system call: `sysctl` with `KERN_PROCARGS2`.

Until now, making that call from Node.js meant a native addon, a helper
binary, or a script in another language. Node.js 26.1 added `node:ffi`, which
calls a system function from JavaScript. This package is that call and a
parser for what it returns.

When not to use it:

- **Your code must work on Node.js before 26.9.** There `readProcArgs`
  returns null, except on Node.js 26.1 to 26.8 started with
  `--experimental-ffi`. It does not throw, and `procArgsSupport` says why, so
  the package is safe to depend on and to fall back from.
- **You cannot rely on an experimental part of Node.js.** `node:ffi` is
  marked experimental, and Node.js prints a warning the first time it loads.
  See [The warning](#the-warning).
- **You are on Linux.** Read `/proc/<pid>/cmdline`, or use
  [`@osdlc/process-table`](https://www.npmjs.com/package/@osdlc/process-table),
  which does.
- **You need another user's processes.** The kernel gives them to root only.

## Guide

The [guide](https://github.com/osdlc/osdlc/blob/main/packages/ts/macos-procargs/docs/guide/getting-started.md)
covers each field, what the kernel leaves out, and how to fall back where the
call cannot be made.

## Install

```sh
npm install @osdlc/macos-procargs
```

`pnpm add @osdlc/macos-procargs` and `yarn add @osdlc/macos-procargs` work
too.

ESM only. It installs on Node.js 22 or later and reads on Node.js 26.9 or
later. Node.js 26.1 to 26.8 must be started with `--experimental-ffi`.

## Quick start

```ts
import { procArgsSupport, readProcArgs } from '@osdlc/macos-procargs'

const support = procArgsSupport()
if (!support.supported) {
  console.log(`cannot read here (${support.reason}): ${support.message}`)
} else {
  const started = readProcArgs(process.pid)
  if (started !== null) {
    console.log(started.executable) // /opt/homebrew/bin/node
    console.log(started.argv) // ['node', 'server.js', '--name', 'two words']
    console.log(Object.keys(started.env ?? {}).length) // how many variables it started with
  }
}
```

`readProcArgs(pid)` is synchronous, changes nothing, and never throws.

## What it returns

`readProcArgs(pid)` returns a `ProcArgs`, or null:

| Field        | Holds                                                               |
| ------------ | ------------------------------------------------------------------- |
| `executable` | The path the kernel started the program from                        |
| `argv`       | Every argument as the program received it, `argv[0]` first          |
| `env`        | The environment the process started with, or null when it is hidden |

It returns null when the answer is not known:

- the process has gone, or has exited and its parent has not collected it;
- the process belongs to another user, and you are not root;
- `pid` is not a whole number above zero;
- its arguments and environment are close to 1 MB together (see
  [Limits](#limits));
- the call cannot be made on this machine or runtime at all.

`procArgsSupport()` tells the last case from the others. It returns a
`ProcArgsSupport`: `{ supported: true }`, or `supported: false` with a
`reason` and a `message` to show:

| `reason`      | When                                                              |
| ------------- | ----------------------------------------------------------------- |
| `not-macos`   | The system is not macOS                                           |
| `no-ffi`      | The runtime has no `node:ffi`: Node.js before 26.9, or Bun        |
| `ffi-refused` | `node:ffi` is there and would not make the call                   |

Node.js 26.1 to 26.8 have `node:ffi` when started with `--experimental-ffi`.
`no-ffi` is also the answer for a later Node.js started with
`--no-experimental-ffi` or built without FFI. `ffi-refused` is most often
Node.js's permission model without `--allow-ffi`; `message` carries what
Node.js said.

The answer is worked out once and kept for the life of the process.

### The warning

The first call to either function loads `node:ffi`, and Node.js then prints
this once, on standard error:

```text
ExperimentalWarning: FFI is an experimental feature and might change at any time
```

The package does not hide it: that choice belongs to the program, not to a
library. To hide it, start Node.js with
`--disable-warning=ExperimentalWarning`.

### Limits

- **A program that ships with macOS has no environment here.** For
  `/bin/sleep`, `/bin/sh`, `/usr/bin/perl` and the like, the kernel gives the
  arguments and leaves the environment out, even when you started the
  process. `env` is null. A process started with an empty environment has
  `env` equal to `{}`.
- **The environment is the one the process started with.** A variable the
  program set or removed while running does not show.
- **Close to 1 MB of arguments and environment reads as null.** The kernel
  takes a buffer of that size and no larger, and data that does not fit comes
  back cut at the wrong end. The package returns null, not wrong arguments.
  For a program whose environment the kernel leaves out, only the arguments
  count.
- **A program can write over its own arguments.** You read what is there now.
  Node.js does it when a script sets `process.title`, as many command-line
  tools do: `argv` is then the title and, usually, empty entries in place of
  the other arguments. `env` still holds the environment. But a title almost
  as long as all the arguments together leaves too few NULs, and the last
  entries of `argv` are then environment entries, which `env` lacks. A
  program that writes over its environment too leaves `env` empty or in part.
- **`executable` is the path the starter gave.** It can be relative
  (`./tool`), and a link in it is not followed. For a script it is the
  interpreter, and the script's own path is `argv[1]`, or comes later when
  the `#!` line gives the interpreter options.
- **A pid is reused.** After a process exits, its pid goes to a new one.
  Check that `argv[0]` or `executable` is the program you expected.
- **Text is read as UTF-8.** A byte that is not valid UTF-8 comes back as the
  replacement character, U+FFFD.

## Examples

[`examples/`](https://github.com/osdlc/osdlc/tree/main/packages/ts/macos-procargs/examples)
holds three scripts. Node.js runs a TypeScript file as it is, so from a
checkout with the package built:

```sh
node examples/read-pid.ts 4242
node examples/ps-versus-exact.ts
node examples/find-by-program.ts node
```

`ps-versus-exact.ts` starts a process with arguments that `ps` cannot print
apart, and prints both readings:

```text
ps prints one line:
  /opt/homebrew/Cellar/node/26.13.1/bin/node -e process.stdout.write('ready\n'); setInterval(() => {}, 1000) -- --prompt fix the  login bug  --name=My App --verbose
readProcArgs returns 8 arguments:
  "/opt/homebrew/Cellar/node/26.13.1/bin/node"
  "-e"
  "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"
  "--"
  "--prompt"
  "fix the  login bug"
  ""
  "--name=My App --verbose"
and the environment the process started with:
  {"GREETING":"hello world","PATHS":"/a b:/c"}
```

`read-pid.ts` prints one process, and `find-by-program.ts` lists your
processes of one program with their arguments.

## Parsing the bytes yourself

`parseProcArgs(bytes)` reads what `sysctl` returned and gives the same
`ProcArgs`, or null for bytes of another shape. It is plain TypeScript and
runs on any system and runtime. Use it when you get the bytes another way:
from Bun's `bun:ffi`, from a native addon you already have, or from a file
saved for a test.

```ts
import { parseProcArgs } from '@osdlc/macos-procargs'

// The count of arguments (2, in four bytes), the path padded to 16 bytes, the arguments.
const bytes = new TextEncoder().encode(
  '\x02\0\0\0' + '/bin/echo\0\0\0\0\0\0\0' + 'echo\0two words\0',
)
console.log(parseProcArgs(bytes))
// { executable: '/bin/echo', argv: ['echo', 'two words'], env: null }
```

## Stability

The package is 0.x, so any minor release may break the API. Within that, each
export is stable or experimental. A breaking change to a stable export is
listed in the CHANGELOG under "Breaking". Any release may change or remove an
experimental export.

The experimental exports:

- none

The exports are stable. What they rest on is not: `node:ffi` is experimental
in Node.js, and a Node.js release may change it. If one does, `readProcArgs`
returns null until a release of this package follows.

## Runtimes and platforms

It reads on macOS, under Node.js 26.9 or later, or 26.1 to 26.8 started with
`--experimental-ffi`. It was checked on macOS 26 on Apple silicon with
Node.js 26.13.

Everywhere else it installs and imports, and says it cannot read: Node.js 22
and 24, Linux, Windows, and Bun (checked with Bun 1.4). The tests run on
Linux and macOS under Node.js 22, 24 and 26; the reads of real processes run
on the macOS and Node.js 26 pair.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
