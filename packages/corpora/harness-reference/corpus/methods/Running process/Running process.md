---
methodType: probe
harnesses:
  - "[Claude Code](../../harnesses/Claude%20Code.md)"
  - "[Codex CLI](../../harnesses/Codex%20CLI.md)"
  - "[Cursor](../../harnesses/Cursor.md)"
  - "[OpenCode](../../harnesses/OpenCode.md)"
  - "[Pi](../../harnesses/Pi.md)"
  - "[Grok Build](../../harnesses/Grok%20Build.md)"
subjects:
  - "[Running process](../../subjects/cli/Running%20process.md)"
  - "[Process session record](../../subjects/cli/Process%20session%20record.md)"
commands:
  claude-code:
    - sh fixture/probe.sh claude 10 '.claude/sessions/{pid}.json'
    - node fixture/records.mjs claude '.claude/sessions/{pid}.json' sessionId --session-id --resume -r
    - sh fixture/clear.sh claude '.claude/sessions/{pid}.json' sessionId --session-id /clear
  codex:
    - sh fixture/probe.sh codex 10
    - sh fixture/named.sh codex
  cursor:
    - sh fixture/probe.sh agent 10
    - sh fixture/probe.sh cursor-agent 10
  opencode:
    - sh fixture/probe.sh opencode 10
  pi:
    - sh fixture/probe.sh pi 10
  grok-build:
    - sh fixture/probe.sh grok 10
    - sh fixture/probe.sh agent 10
record:
  - The harness version.
  - The arguments and `comm` of each process on the pane's tty, and each one's working folder.
  - For a per-process record, whether it is there, its key names, and whether it is there after the process ended. Never a value.
  - The counts `records.mjs` prints.
safety:
  - "`probe.sh` starts the harness's interactive screen in an empty temp folder and sends it nothing. The harness may still write logs or caches under its own folders."
  - "`probe.sh` runs tmux on its own socket directory and removes it. It does not touch a tmux server that is already running."
  - "`clear.sh` starts a real session in the folder it is called from, which must be one the harness already trusts, and types one command into it. It sends no prompt, so no model is called. The harness loads that folder's own settings, hooks and servers as it would for a person."
  - "`records.mjs` and `named.sh` read the process table and files under the home directory. They print key names, counts and arguments, with the home directory written as ~. Check the output for an id or a token before it goes into a study result."
---

# Running process

Shows how a harness looks in the process table while its interactive screen is open, and whether
it keeps a file per process that names its session.

- `fixture/probe.sh <binary> [seconds] [pid-record]` starts the harness in a tmux session on a
  socket of its own, waits, and prints the processes on the pane's tty (arguments, `comm`, working
  folder), the open files that look like a session store and, when `pid-record` is given, whether
  that file exists for each process and which keys it has. It then ends the tmux server and says
  whether the file is still there.
- `fixture/records.mjs <name> <pid-record> <id-field> [id-flag ...]` looks at every process of
  that name already running on the machine. It counts how many have the record, and how many
  records agree with the process table on pid, working folder and the session id given on the
  command line.
- `fixture/clear.sh <binary> <pid-record> <id-field> <id-flag> <command>` starts the harness with a
  session id given on the command line, types `command` (one that starts a new conversation, such
  as `/clear`) and says whether the record still names that id. It prints yes or no, never an id.
- `fixture/named.sh <name>` lists every running process of that name with its tty and arguments,
  which shows helper processes that carry the harness's name.

It needs `tmux`, `lsof`, `ps` and `node`, and the harness on `PATH`. It was written on macOS; on
Linux `lsof` may be missing, and the working folder is then `/proc/<pid>/cwd`.
