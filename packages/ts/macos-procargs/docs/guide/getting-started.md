---
title: Getting started
sidebar:
  order: 1
description: What macOS keeps about how a process was started, the one call that reads it, what the kernel leaves out, and how to fall back where the call cannot be made.
---

## What the kernel keeps

When a program starts, the kernel copies three things onto the new process's
stack: the path it was started from, its arguments, and its environment. It
keeps them apart, each ending in a NUL byte. `ps` reads the same data and
prints the arguments joined by spaces, which is where the boundaries are
lost.

`readProcArgs(pid)` returns that data with the boundaries kept:

```ts
import { readProcArgs } from '@osdlc/macos-procargs'

const started = readProcArgs(process.pid)
if (started !== null) {
  console.log(started.executable) // the path the kernel started
  console.log(started.argv) // every argument, each one whole
  console.log(started.env === null ? 'hidden' : Object.keys(started.env)) // the names
}
```

## The three fields

| Field        | Example                                 | Notes                                         |
| ------------ | --------------------------------------- | --------------------------------------------- |
| `executable` | `/opt/homebrew/bin/node`                | As the starter gave it: can be `./tool`       |
| `argv`       | `['node', 'server.js', 'two words']`    | `argv[0]` is the name it was started under    |
| `env`        | `{ HOME: '/Users/me', EMPTY: '' }`      | Null when the kernel leaves it out            |

`argv` is exact in the cases a joined line gets wrong:

- **An argument with spaces** is one entry: `'fix the login bug'`.
- **An empty argument** is an empty entry: `''`.
- **A program path with a space** is whole: `'/Applications/My App/tool'`.
- **An empty `argv[0]`** stays first. Some readers of this data skip it and
  then read every later argument one place early.

`argv` is not always what Node.js shows a program about itself. Node.js
replaces the first two entries of `process.argv` with absolute paths; the
kernel has `node` and `server.js` as they were typed.

For a script, the kernel runs the interpreter. A file that begins
`#!/usr/bin/env node`, started as `/work/my-script --fast`, reads as `argv`
`['node', '/work/my-script', '--fast']`, with `executable` the path of
`node`. Options on the `#!` line come before the script's path.

A program can write over its arguments while it runs, and `argv` is then what
it wrote. A Node.js script that sets `process.title = 'my-tool'` reads as
`['my-tool', '', '']`: the title, then empty entries for the arguments it
replaced. Its `env` is still the one it started with.

## What comes back null

`readProcArgs` returns null when it does not know. It never throws.

| Case                                              | Result                    |
| ------------------------------------------------- | ------------------------- |
| The process has gone                              | null                      |
| It has exited and its parent has not collected it | null                      |
| It belongs to another user, and you are not root  | null                      |
| `pid` is 0, negative, or not a whole number       | null                      |
| Not macOS, or no `node:ffi` that makes the call   | null for every pid        |
| A program that ships with macOS                   | `argv` read, `env` null   |
| A process started with no environment             | `env` is `{}`             |
| Arguments and environment of about 1 MB together  | null                      |

Null is "not known". It does not mean the process is not running: another
user's process reads as null too.

## Where it cannot read at all

The read needs macOS and a Node.js with `node:ffi`: 26.9 or later, or 26.1 to
26.8 started with `--experimental-ffi`. `procArgsSupport()` says whether both are there:

```ts
import { procArgsSupport } from '@osdlc/macos-procargs'

const support = procArgsSupport()
if (!support.supported) {
  // 'not-macos', 'no-ffi' or 'ffi-refused', and a sentence for a person.
  console.log(support.reason, support.message)
}
```

The package installs and imports on every system and on Node.js 22 and
later, so you can depend on it without a platform check and fall back when it
cannot read:

```ts
import { execFileSync } from 'node:child_process'

import { readProcArgs } from '@osdlc/macos-procargs'

/** The exact arguments where they can be read, else `ps`'s joined line split at spaces. */
function argumentsOf(pid: number): string[] {
  const exact = readProcArgs(pid)
  if (exact !== null) return exact.argv
  try {
    const joined = execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], {
      encoding: 'utf8',
    })
    return joined.trim().split(/\s+/)
  } catch {
    return []
  }
}

console.log(argumentsOf(process.pid).length > 0) // true
```

## The warning Node.js prints

`node:ffi` is experimental. The first time this package loads it, Node.js
prints one line on standard error:

```text
ExperimentalWarning: FFI is an experimental feature and might change at any time
```

A command-line tool that should not show it starts Node.js with
`--disable-warning=ExperimentalWarning`, on the command line or in the `#!`
line of its entry file.

Under Node.js's permission model (`--permission`), `node:ffi` is refused
unless `--allow-ffi` is also given. `procArgsSupport()` then reports
`ffi-refused`. It reports the same for any other case where `node:ffi` is
there and the call fails, and `message` carries what Node.js said.

## Environment values are often secrets

`env` holds the values, and they often include tokens and keys. Print the
names, or the one value you need; do not log the whole object. The example
scripts in `examples/` print names only for a process they did not start.

## Bytes from somewhere else

`parseProcArgs(bytes)` is the parser on its own. It takes what `sysctl`
returned for `KERN_PROCARGS2` and returns the same three fields, or null for
bytes of another shape. It does not need macOS or `node:ffi`.

```ts
import { parseProcArgs } from '@osdlc/macos-procargs'

const bytes = new TextEncoder().encode(
  '\x01\0\0\0' + '/bin/ls\0' + 'ls\0' + 'HOME=/Users/me\0' + '\0\0\0\0\0\0' + 'ptr_munge=\0',
)
console.log(parseProcArgs(bytes))
// { executable: '/bin/ls', argv: ['ls'], env: { HOME: '/Users/me' } }
```

The bytes are: a 32-bit count of arguments; the path, padded with NULs to a
multiple of 8 bytes; the arguments; the environment, padded the same way;
then strings the kernel adds for its own use, the first named `pfz`. When
the kernel hides the environment the bytes end at the last argument, or a
little later when the first argument is empty.
