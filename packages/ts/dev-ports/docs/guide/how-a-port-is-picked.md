# How a port is picked

## The order

The declared port comes first. If it is taken, the search goes upward from it to the end of the band,
then from the start of the band. It skips every port another project declares, every reserved number
and every port browsers refuse. When nothing in the band is left, it fails rather than take a port
from another band.

## Leases

A candidate has to pass two tests, in this order:

1. **A lease.** A small file for that port is created in a directory that every process of the user
   shares. The file system lets only one process create it.
2. **Nothing is listening.** This finds servers that do not use dev-ports.

The lease comes first because a check alone is a race: two launches a moment apart both find the port
quiet, and one of them fails later when it tries to listen. A dev server also takes seconds to start
listening, and the lease covers that time.

A lease names the process that took it and, for `run`, the command it started. Once all of them are
gone the next resolve takes the lease over, so a crash never blocks a port. If `run` is killed with
`SIGKILL` and its command lives on, the port stays taken.

`leaseDir()` gives the directory. `DEV_PORTS_LEASE_DIR` moves it. Set that only for a test suite that
must not take ports from your dev servers: two processes with different directories cannot see each
other's leases.

## `run` and `resolve`

`resolve` prints a port and gives its lease back, so nothing holds the port when you use it. A second `resolve`
can print the same one. Use it to look, and `run` for anything that has to keep the port.

`run` does not expand variables in the command, so a port passed as an argument needs a shell, as in
`sh -c 'exec vite --port "$DEV_PORT_WEB"'`. The `exec` makes the server the child itself, so that
signals reach it. A `dev-ports` call inside the command gets the same port again.

## Signals and exit codes

`run` and `tauri` exit with the command's own code, `128 + n` when signal `n` killed it, or 127 when it
could not start. They pass `SIGTERM` on to the command. Ctrl-C and a closing terminal already reach it
directly, so those are not passed on a second time. `kill -INT` on `run` alone does not reach the
command; use `SIGTERM`.
