---
id: R-11
type: research
state: current
created: 2026-12-06
---

# Harness processes: what each harness shows in the process table

Source: live checks on macOS 26 with tmux 3.8, examined 2026-12-06. Each harness was started in
a throwaway tmux server (`TMUX_TMPDIR`) in an empty temporary folder and stopped afterward. The
person's own running processes were only counted, through `ps`, `lsof` and each process's own
record file; nothing was sent to them. The same runs are recorded in the harness reference
corpus (method "Running process", subjects `cli/process` and `cli/process-record`). On Linux
the lister was run in a container (Debian 12, Node 24, procps `ps`) against stand-in processes
named `claude` and `codex`; no harness and no host was run there. Nothing was run on Windows.

## The process table

- **Verified.** `ps -A -ww -o pid=,ppid=,tty=,args=` prints every process with its parent,
  terminal and full command line. A process with no terminal shows `??`. About 0.18 s for 780
  processes, of which the terminal names are about 0.12 s; without `tty=` it is about 0.05 s.
- **Verified.** `ps -E -ww -o pid=,args= -p <pids>` prints the command line followed by the
  environment, as `NAME=value` joined by spaces, for the caller's own processes. For another
  user's process it prints the command line alone. With two or more pids the call takes about
  0.12 s; with `-x` added it takes about 0.01 s and prints the same.
- **Verified.** `lstart=` prints when the process started, as `Sun Dec  6 07:05:09 2026`, in
  the time zone of `TZ`.
- **Verified.** `args=` joins the arguments with spaces, so a program path that holds a space
  cannot be told from two arguments. `comm=` prints the first argument whole:
  `/…/App Support/bin/claude`. For a process that rewrote its title, both show the title.
- **Verified.** In the C locale `ps` writes each non-ASCII byte as `M-x` and `lsof` writes it
  as `\xNN`. Under `LC_ALL=en_US.UTF-8` both print the bytes.
- **Verified.** `ps -E` shows no environment for a system binary (`/bin/sleep`), even the
  caller's own.
- **Verified.** `lsof -a -d cwd -p <pids> -Fpn` prints `p<pid>`, `fcwd`, `n<path>` for each
  process. About 0.3 s.
- **Verified.** On Linux `/proc/<pid>/cwd` is a link to the working folder,
  `/proc/<pid>/environ` holds the environment and `/proc/<pid>/cmdline` the arguments, both as
  NUL-separated entries, readable for the caller's own processes. A program path with a space,
  a non-ASCII value in the environment and the terminal (`pts/0` in the table, none as `?`)
  were read back.
- **Verified.** On Linux the 22nd field of `/proc/<pid>/stat` is the process's start in clock
  ticks since boot, `btime` in `/proc/stat` is the boot time in seconds, and `getconf CLK_TCK`
  is 100. A record written a second after the process started was used; the same record dated
  an hour earlier was not.
- **Verified.** Two background `codex app-server` processes on this machine have no terminal.
  One is followed by two plain words and no flag, so a count of words alone does not tell a
  subcommand from a prompt.

## What each harness looks like

| Harness | Version | Command line | Notes |
|---|---|---|---|
| Claude Code | 2.1.314 | `claude …` | One process per session. |
| Codex | 0.167.2 | `codex …` | Helpers with no terminal carry the name: `…/bin/codex app-server --listen unix:// --managed-daemon` and `… app-server daemon pid-update-loop`. |
| Cursor | 2026.11.22 | `<bin>/agent` or `<bin>/cursor-agent`, then `--disable-sigusr1 --use-system-ca <data>/cursor-agent/versions/<v>/index.js` | Both names are links to one launcher. `agent` alone is too common a name to trust. |
| OpenCode | 1.18.23 | `opencode` | |
| Pi | 1.7.0 | `pi` | |

- **Verified.** All five show under their own command name in `args`, not as `node`.
- Antigravity was not run.

## The harness's own session id

- **Verified.** Claude Code keeps `~/.claude/sessions/<pid>.json` for each running process.
  Keys seen: `pid`, `sessionId`, `cwd`, `kind`, `status`, `version`, `startedAt`, `updatedAt`,
  `name`, `procStart`, `entrypoint` and others. For 27 live `claude` processes, 27 had the file
  (26 on a terminal, 1 with none), `pid` and `cwd` matched the process table for all 27, and
  `sessionId` matched the id on the command line for the 11 started with `--session-id` or
  `--resume`. No file was left for a process that had ended.
- **Verified.** The file is not there while the folder-trust question is on screen.
- **Verified.** For all 27, the file's `procStart` was the process's `lstart` in UTC, and its
  `startedAt` (milliseconds) was at or after that time, by 7 s at most. Four of the 27 were
  resumed sessions.
- **Verified.** A process started with `--session-id <id>` had that id in the file. After `/clear`
  in the same process the file named another id. Whether `/resume` does the same was not checked.
- The layout is not documented by the harness.
- **Verified.** Codex has its sqlite files under `~/.codex` open and no rollout file at start.
  OpenCode has `~/.local/share/opencode/opencode.db` open. Cursor writes a log named for the
  process, `<tmpdir>/cursor-agent-logs-<uid>/session-<time>-<pid>-1.log`. None of these was
  seen to name the conversation by pid.

## Which pane a process is in

- **Verified.** tmux: `#{pane_pid}` is the process tmux started in the pane and `#{pane_tty}`
  its terminal device. For a dead pane (remain-on-exit) `pane_pid` is empty and `pane_tty`
  stays.
- **Verified.** WezTerm: `cli list --format json` gives `tty_name` per pane.
- **Verified.** Orca: every process started in an Orca terminal has
  `ORCA_TERMINAL_HANDLE=term_<uuid>` in its environment, the handle `orca terminal list`
  reports. 25 of 25 such harness processes named a handle in the list. A tmux server started
  from an Orca terminal passes the variable to its panes, which Orca does not show.
- **Verified.** herdr-app: `terminal.list` gives `foreground.pid` per terminal.
- **Verified.** A session this package opens with an id has `AGENT_SEAT_SESSION_ID` in the
  environment of its process.

## Run on this machine

- **Verified.** `listHarnessProcesses()` took about 0.2 s and found 27 processes, each with a
  working folder and a conversation id. With tmux, Orca, WezTerm, herdr-app and cmux as hosts,
  listing the hosts took about 1.3 s more; 25 processes were placed in Orca terminals, 1 in a
  tmux session and 1 (no terminal) in none.

## Subcommands that run no session

- **Docs-only.** From each CLI's `--help`: `claude` lists `agents`, `attach`, `auth`,
  `auto-mode`, `doctor`, `gateway`, `import`, `install`, `logs`, `mcp`, `plugin`, `purge`,
  `respawn`, `rm`, `setup-token`, `stop`, `ultrareview`, `update`; none opens a session of its
  own. `codex` runs a session with `exec`, `review`, `resume` and `fork`. `opencode` opens one
  by default and with `attach`, `run` and `pr`. `pi` has only management subcommands. None of
  these processes was started to see how it shows.
