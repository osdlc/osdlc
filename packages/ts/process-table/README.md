# @osdlc/process-table

Reads the operating system's process table on macOS and Linux: every process
with its parent and command line, and, for the processes you ask about, the
terminal, the start time, the environment, the working folder and the exact
arguments.

It only reads. It has a synchronous and an async form, has no native code, and
its one dependency is [`@osdlc/command-seam`](https://www.npmjs.com/package/@osdlc/command-seam),
which runs `ps` and `lsof` and lets a test replace them.

## Why

Asking "what is running here, and where" looks like one `ps` call. The
simple versions go wrong in ways that depend on the machine:

- `ps` joins a command line's arguments with spaces. A program under
  `/Applications/My App/` or `~/Library/Application Support/` cannot be told
  from a program with one more argument.
- Under the C locale, which cron, launchd and many CI jobs use, macOS `ps`
  writes each non-ASCII byte as `M-x` and `lsof` writes it as `\xNN`. A
  folder or a value with an accent is not read back.
- A start time printed in local time, read back as UTC, is hours off.
- A pid named in a second call may by then be another program.

This package makes the same reads the same way every time: under a UTF-8
locale and in UTC, from `/proc` on Linux where the system keeps the arguments
and the environment apart, and with a check that a process is still the one
the table showed.

When not to use it:

- You need Windows. `readProcessTable` returns null there.
- You need CPU or memory figures. It reads none.
- You want to stop or signal a process. It has no call that changes anything.

## Guide

The [guide](https://github.com/osdlc/osdlc/blob/main/packages/ts/process-table/docs/guide/getting-started.md)
covers what each call reads, where it reads it from on each system, and what
no call can read.

## Install

```sh
npm install @osdlc/process-table
```

`pnpm add @osdlc/process-table` and `yarn add @osdlc/process-table` work too.

ESM only. Node.js 22 or later. Bun also works.

## Quick start

```ts
import { commandWords, readProcessTable } from '@osdlc/process-table'

const table = readProcessTable()
if (table !== null) {
  // Every process: `pid`, `ppid` and `command`, the command line as `ps` prints it.
  const mine = [...table.rows.values()].filter((row) => commandWords(row.command)[0] === 'node')
  const pids = mine.map((row) => row.pid)

  // More about those processes alone.
  const details = table.details(pids) // tty, startedMs, env
  const cwds = table.cwds(pids)
  for (const row of mine) {
    const started = details.get(row.pid)?.startedMs ?? null
    console.log(row.pid, cwds.get(row.pid), started === null ? '-' : new Date(started))
  }
}
```

`readProcessTable` returns null when the table could not be read: `ps` failed
or is not installed, and on Windows. It never throws.

## What it reads

`readProcessTable(options?)` runs `ps` once and returns a `ProcessTable`:

| Member          | Returns                                                         |
| --------------- | --------------------------------------------------------------- |
| `rows`          | Every process by pid, as a `ProcessRow`: `pid`, `ppid`, `command` |
| `details(pids)` | A `ProcessDetails` per pid: `tty`, `startedMs`, `env`           |
| `cwds(pids)`    | The working folder per pid                                      |
| `argv(pids)`    | A `ProcessArgv` per pid: `first`, `argv`, `words`, `tty`        |

Each method reads at the time it is called, for the pids it is given, and
returns a `Map` by pid. Left out of the map are:

- a process that has gone;
- from `details` and `argv`, a process that is no longer the program its row
  shows (it replaced itself, or the pid went to another process), and a pid
  the table did not have;
- from `details` and `argv` on Linux, a process whose program name starts with
  a space or holds a character that `ps` prints as another one (a tab as `?`, a
  line break as a space): its row cannot be matched;
- from `argv`, a process whose first argument is empty;
- every process, when the command behind the read could not be run, or was
  stopped at `timeoutMs`.

So a missing entry means "not known", not "no such process".

`argv`, and `details` on Linux, compare the program's name alone, so a process
that changed only its other arguments is still there. `details` on macOS
compares the whole command line.

Where each value comes from:

| Value       | macOS                                   | Linux                                   |
| ----------- | --------------------------------------- | --------------------------------------- |
| `command`   | `ps -o args=`                           | `ps -o args=`                           |
| `tty`       | `ps -o tty=`, for the pids asked about  | `ps -o tty=`, with the table            |
| `startedMs` | `ps -o lstart=`, to the second          | `/proc/<pid>/stat`, in 10 ms steps      |
| `env`       | `ps -E`, rebuilt from a joined string   | `/proc/<pid>/environ`, exact            |
| cwd         | `lsof -d cwd`                           | `/proc/<pid>/cwd`                       |
| `first`     | `ps -o comm=`, exact                    | `/proc/<pid>/cmdline`, exact            |
| `argv`      | null: the system call is not reachable  | `/proc/<pid>/cmdline`, exact            |

### Without blocking

`readProcessTable` and its methods block the event loop while `ps` or `lsof`
runs. On macOS, `lsof` over many processes can take seconds. In a program that
must stay responsive, such as a terminal UI or a server, use
`readProcessTableAsync(options?)`. It gives the same results, as an
`AsyncProcessTable`: `rows` is a plain `Map`, and `details`, `cwds` and `argv`
return promises.

```ts
import { readProcessTableAsync } from '@osdlc/process-table'

const table = await readProcessTableAsync({ signal: AbortSignal.timeout(5_000) })
if (table !== null) {
  const pids = [...table.rows.values()]
    .filter((row) => row.ppid === process.pid)
    .map((row) => row.pid)
  const [details, cwds] = await Promise.all([table.details(pids), table.cwds(pids)])
  console.log(details.size, cwds.size)
}
```

`signal` stops the table's read and every later read of that table, and the
`ps` or `lsof` that is running. An aborted read does not reject. The table is
null, and a method leaves out each process it had not read. Check
`signal.aborted` to tell that from a process that has gone.

### Exact arguments

`command` is the arguments joined by spaces, and `commandWords(command)`
splits it back at spaces, so an argument that held a space comes back as two
words, and so does a program path that holds one. A no-break space does not
split. `argv(pids)` says what is known exactly:

```ts
import { readProcessTable } from '@osdlc/process-table'

const table = readProcessTable()
const known = table?.argv([process.pid]).get(process.pid)
if (known !== undefined) {
  console.log(known.first) // the program, whole
  console.log(known.argv) // every argument on Linux; null on macOS
  console.log(known.words) // `argv`, or `first` and the rest of `command` as words
}
```

A process can write a title over its arguments, as Node's `process.title` does.
Then `first` is the title, and on Linux `argv` can hold empty strings after it.

### Limits

- **The `ps` that read the table.** It is in `rows` too, as a child of your
  process, and has gone by the time you see it.
- **Another user's process.** Its row is listed. Its environment is null and
  its working folder is left out. Running as root reads them.
- **The environment on macOS.** `ps -E` prints `NAME=value` joined by spaces.
  A value runs to the next ` NAME=`, so a value that itself holds text shaped
  like ` NAME=` is cut there. macOS also shows no environment for a program
  that ships with the system (`/bin/sleep`, `/usr/bin/perl`), even when you
  started it: `env` is null. It is null for a process with no variables too. A
  variable whose name is not letters, digits and underscores is read as part of
  the value before it, or left out when it is the first.
- **A variable set later.** `env` is what the process was started with. What it
  set or removed since is not seen.
- **Start time.** To the second on macOS. On Linux it is counted from a boot
  time in whole seconds, so it can be up to a second early. Compare two reads
  of one process for equality; on Linux a read before and one after the system
  clock was set can differ. Do not compare a start time with a clock reading
  closer than a second or two.
- **A program name that starts with a space.** `command` loses that space. So
  does `first` on macOS; on Linux `argv` and `details` leave the process out.
- **A deleted folder on Linux.** The working folder of a process whose folder
  was deleted reads as the old path followed by ` (deleted)`.
- **A snapshot.** The table is one moment. A process can exit, or its pid can
  be given to another program, before a later call.

## Testing code that uses it

`timeoutMs` in `ProcessTableOptions` is how long one `ps` or `lsof` call may
take (15 seconds by default). The other options replace each source: `ps` and `lsof` are
[`CommandRunner`s](https://www.npmjs.com/package/@osdlc/command-seam),
`readText` and `readLink` stand in for `/proc`, and `platform` picks the
system. `psProcessTableArgv`, `psDetailsArgv`, `psFirstArgArgv` and
`lsofCwdArgv` are the argument lists the package passes, so a fake can tell
the calls apart and a test can assert which ran.

`AsyncProcessTableOptions` is the same for `readProcessTableAsync`, with `ps`
and `lsof` as `AsyncCommandRunner`s, and `signal`. `asAsync` from
`@osdlc/command-seam` makes one of a sync fake.

```ts
import { psProcessTableArgv, readProcessTable } from '@osdlc/process-table'

const calls: string[][] = []
const table = readProcessTable({
  platform: 'linux',
  ps: {
    run(argv) {
      calls.push(argv)
      return { exitCode: 0, stdout: '  501   500 pts/3    node server.js\n', stderr: '' }
    },
  },
  readText: (path) => (path === '/proc/501/cmdline' ? 'node\0server.js\0' : null),
  readLink: () => '/work/app',
})

console.log(table?.argv([501]).get(501)?.argv) // ['node', 'server.js']
console.log(calls[0]?.join(' ') === psProcessTableArgv('linux').join(' ')) // true
```

## Stability

The package is 0.x, so any minor release may break the API. Within that, each
export is stable or experimental. A breaking change to a stable export is
listed in the CHANGELOG under "Breaking". Any release may change or remove an
experimental export.

The experimental exports:

`psProcessTableArgv`, `psDetailsArgv`, `psFirstArgArgv` and `lsofCwdArgv`.

They change when a better source for a value is found.

## Runtimes and platforms

Node.js 22 or later, ESM only. Bun works too, through the compiled `dist/`.
The tests run on Linux and macOS, and read the real table on both. Windows is
not read: both forms return null.

It needs `ps` on both systems (procps on Linux; a container image may not
have it) and `lsof` on macOS, which macOS ships.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
