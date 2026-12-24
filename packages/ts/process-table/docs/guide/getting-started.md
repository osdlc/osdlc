---
title: Getting started
sidebar:
  order: 1
description: What the process table is, the one call that reads it, what each further read returns on macOS and Linux, and what no read can return.
---

## One read, then more about a few

The operating system keeps a table of every running process. Reading all of
it is cheap. Reading the environment or the working folder of every process
is not, and most of those reads would fail anyway, because they belong to
other users.

So the package reads in two steps:

```ts
import { readProcessTable } from '@osdlc/process-table'

const table = readProcessTable()
if (table !== null) {
  // Step 1: every process, already read. The `ps` that read it is one of your children too.
  const children = [...table.rows.values()].filter((row) => row.ppid === process.pid)

  // Step 2: more about the few you picked.
  const pids = children.map((row) => row.pid)
  const details = table.details(pids)
  const cwds = table.cwds(pids)
  console.log(children.length, details.size, cwds.size)
}
```

`readProcessTable` returns null when there is no table to read: on Windows,
and when `ps` is missing or fails. A null is "not known", not "nothing is
running". The package never throws.

## A row

Each `ProcessRow` has three fields:

| Field     | Holds                                                    |
| --------- | -------------------------------------------------------- |
| `pid`     | The process id                                           |
| `ppid`    | The id of the process that started it                    |
| `command` | The command line, as `ps` prints it: joined by spaces    |

`rows` is a `Map` in the order the system listed the processes. Follow
`ppid` from row to row to walk up to the process that started a tree.

## The command line is joined

`ps` prints `node server.js "two words"` and `node server.js two words` the
same way. `commandWords(row.command)` splits at spaces, which is right for
most command lines and wrong for those two cases:

- **A program path with a space**, such as
  `/Applications/My App.app/Contents/MacOS/tool --serve`.
- **An argument with a space**, such as a prompt or a commit message.

`table.argv(pids)` returns what the system knows exactly, as a `ProcessArgv`:

| Field   | macOS                                | Linux                |
| ------- | ------------------------------------ | -------------------- |
| `first` | The program, whole                   | The program, whole   |
| `argv`  | null                                 | Every argument       |
| `words` | `first`, then the rest as words      | The same as `argv`   |
| `tty`   | The terminal                         | The terminal         |

On Linux the kernel keeps the arguments apart in `/proc/<pid>/cmdline`. On
macOS the arguments are kept apart too, but only a system call reaches them,
and Node.js has no stable way to make it; `ps -o comm=` gives the first one.
So on macOS a program path is always exact, and the rest stays words.

A process can write a title over its arguments, as Node's `process.title`
does. Then `first` is the title, and on Linux `argv` can hold empty strings
after it.

## Details

`table.details(pids)` returns a `ProcessDetails` per process:

- **`tty`**: the terminal device, such as `/dev/ttys012` or `/dev/pts/3`, or
  null when the process has none. Two processes with the same terminal run in
  the same terminal window or pane.
- **`startedMs`**: when the process started, in milliseconds since the epoch.
  A pid is reused after its process exits; a pid and a start time together
  name one process. It is to the second on macOS, and can be up to a second
  early on Linux, which counts it from a boot time in whole seconds. That
  boot time moves when the system clock is set.
- **`env`**: the environment the process was started with, or null when it
  could not be read. A variable it set later is not there.

`details` and `argv` check that the process is still the program the table
showed. A process that replaced itself with another program in between (a
shell that ran `exec`), or a pid that went to another process, is left out,
since the row and the read would describe different programs. So is a pid
the table did not have.

## What cannot be read

| Case                                         | Result                             |
| -------------------------------------------- | ---------------------------------- |
| Another user's process                       | Row listed; `env` null; no folder  |
| A program that ships with macOS              | `env` null, even when you ran it   |
| A value on macOS holding text like ` NAME=`  | The value is cut at that text      |
| A process that exited after the table read   | Left out of each later map         |
| A folder that was deleted, on Linux          | The old path, then ` (deleted)`    |
| A process with no variables, on macOS        | `env` null                         |
| Windows                                      | `readProcessTable` returns null    |

Running as root reads another user's environment and folder.

## Without blocking the event loop

`readProcessTable` and the methods of its table are synchronous: nothing else
in the program runs until `ps` or `lsof` has answered. The table itself is
quick. On macOS `lsof` over many processes can take seconds, and `ps -E` for
many is not instant either. A command-line tool that reads once can wait. A
terminal UI, or a server that scans on a timer, cannot.

`readProcessTableAsync` reads the same things from the same places:

```ts
import { readProcessTableAsync } from '@osdlc/process-table'

const stop = new AbortController()
const table = await readProcessTableAsync({ signal: stop.signal })
if (table !== null) {
  const pids = [...table.rows.keys()].slice(0, 40)
  // Two commands on macOS, run at the same time.
  const [details, cwds] = await Promise.all([table.details(pids), table.cwds(pids)])
  console.log(details.size, cwds.size)
}
```

- **Results.** `rows` is already read. `details`, `cwds` and `argv` return
  promises of the maps the synchronous methods return. No call rejects.
- **Stopping.** `signal` covers the table's read and every later read of that
  table. It stops a running `ps` or `lsof`. Then the table is null, and a
  method leaves out each process it had not read. That looks the same as a
  process that has gone, so check `signal.aborted` before you act on a
  missing entry. For a scan on a timer, make a new signal for each scan.
- **Linux.** Only the table comes from a command. The files of `/proc` are
  read synchronously, a few milliseconds at a time, and the event loop runs in
  between. So `readText` and `readLink` are the same options in both forms.

## The locale and the time zone

The package runs `ps` and `lsof` under a UTF-8 locale and `TZ=UTC`, whatever
the calling process has set. Without that, macOS `ps` under the C locale
prints `é` as `M-CM-)`, and a start time is printed in local time. You do
not need to set either.

## Faking it in a test

Pass `ProcessTableOptions` to replace the sources. `ps` and `lsof` take a
`CommandRunner` from `@osdlc/command-seam`: an object with one `run(argv,
options)` method. `readText` and `readLink` stand in for the `/proc` files.
`readProcessTableAsync` takes an `AsyncCommandRunner` for each, which `asAsync`
from `@osdlc/command-seam` makes of a synchronous fake.

```ts
import { lsofCwdArgv, psDetailsArgv, psFirstArgArgv, readProcessTable } from '@osdlc/process-table'

const table = readProcessTable({
  platform: 'darwin',
  ps: {
    run: (argv) => ({
      exitCode: 0,
      stderr: '',
      stdout: argv.includes('-A')
        ? '  501     1 node server.js\n'
        : '  501 ttys003  Sun Dec  6 07:05:09 2026     node server.js PORT=8080\n',
    }),
  },
  lsof: { run: () => ({ exitCode: 0, stdout: 'p501\nfcwd\nn/work/app\n', stderr: '' }) },
})

console.log(table?.details([501]).get(501)?.env) // { PORT: '8080' }
console.log(table?.cwds([501]).get(501)) // /work/app
// The argument lists the package passes, for a fake that tells the calls apart.
console.log(psDetailsArgv([501]), psFirstArgArgv([501]), lsofCwdArgv([501]))
```
