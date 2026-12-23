---
"@osdlc/process-table": patch
---

Fixed: `readProcessTable` returned null when `TMPDIR` named a folder that does not exist. `ps` and `lsof` now run in `/` then.

Also fixed:

- `details` and `argv` leave out a process that replaced itself with a program whose name only starts the same (`nodemon`, then `node`). They took it for the program in the row.
- `details` on Linux leaves out a process that has exited and that its parent has not collected yet, unless the table already showed it as exited.
- `env` keeps the first of two values for a name on Linux, as it does on macOS and as `getenv` does. It kept the last.
- `env` on macOS keeps a variable named like a property of every object, such as `constructor`, and a value that holds a no-break space before text shaped like `NAME=`.
- A command line that starts with a no-break space keeps it. It was dropped, so `details` and `argv` left the process out. A line of `ps` output with a Unicode line separator in it is read, not passed over.
- `argv` on macOS leaves out a process whose first argument is empty, as on Linux.
- `commandWords` no longer splits at a no-break space or another space outside ASCII, which `ps` prints as part of an argument.
